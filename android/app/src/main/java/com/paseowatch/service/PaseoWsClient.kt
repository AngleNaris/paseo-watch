package com.paseowatch.service

import android.content.Context
import android.os.SystemClock
import com.paseowatch.core.*
import com.paseowatch.network.*
import kotlinx.coroutines.*
import okhttp3.*
import org.json.JSONObject
import java.time.Instant
import java.util.UUID
import java.util.concurrent.TimeUnit

private fun obj(vararg fields: Pair<String, Any?>) = JSONObject().apply { fields.forEach { put(it.first, it.second) } }

/** One caller owns run() at a time. Route changes cancel it, including its socket and timers. */
internal class PaseoWsClient(context: Context, private val coordinator: DefaultWatchCoordinator,
                             private val deliver: (WatchNotificationEvent) -> Unit) {
    private val appContext = context.applicationContext
    private val http = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .pingInterval(30, TimeUnit.SECONDS).build()
    private val prefs = context.getSharedPreferences("watch_ws", Context.MODE_PRIVATE)
    private val clientId = prefs.getString("clientId", null) ?: ("paseo-watch-android-" + UUID.randomUUID()).also {
        prefs.edit().putString("clientId", it).apply()
    }
    private val deduplicator = NotificationDeduplicator()

    private fun notify(server: String, e: WatchNotificationEvent, origin: String) {
        val config = coordinator.config.value
        val enabled = when (e.category) {
            "completed" -> config.notifyOnCompleted
            "question" -> config.notifyOnQuestion
            "permission" -> config.notifyOnPermission
            "failed" -> config.notifyOnFailed
            else -> false
        }
        val now = SystemClock.elapsedRealtime()
        val duplicate = deduplicator.duplicate(server, e, origin, now)
        if (!duplicate && enabled) deliver(e)
    }

    suspend fun run(url: String, password: String, offer: RelayOffer?) {
        val request = Request.Builder().url(url).apply {
            if (offer == null && password.isNotBlank() && password.all { it.code in 0x21..0x7e })
                header("Authorization", "Bearer $password")
        }.build()
        val backoff = longArrayOf(2000, 5000, 10000, 30000)
        var attempt = 0
        while (currentCoroutineContext().isActive) {
            coordinator.connection(MonitorConnectionState.CONNECTING)
            try {
                session(request, password, offer) { attempt = 0 }
            } catch (e: CancellationException) { throw e }
            catch (e: AuthFailure) {
                coordinator.connection(MonitorConnectionState.AUTH_FAILED, e.message)
                return
            } catch (e: Exception) {
                coordinator.connection(MonitorConnectionState.DISCONNECTED, e.localizedMessage ?: "连接中断")
                coordinator.transportFailed(url)
            }
            delay(backoff[attempt])
            attempt = (attempt + 1).coerceAtMost(backoff.lastIndex)
        }
    }
    private suspend fun session(request: Request, password: String, offer: RelayOffer?, connected: () -> Unit): Unit = coroutineScope {
        val socket = PaseoSocket(http, request, offer)
        var server: String? = null
        var serverLabel = ""
        var cursor = 0L
        var subscriptionId: String? = null
        var subscriptionPending = false
        var ping: Job? = null
        val heartbeat = DaemonHeartbeat()
        fun subscribe() {
            subscriptionPending = true
            val message = obj("type" to "plugin.rpc.subscribe.request", "requestId" to "sub_watch",
                "pluginId" to "paseo-watch", "method" to "watch.events", "input" to obj("sinceSeq" to cursor))
            socket.send(obj("type" to "session", "message" to message).toString())
        }
        val handshakeTimeout = launch { delay(15000); socket.fail("等待 Paseo 握手超时") }
        try {
            socket.handshake(this, clientId, password)
            while (isActive) {
                val frame = socket.receive()
                if (frame.optString("type") == "pong" && heartbeat.pong(SystemClock.elapsedRealtime())) {
                    connected()
                    coordinator.transportHealthy(request.url.toString())
                    continue
                }
                if (frame.optString("type") != "session") continue
                val message = frame.optJSONObject("message") ?: continue
                val type = message.optString("type")
                val p = message.optJSONObject("payload") ?: message
                if (server == null && serverInfo(frame) != null) {
                    server = p.optString("serverId", offer?.serverId ?: request.url.host)
                    serverLabel = p.optString("label").ifBlank {
                        p.optString("hostname").ifBlank {
                            p.optString("serverName").ifBlank { offer?.serverId ?: request.url.host }
                        }
                    }
                    cursor = prefs.getLong("seq/$server", 0L)
                    handshakeTimeout.cancel()
                    coordinator.connection(MonitorConnectionState.CONNECTED)
                    subscribe()
                    ping = launch {
                        while (isActive) {
                            delay(25000)
                            heartbeat.sent(SystemClock.elapsedRealtime())
                            socket.send(obj("type" to "ping").toString())
                            delay(10000)
                            // Idle business subscriptions are healthy only if daemon pong arrived.
                            heartbeat.checkDeadline(SystemClock.elapsedRealtime())
                            if (subscriptionId == null) {
                                if (subscriptionPending) socket.fail("等待观星台订阅超时")
                                else subscribe()
                            }
                        }
                    }
                    continue
                }
                val host = server ?: continue
                when (type) {
                    "plugin.rpc.subscribe.response" -> if (p.optString("requestId") == "sub_watch") {
                        subscriptionId = p.optString("subscriptionId")
                        subscriptionPending = false
                        coordinator.connection(MonitorConnectionState.CONNECTED)
                    }
                    "plugin.rpc.closed", "rpc_error" -> {
                        if ((type == "rpc_error" && p.optString("requestId") == "sub_watch") ||
                            (type == "plugin.rpc.closed" && p.optString("subscriptionId") == subscriptionId)) {
                            subscriptionId = null
                            subscriptionPending = false
                            coordinator.connection(MonitorConnectionState.CONNECTED, "观星台订阅中断，使用主机通知")
                        }
                    }
                    "plugin.rpc.event" -> {
                        if (subscriptionId != null && p.optString("subscriptionId") != subscriptionId) continue
                        val envelope = p.optJSONObject("event") ?: continue
                        if (envelope.optString("type") == "counts") {
                            val countsObj = envelope.optJSONObject("counts")
                            if (countsObj != null) {
                                val parsedHosts = parseCountsHosts(countsObj, host, serverLabel)
                                coordinator.updateHostCounts("ws:$host", parsedHosts)
                            }
                            val activeEvents = envelope.optJSONArray("activeEvents")
                            if (activeEvents != null) {
                                val refs = buildList {
                                    for (i in 0 until activeEvents.length()) {
                                        val item = activeEvents.optJSONObject(i) ?: continue
                                        add(ActiveWatchAlertRef(item.optString("id"), item.optString("agentId"),
                                            item.optString("category"), item.optString("requestId"),
                                            item.optString("serverId").ifBlank { host }))
                                    }
                                }
                                coordinator.reconcileActiveNotifications(refs)
                            } else if (countsObj != null && listOf("question", "permission", "failed", "completed")
                                    .all { countsObj.optInt(it, 0) == 0 }) {
                                coordinator.reconcileActiveNotifications(emptyList())
                            }
                            continue
                        }
                        val seq = envelope.optLong("seq", -1)
                        val data = envelope.optJSONObject("event")
                        if (envelope.optString("type") == "attention_updated" && data != null && data.optBoolean("handled")) {
                            WatchNotificationChannels.cancelAlert(appContext, data.optString("id"), data.optString("agentId"),
                                data.optString("category"), data.optJSONObject("permission")?.optString("requestId").orEmpty(),
                                data.optString("serverId").ifBlank { host })
                        }
                        if (seq <= cursor) continue
                        if (envelope.optString("type") == "attention" && data != null && !data.optBoolean("handled")) {
                            val agent = data.optString("agentId")
                            if (agent.isNotBlank() && data.optString("id").isNotBlank()) {
                                val evHost = data.optString("hostLabel").ifBlank { serverLabel }
                                val evWs = data.optString("workspaceName")
                                val eventServer = data.optString("serverId").ifBlank { host }
                                notify(eventServer, WatchNotificationEvent(
                                    id = data.optString("id"),
                                    category = data.optString("category"),
                                    agentId = agent,
                                    agentTitle = data.optString("agentTitle", agent),
                                    summary = "",
                                    timestampMs = timestamp(data.optString("createdAt")),
                                    hostLabel = evHost,
                                    workspaceName = evWs,
                                    requestId = data.optJSONObject("permission")?.optString("requestId").orEmpty(),
                                    serverId = eventServer
                                ), "plugin")
                            }
                        }
                        cursor = seq
                        prefs.edit().putLong("seq/$host", cursor).apply()
                    }
                    "agent_attention_required", "agent_permission_request" -> if (subscriptionId == null) {
                        val agent = p.optString("agentId")
                        if (agent.isEmpty() || !p.optBoolean("shouldNotify", true)) continue
                        val permission = p.optJSONObject("request")
                        val category = if (type == "agent_permission_request") "permission" else when (p.optString("reason")) {
                            "error" -> "failed"; "permission" -> "permission"; "finished" -> "completed"; else -> continue
                        }
                        val notification = p.optJSONObject("notification")
                        val stamp = p.optString("timestamp")
                        val id = permission?.optString("id").orEmpty().ifBlank { "$agent/$category/$stamp" }
                        notify(host, WatchNotificationEvent(
                            id = id,
                            category = category,
                            agentId = agent,
                            agentTitle = notification?.optString("title", agent) ?: agent,
                            summary = "",
                            timestampMs = timestamp(stamp),
                            hostLabel = serverLabel,
                            requestId = permission?.optString("id").orEmpty(),
                            serverId = host
                        ), type)
                    }
                }
            }
        } finally {
            server?.let { coordinator.removeCountsSource("ws:$it") }
            handshakeTimeout.cancel()
            ping?.cancel()
            socket.close()
        }
    }

    private fun parseCountsHosts(countsObj: JSONObject, reporterServerId: String, reporterLabel: String): List<HostLiveCounts> {
        val hostsArr = countsObj.optJSONArray("hosts")
        val list = mutableListOf<HostLiveCounts>()
        if (hostsArr != null && hostsArr.length() > 0) {
            for (i in 0 until hostsArr.length()) {
                val item = hostsArr.optJSONObject(i) ?: continue
                val sid = item.optString("serverId").trim()
                if (sid.isEmpty()) continue
                val authoritative = item.optBoolean("authoritative", sid == reporterServerId)
                val label = item.optString("hostLabel").trim().ifBlank {
                    if (sid == reporterServerId) reporterLabel.ifBlank { sid } else sid
                }
                list.add(
                    HostLiveCounts(
                        serverId = sid,
                        hostLabel = label,
                        running = item.optInt("running", 0).coerceAtLeast(0),
                        question = item.optInt("question", 0).coerceAtLeast(0),
                        permission = item.optInt("permission", 0).coerceAtLeast(0),
                        failed = item.optInt("failed", 0).coerceAtLeast(0),
                        completed = item.optInt("completed", 0).coerceAtLeast(0),
                        totalActive = item.optInt("totalActive", 0).coerceAtLeast(0),
                        authoritative = authoritative,
                        reporterServerId = if (authoritative) sid else reporterServerId
                    )
                )
            }
        }
        if (list.isEmpty()) {
            list.add(
                HostLiveCounts(
                    serverId = reporterServerId,
                    hostLabel = reporterLabel.ifBlank { reporterServerId },
                    running = countsObj.optInt("running", 0).coerceAtLeast(0),
                    question = countsObj.optInt("question", 0).coerceAtLeast(0),
                    permission = countsObj.optInt("permission", 0).coerceAtLeast(0),
                    failed = countsObj.optInt("failed", 0).coerceAtLeast(0),
                    completed = countsObj.optInt("completed", 0).coerceAtLeast(0),
                    totalActive = countsObj.optInt("totalActive", 0).coerceAtLeast(0),
                    authoritative = true,
                    reporterServerId = reporterServerId
                )
            )
        }
        return list
    }
    private fun timestamp(s: String) = runCatching { Instant.parse(s).toEpochMilli() }.getOrElse { System.currentTimeMillis() }
    fun close() {
        http.dispatcher.cancelAll()
        http.connectionPool.evictAll()
        http.dispatcher.executorService.shutdown()
    }
}
