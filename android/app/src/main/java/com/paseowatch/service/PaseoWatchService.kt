package com.paseowatch.service

import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import com.paseowatch.PaseoWatchApp
import com.paseowatch.core.*
import com.paseowatch.network.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*

class PaseoWatchService : Service() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val coordinator get() = PaseoWatchApp.instance.watchCoordinator
    private lateinit var ws: PaseoWsClient
    private data class Connection(val url: String, val password: String, val network: Long, val offer: RelayOffer? = null)

    override fun onCreate() {
        super.onCreate()
        WatchNotificationChannels.create(this)
        val notification = WatchNotificationChannels.status(this, coordinator.monitorStatus.value)
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(WatchNotificationChannels.STATUS_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
            } else startForeground(WatchNotificationChannels.STATUS_ID, notification)
        } catch (e: IllegalStateException) {
            coordinator.connection(MonitorConnectionState.STOPPED, e.localizedMessage ?: "系统暂时限制后台监听")
            stopSelf()
            WatchNotificationChannels.resume(this, "系统限制了后台监听，打开应用可继续")
            return
        }
        coordinator.serviceStarted()
        ws = PaseoWsClient(this, coordinator) { event ->
            if (WatchNotificationChannels.alert(this, event)) coordinator.notified(event)
        }
        scope.launch {
            combine(coordinator.activeRoute, coordinator.config, coordinator.networkVersion) { route, c, epoch ->
                if (!c.backgroundMonitorEnabled || route.activeUrl.isBlank()) return@combine null
                if (route.kind == RouteKind.RELAY && c.remoteMode == RemoteMode.RELAY) {
                    val offer = parseRelayPairingInput(c.relayPairingLink) ?: return@combine null
                    val webUrl = runCatching { buildRelayWebViewUrl(offer, c.relayWebAppUrl, c.daemonPassword) }.getOrNull()
                    if (webUrl != route.activeUrl) return@combine null
                    return@combine Connection(buildRelayWebSocketUrl(offer), c.daemonPassword.ifBlank { offer.password.orEmpty() }, epoch, offer)
                }
                val base = when {
                    route.kind == RouteKind.LAN -> c.lanUrl
                    route.kind == RouteKind.PUBLIC && c.remoteMode == RemoteMode.CUSTOM_URL -> c.publicUrl
                    else -> return@combine null
                }
                val url = endpoint(base) ?: return@combine null
                if (url.toString().trimEnd('/') == route.activeUrl)
                    Connection(url.newBuilder().addPathSegment("ws").build().toString(), c.daemonPassword, epoch)
                else null
            }.distinctUntilChanged().collectLatest { target ->
                if (target == null) coordinator.connection(MonitorConnectionState.DISCONNECTED, "等待可用路由")
                else ws.run(target.url, target.password, target.offer)
            }
        }
        scope.launch {
            coordinator.monitorStatus.map { listOf(it.state, it.activeRoute.kind, it.lastError, it.counts.hosts.size) }.distinctUntilChanged().collect {
                getSystemService(NotificationManager::class.java).notify(WatchNotificationChannels.STATUS_ID,
                    WatchNotificationChannels.status(this@PaseoWatchService, coordinator.monitorStatus.value))
            }
        }
    }
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!::ws.isInitialized || !coordinator.config.value.backgroundMonitorEnabled) { stopSelf(); return START_NOT_STICKY }
        return START_STICKY
    }
    override fun onTimeout(startId: Int, fgsType: Int) {
        coordinator.connection(MonitorConnectionState.STOPPED, "系统后台同步时限已到")
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
        WatchNotificationChannels.resume(this, "系统后台同步时限已到，打开应用可继续接收通知")
    }
    override fun onBind(intent: Intent?): IBinder? = null
    override fun onDestroy() {
        scope.cancel()
        if (::ws.isInitialized) ws.close()
        coordinator.serviceEnded()
        super.onDestroy()
    }
}
