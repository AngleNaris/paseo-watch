package com.paseowatch.network

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.withTimeoutOrNull
import java.util.UUID
import com.paseowatch.core.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

internal fun endpoint(base: String): HttpUrl? = base.trim().trimEnd('/').toHttpUrlOrNull()?.takeIf {
    it.username.isEmpty() && it.password.isEmpty() && it.query == null && it.fragment == null
}

internal class NetworkRouteResolver {
    private val probeClientId = "paseo-watch-probe-" + UUID.randomUUID()
    private val client = OkHttpClient.Builder()
        .followRedirects(false)
        .followSslRedirects(false)
        .retryOnConnectionFailure(false)
        .build()

    private data class Probe(val url: String, val latency: Long? = null, val error: String? = null) {
        val reachable get() = latency != null
    }

    private suspend fun probe(raw: String, timeoutMs: Int): Probe = withContext(Dispatchers.IO) {
        if (raw.isBlank()) return@withContext Probe("", error = "未配置地址")
        val url = endpoint(raw) ?: return@withContext Probe("", error = "地址无效，需要 HTTP 或 HTTPS 地址")
        val base = url.toString().trimEnd('/')
        val health = url.newBuilder().addPathSegments("api/health").build()
        val start = System.nanoTime()
        val call = client.newCall(Request.Builder().url(health).build())
        call.timeout().timeout(timeoutMs.coerceIn(300, 60000).toLong(), TimeUnit.MILLISECONDS)
        try {
            call.execute().use {
                if (it.code == 200) Probe(base, TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start))
                else Probe(base, error = "HTTP " + it.code)
            }
        } catch (e: IOException) {
            Probe(base, error = e.localizedMessage ?: "连接失败")
        }
    }

    private suspend fun probeRemote(c: WatchConfig): Probe {
        val timeout = publicTimeoutMs(c).coerceAtMost(60000)
        if (c.remoteMode == RemoteMode.CUSTOM_URL) return probe(c.publicUrl, timeout)
        val offer = parseRelayPairingResult(c.relayPairingLink).getOrElse {
            return Probe("", error = it.message ?: "无效的 Relay 配对链接")
        }
        val url = try { buildRelayWebViewUrl(offer, c.relayWebAppUrl, c.daemonPassword) }
            catch (e: IllegalArgumentException) { return Probe("", error = e.message) }
        val start = System.nanoTime()
        return try {
            val request = Request.Builder().url(buildRelayWebSocketUrl(offer)).build()
            val latency = withTimeoutOrNull(timeout.toLong()) {
                PaseoSocket(client, request, offer).use { socket ->
                    socket.handshake(this, probeClientId, c.daemonPassword.ifBlank { offer.password.orEmpty() })
                    while (serverInfo(socket.receive()) == null) { /* Wait for authenticated daemon identity. */ }
                    TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)
                }
            }
            if (latency == null) Probe(url, error = "等待 Relay daemon 响应超时") else Probe(url, latency)
        } catch (e: CancellationException) { throw e }
        catch (e: Exception) { Probe(url, error = e.localizedMessage ?: "Relay 握手失败") }
    }

    private fun publicTimeoutMs(c: WatchConfig): Int = maxOf(c.lanProbeTimeoutMs, 5000)

    private fun select(c: WatchConfig, lan: Probe, wan: Probe): ResolvedRoute {
        val useLan = when (c.routePreference) {
            RoutePreference.FORCE_LAN -> true
            RoutePreference.FORCE_PUBLIC -> false
            RoutePreference.AUTO -> lan.reachable || (wan.url.isEmpty() && lan.url.isNotEmpty())
        }
        val current = if (useLan) lan else wan
        val remote = if (c.remoteMode == RemoteMode.RELAY) "Relay" else "公网"
        val why = when {
            c.routePreference != RoutePreference.AUTO ->
                "手动选择" + (if (useLan) "局域网" else remote) +
                    (current.error?.let { "，探活失败：$it" } ?: "，探活成功")
            useLan && lan.reachable -> "局域网直连可用"
            !useLan && wan.reachable -> "局域网不可达，已自动切换至$remote"
            !useLan && wan.url.isNotEmpty() -> "局域网不可达，默认回退$remote（${wan.error ?: "探测中"}）"
            else -> "局域网：${lan.error ?: "未配置"}；$remote：${wan.error ?: "未配置"}"
        }
        val kind = when {
            current.url.isEmpty() -> RouteKind.NONE
            useLan -> RouteKind.LAN
            c.remoteMode == RemoteMode.RELAY -> RouteKind.RELAY
            else -> RouteKind.PUBLIC
        }
        return ResolvedRoute(kind, current.url, current.latency, why, System.currentTimeMillis())
    }

    suspend fun resolve(c: WatchConfig, skipLan: Boolean = false): ResolvedRoute {
        val skipped = Probe("")
        val lan = if (c.routePreference == RoutePreference.FORCE_PUBLIC) {
            skipped
        } else if (skipLan && c.routePreference == RoutePreference.AUTO) {
            Probe(endpoint(c.lanUrl)?.toString()?.trimEnd('/').orEmpty(), error = "LAN 连接连续失败，冷却中")
        } else {
            probe(c.lanUrl, c.lanProbeTimeoutMs)
        }
        val wan = if (
            c.routePreference == RoutePreference.FORCE_LAN ||
            (c.routePreference == RoutePreference.AUTO && lan.reachable)
        ) {
            skipped
        } else {
            probeRemote(c)
        }
        return select(c, lan, wan)
    }

    suspend fun test(c: WatchConfig): RouteProbeReport = coroutineScope {
        val lanJob = async { probe(c.lanUrl, c.lanProbeTimeoutMs) }
        val wanJob = async { probeRemote(c) }
        val lan = lanJob.await()
        val wan = wanJob.await()
        RouteProbeReport(
            lan.reachable,
            lan.latency,
            lan.error,
            wan.reachable,
            wan.latency,
            wan.error,
            select(c, lan, wan)
        )
    }
}
