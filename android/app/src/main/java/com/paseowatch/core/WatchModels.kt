package com.paseowatch.core

enum class RouteKind {
    LAN,
    RELAY,
    PUBLIC,
    NONE
}

enum class RemoteMode { RELAY, CUSTOM_URL }

enum class RoutePreference {
    AUTO,
    FORCE_LAN,
    FORCE_PUBLIC
}

enum class AppThemeMode {
    SYSTEM,
    DARK,
    LIGHT
}

enum class MonitorConnectionState {
    STOPPED,
    CONNECTING,
    CONNECTED,
    AUTH_FAILED,
    DISCONNECTED
}

data class WatchConfig(
    val lanUrl: String = "",
    val remoteMode: RemoteMode = RemoteMode.RELAY,
    val relayPairingLink: String = "",
    val relayWebAppUrl: String = "https://app.paseo.sh",
    val publicUrl: String = "",
    val homeWifiSsids: String = "", // comma-separated, optional hint
    val daemonPassword: String = "",
    val routePreference: RoutePreference = RoutePreference.AUTO,
    val lanProbeTimeoutMs: Int = 1800,
    val backgroundMonitorEnabled: Boolean = true,
    val notifyOnCompleted: Boolean = true,
    val notifyOnQuestion: Boolean = true,
    val notifyOnPermission: Boolean = true,
    val notifyOnFailed: Boolean = true,
    val forceDarkWebChrome: Boolean = false,
    val appThemeMode: AppThemeMode = AppThemeMode.SYSTEM
)

data class ResolvedRoute(
    val kind: RouteKind = RouteKind.NONE,
    val activeUrl: String = "",
    val latencyMs: Long? = null,
    val reason: String = "",
    val checkedAtMs: Long = 0L
)

data class RouteProbeReport(
    val lanReachable: Boolean,
    val lanLatencyMs: Long?,
    val lanError: String?,
    val publicReachable: Boolean,
    val publicLatencyMs: Long?,
    val publicError: String?,
    val recommended: ResolvedRoute
)

data class WatchNotificationEvent(
    val id: String,
    val category: String, // completed | question | permission | failed
    val agentId: String,
    val agentTitle: String,
    val summary: String,
    val timestampMs: Long,
    val hostLabel: String = "",
    val workspaceName: String = "",
    val requestId: String = "",
    val serverId: String = ""
)

data class ActiveWatchAlertRef(
    val id: String,
    val agentId: String,
    val category: String,
    val requestId: String = "",
    val serverId: String = ""
)

data class HostLiveCounts(
    val serverId: String,
    val hostLabel: String = "",
    val running: Int = 0,
    val question: Int = 0,
    val permission: Int = 0,
    val failed: Int = 0,
    val completed: Int = 0,
    val totalActive: Int = 0,
    val authoritative: Boolean = true,
    val reporterServerId: String = serverId,
    val stale: Boolean = false,
    val businessHealth: String = "healthy",
    val status: String = "online",
    val enabled: Boolean = true,
    val lastSuccessAt: String? = null
) {
    val health: HostMonitorHealth get() = when {
        !enabled -> HostMonitorHealth.DISABLED
        status == "offline" -> HostMonitorHealth.OFFLINE
        status == "unknown" -> HostMonitorHealth.UNKNOWN
        businessHealth == "unreachable" -> HostMonitorHealth.UNREACHABLE
        stale || businessHealth != "healthy" || status != "online" -> HostMonitorHealth.DEGRADED
        else -> HostMonitorHealth.ONLINE
    }
}

enum class HostMonitorHealth { ONLINE, DEGRADED, OFFLINE, UNREACHABLE, UNKNOWN, DISABLED }

data class WatchLiveCounts(
    val running: Int = 0,
    val question: Int = 0,
    val permission: Int = 0,
    val failed: Int = 0,
    val hasData: Boolean = false,
    val hosts: List<HostLiveCounts> = emptyList()
)

data class MonitorStatus(
    val state: MonitorConnectionState = MonitorConnectionState.STOPPED,
    val activeRoute: ResolvedRoute = ResolvedRoute(),
    val lastError: String? = null,
    val unreadNotifications: Int = 0,
    val lastEvent: WatchNotificationEvent? = null,
    val counts: WatchLiveCounts = WatchLiveCounts()
)
