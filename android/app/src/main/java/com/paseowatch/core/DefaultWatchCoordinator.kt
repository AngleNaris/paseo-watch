package com.paseowatch.core

import android.content.Context
import android.content.Intent
import android.os.SystemClock
import androidx.core.content.ContextCompat
import com.paseowatch.network.NetworkChangeWatcher
import com.paseowatch.network.NetworkRouteResolver
import com.paseowatch.network.LanFailureCircuit
import com.paseowatch.network.endpoint
import com.paseowatch.service.PaseoWatchService
import com.paseowatch.service.WatchNotificationChannels
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

internal class DefaultWatchCoordinator(private val context: Context) : WatchCoordinator {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val saved = WatchConfigStore(context)
    private val runtime = context.getSharedPreferences("watch_runtime", Context.MODE_PRIVATE)
    private val currentConfig = MutableStateFlow(saved.read())
    private val currentRoute = MutableStateFlow(ResolvedRoute())
    private val status = MutableStateFlow(MonitorStatus(unreadNotifications = runtime.getInt("unread", 0)))
    override val config = currentConfig.asStateFlow()
    override val activeRoute = currentRoute.asStateFlow()
    override val monitorStatus = status.asStateFlow()
    private val resolver = NetworkRouteResolver()
    private val routeLock = Mutex()
    private val lanCircuit = LanFailureCircuit()
    private var lanRecovery: Job? = null
    private var refresh: Job? = null
    private var started = false
    private data class CountSourceSnapshot(val hosts: List<HostLiveCounts>, val updatedAtMs: Long)
    private val countsLock = Any()
    private val countSources = linkedMapOf<String, CountSourceSnapshot>()
    private var primaryWsServerId: String = ""
    private var legacyCounts: WatchLiveCounts? = null

    // Increment after probing the new default network, even when its selected URL is identical.
    private val version = MutableStateFlow(0L)
    override val networkVersion = version.asStateFlow()

    private val watcher = NetworkChangeWatcher(context) {
        scope.launch {
            lanCircuit.reset()
            lanRecovery?.cancel()
            refresh?.cancel()
            refresh = launch {
                delay(400)
                val first = refreshRoute(forceReprobe = true)
                version.update { it + 1 }
                // Wi-Fi DHCP / local ARP can take ~1s after association: re-check once if not on LAN yet.
                if (config.value.routePreference == RoutePreference.AUTO && first.kind != RouteKind.LAN) {
                    delay(1400)
                    val second = refreshRoute(forceReprobe = true)
                    if (second.kind != first.kind || second.activeUrl != first.activeUrl) {
                        version.update { it + 1 }
                    }
                }
            }
        }
    }

    init {
        watcher.start()
        scope.launch { refreshRoute(forceReprobe = true) }
    }

    override fun saveConfig(newConfig: WatchConfig) {
        val old = config.value
        saved.write(newConfig)
        currentConfig.value = newConfig
        if (
            old.lanUrl != newConfig.lanUrl ||
            old.remoteMode != newConfig.remoteMode ||
            old.relayPairingLink != newConfig.relayPairingLink ||
            old.relayWebAppUrl != newConfig.relayWebAppUrl ||
            old.daemonPassword != newConfig.daemonPassword ||
            old.publicUrl != newConfig.publicUrl ||
            old.routePreference != newConfig.routePreference ||
            old.lanProbeTimeoutMs != newConfig.lanProbeTimeoutMs ||
            old.homeWifiSsids != newConfig.homeWifiSsids
        ) {
            scope.launch {
                lanCircuit.reset()
                lanRecovery?.cancel()
                refreshRoute(forceReprobe = true)
                version.update { it + 1 }
            }
        }
        if (old.backgroundMonitorEnabled != newConfig.backgroundMonitorEnabled) {
            if (newConfig.backgroundMonitorEnabled) startBackgroundMonitor() else stopBackgroundMonitor()
        }
    }

    override suspend fun refreshRoute(forceReprobe: Boolean): ResolvedRoute = routeLock.withLock {
        var value = currentRoute.value
        if (forceReprobe || value.checkedAtMs == 0L) {
            do {
                val configAtStart = config.value
                value = resolver.resolve(configAtStart, lanCircuit.blocked(configAtStart.lanUrl,
                    configAtStart.routePreference, SystemClock.elapsedRealtime()))
            } while (configAtStart != config.value)
            currentRoute.value = value
            status.update { it.copy(activeRoute = value) }
        }
        value
    }

    override suspend fun testRoutes(candidate: WatchConfig) = resolver.test(candidate)

    private fun isCurrentLanSocket(url: String): Boolean = currentRoute.value.kind == RouteKind.LAN &&
        endpoint(config.value.lanUrl)?.newBuilder()?.addPathSegment("ws")?.build()?.toString() == url

    fun transportHealthy(url: String) {
        if (isCurrentLanSocket(url)) lanCircuit.healthy(config.value.lanUrl)
    }

    suspend fun transportFailed(url: String) {
        if (!isCurrentLanSocket(url) || !lanCircuit.failed(config.value.lanUrl,
                config.value.routePreference, SystemClock.elapsedRealtime())) return
        // Schedule recovery independently: publishing a new route cancels this socket owner.
        lanRecovery?.cancel()
        lanRecovery = scope.launch {
            delay(lanCircuit.cooldownMs)
            refreshRoute(forceReprobe = true)
        }
        refreshRoute(forceReprobe = true)
    }
    override fun setRoutePreference(pref: RoutePreference) = saveConfig(config.value.copy(routePreference = pref))

    override fun clearUnreadCount() {
        status.update { it.copy(unreadNotifications = 0) }
        runtime.edit().putInt("unread", 0).apply()
    }

    fun notified(event: WatchNotificationEvent) {
        val next = status.value.unreadNotifications + 1
        status.update { it.copy(unreadNotifications = next, lastEvent = event) }
        runtime.edit().putInt("unread", next).apply()
    }

    fun connection(state: MonitorConnectionState, error: String? = null) {
        if (state == MonitorConnectionState.DISCONNECTED ||
            state == MonitorConnectionState.AUTH_FAILED ||
            state == MonitorConnectionState.STOPPED
        ) {
            clearCountsSourcesWithPrefix("ws:")
        }
        status.update { it.copy(state = state, lastError = error) }
    }

    override fun reconcileActiveNotifications(activeEvents: List<ActiveWatchAlertRef>) {
        WatchNotificationChannels.reconcileActiveAlerts(context, activeEvents)
    }

    override fun updateCounts(counts: WatchLiveCounts) {
        synchronized(countsLock) {
            legacyCounts = counts
            val next = if (countSources.isNotEmpty()) computeAggregatedCountsLocked() else counts
            publishCountsLocked(next)
        }
    }

    override fun updateHostCounts(sourceKey: String, hosts: List<HostLiveCounts>) {
        if (sourceKey.isBlank()) return
        synchronized(countsLock) {
            if (sourceKey.startsWith("ws:")) {
                val sid = sourceKey.removePrefix("ws:")
                if (sid.isNotBlank()) primaryWsServerId = sid
            }
            val cleaned = hosts.filter { it.serverId.isNotBlank() }
            if (cleaned.isEmpty()) {
                countSources.remove(sourceKey)
            } else {
                countSources[sourceKey] = CountSourceSnapshot(cleaned, SystemClock.elapsedRealtime())
            }
            publishCountsLocked(computeAggregatedCountsLocked())
        }
    }

    override fun removeCountsSource(sourceKey: String) {
        if (sourceKey.isBlank()) return
        synchronized(countsLock) {
            if (countSources.remove(sourceKey) == null) return
            publishCountsLocked(computeAggregatedCountsLocked())
        }
    }

    override fun clearCountsSourcesWithPrefix(prefix: String) {
        synchronized(countsLock) {
            val removed = countSources.entries.removeAll { it.key.startsWith(prefix) }
            if (!removed) return
            publishCountsLocked(computeAggregatedCountsLocked())
        }
    }

    private fun publishCountsLocked(next: WatchLiveCounts) {
        status.update { current ->
            if (current.counts == next) current else current.copy(counts = next)
        }
    }

    private fun computeAggregatedCountsLocked(): WatchLiveCounts {
        if (countSources.isEmpty()) {
            return legacyCounts ?: WatchLiveCounts()
        }
        data class Winner(val host: HostLiveCounts, val updatedAtMs: Long, var bestLabel: String)
        val merged = linkedMapOf<String, Winner>()
        for (snapshot in countSources.values) {
            for (item in snapshot.hosts) {
                val sid = item.serverId
                if (sid.isBlank()) continue
                val candidateLabel = item.hostLabel.trim()
                val existing = merged[sid]
                if (existing == null) {
                    merged[sid] = Winner(item, snapshot.updatedAtMs, candidateLabel.ifBlank { sid })
                } else {
                    val replace = (item.authoritative && !existing.host.authoritative) ||
                        (item.authoritative == existing.host.authoritative && snapshot.updatedAtMs >= existing.updatedAtMs)
                    val preferredLabel = pickBetterLabel(existing.bestLabel, candidateLabel, sid, replace)
                    if (replace) {
                        merged[sid] = Winner(item, snapshot.updatedAtMs, preferredLabel)
                    } else {
                        existing.bestLabel = preferredLabel
                    }
                }
            }
        }
        if (merged.isEmpty()) {
            return legacyCounts ?: WatchLiveCounts()
        }
        val sortedHosts = merged.values
            .map { winner ->
                val h = winner.host
                val reporter = if (h.authoritative) {
                    h.serverId
                } else {
                    h.reporterServerId.ifBlank { primaryWsServerId.ifBlank { h.serverId } }
                }
                h.copy(
                    hostLabel = winner.bestLabel.ifBlank { h.serverId },
                    reporterServerId = reporter
                )
            }
            .sortedWith(
                compareByDescending<HostLiveCounts> { it.serverId == primaryWsServerId }
                    .thenBy { it.hostLabel.lowercase() }
                    .thenBy { it.serverId }
            )
        var running = 0
        var question = 0
        var permission = 0
        var failed = 0
        for (h in sortedHosts) {
            running += h.running.coerceAtLeast(0)
            question += h.question.coerceAtLeast(0)
            permission += h.permission.coerceAtLeast(0)
            failed += h.failed.coerceAtLeast(0)
        }
        return WatchLiveCounts(
            running = running,
            question = question,
            permission = permission,
            failed = failed,
            hasData = true,
            hosts = sortedHosts
        )
    }

    private fun pickBetterLabel(current: String, incoming: String, serverId: String, preferIncoming: Boolean): String {
        val currentHuman = current.isNotBlank() && current != serverId
        val incomingHuman = incoming.isNotBlank() && incoming != serverId
        return when {
            incomingHuman && !currentHuman -> incoming
            currentHuman && !incomingHuman -> current
            preferIncoming && incoming.isNotBlank() -> incoming
            current.isNotBlank() -> current
            incoming.isNotBlank() -> incoming
            else -> serverId
        }
    }

    fun serviceStarted() { started = true }
    fun serviceEnded() {
        started = false
        if (status.value.state != MonitorConnectionState.STOPPED) connection(MonitorConnectionState.STOPPED)
    }

    override fun startBackgroundMonitor() {
        if (!config.value.backgroundMonitorEnabled || started) return
        try {
            ContextCompat.startForegroundService(context, Intent(context, PaseoWatchService::class.java))
            started = true
        } catch (e: IllegalStateException) {
            connection(MonitorConnectionState.STOPPED, e.localizedMessage)
        }
    }

    override fun stopBackgroundMonitor() {
        context.stopService(Intent(context, PaseoWatchService::class.java))
        started = false
        connection(MonitorConnectionState.STOPPED)
    }
}
