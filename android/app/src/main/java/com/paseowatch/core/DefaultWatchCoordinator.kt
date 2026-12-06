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
    private val countsLock = Any()
    private val countsRegistry = HostCountsRegistry()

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
        if (old.lanUrl != newConfig.lanUrl || old.publicUrl != newConfig.publicUrl ||
            old.remoteMode != newConfig.remoteMode || old.relayPairingLink != newConfig.relayPairingLink ||
            old.relayWebAppUrl != newConfig.relayWebAppUrl || old.daemonPassword != newConfig.daemonPassword) {
            synchronized(countsLock) { countsRegistry.clear(); publishCountsLocked() }
        }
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

    override fun updateCounts(counts: WatchLiveCounts) = synchronized(countsLock) {
        countsRegistry.updateLegacy(counts)
        publishCountsLocked()
    }

    override fun updateHostCounts(sourceKey: String, hosts: List<HostLiveCounts>) = synchronized(countsLock) {
        countsRegistry.update(sourceKey, hosts, SystemClock.elapsedRealtime())
        publishCountsLocked()
    }

    override fun removeCountsSource(sourceKey: String) = synchronized(countsLock) {
        countsRegistry.invalidate(sourceKey)
        publishCountsLocked()
    }

    override fun clearCountsSourcesWithPrefix(prefix: String) = synchronized(countsLock) {
        countsRegistry.invalidatePrefix(prefix)
        publishCountsLocked()
    }

    private fun publishCountsLocked() {
        val next = countsRegistry.counts()
        status.update { current -> if (current.counts == next) current else current.copy(counts = next) }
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
