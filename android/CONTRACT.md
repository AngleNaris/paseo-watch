# Android Core ↔ UI Kotlin Contract (`com.paseowatch`)

This contract freezes the exact Kotlin types, package boundaries, and interfaces shared between:
- **Backend/Core/Service (owned by Codex)**:
  - `com.paseowatch.core.*`
  - `com.paseowatch.network.*`
  - `com.paseowatch.service.*`
  - `android/` Gradle setup (`settings.gradle.kts`, `build.gradle.kts`, `app/build.gradle.kts`, `Dockerfile.build`, `AndroidManifest.xml`, `PaseoWatchApp.kt`)
- **Frontend/UI (owned by KFL Frontend Subagent)**:
  - `com.paseowatch.ui.*` (`MainActivity.kt`, `SettingsActivity.kt`, `WebViewHost.kt`, `ThemeBridge.kt`)
  - `android/app/src/main/res/**` (layouts, drawables, values, XML resources)

**Important**: Use standard AndroidX Views + Material/AppCompat + WebView + Kotlin Coroutines `StateFlow` (NOT Jetpack Compose) so the Gradle build stays super fast, small, and deterministic inside Docker, while still giving KFL pixel-level control over XML/View styles, typography, spacing, and zero-focus-outline states.

## Exact Shared Data Classes (in `com.paseowatch.core.WatchModels.kt`, owned by Codex)

```kotlin
package com.paseowatch.core

enum class RouteKind {
    LAN,
    RELAY,
    PUBLIC,
    NONE
}

enum class RemoteMode {
    RELAY,
    CUSTOM_URL
}

enum class RoutePreference {
    AUTO,
    FORCE_LAN,
    FORCE_PUBLIC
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
    val forceDarkWebChrome: Boolean = false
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
    val timestampMs: Long
)

data class MonitorStatus(
    val state: MonitorConnectionState = MonitorConnectionState.STOPPED,
    val activeRoute: ResolvedRoute = ResolvedRoute(),
    val lastError: String? = null,
    val unreadNotifications: Int = 0,
    val lastEvent: WatchNotificationEvent? = null
)
```

## Exact Shared Controller API (in `com.paseowatch.core.WatchCoordinator.kt`, owned by Codex)

`PaseoWatchApp.coordinator` exposes a process-wide singleton `WatchCoordinator`:

```kotlin
package com.paseowatch.core

import kotlinx.coroutines.flow.StateFlow

interface WatchCoordinator {
    val config: StateFlow<WatchConfig>
    val activeRoute: StateFlow<ResolvedRoute>
    val monitorStatus: StateFlow<MonitorStatus>

    fun saveConfig(newConfig: WatchConfig)
    suspend fun refreshRoute(forceReprobe: Boolean = true): ResolvedRoute
    suspend fun testRoutes(candidate: WatchConfig): RouteProbeReport
    fun setRoutePreference(pref: RoutePreference)
    fun clearUnreadCount()
    fun startBackgroundMonitor()
    fun stopBackgroundMonitor()
}
```

And `PaseoWatchApp` (`com.paseowatch.PaseoWatchApp`, owned by Codex) exposes:
```kotlin
companion object {
    lateinit var instance: PaseoWatchApp
        private set
    val coordinator: WatchCoordinator get() = instance.watchCoordinator
}
```

## Notification Deep-Link Extras (in `com.paseowatch.service.WatchNotificationChannels.kt`, owned by Codex)

```kotlin
object WatchIntentExtras {
    const val EXTRA_OPEN_WATCH = "com.paseowatch.OPEN_WATCH"
    const val EXTRA_AGENT_ID = "com.paseowatch.AGENT_ID"
    const val EXTRA_EVENT_ID = "com.paseowatch.EVENT_ID"
}
```

## WebView JS Bridge Contract (optional helper)
- MainActivity's `WebView` loads `activeRoute.activeUrl`.
- When opened from a notification (`EXTRA_OPEN_WATCH == true`), MainActivity ensures WebView is on the active route and stores/clears unread count.
- `SettingsActivity` edits `WatchConfig`, runs `coordinator.testRoutes(draft)` for real latency/reachability feedback on BOTH LAN & Public URLs, saves via `coordinator.saveConfig(draft)`, and allows starting/stopping the background monitor service + requesting POST_NOTIFICATIONS & battery optimization exemption.
- Activity class names registered in `AndroidManifest.xml`:
  - `com.paseowatch.ui.MainActivity` (launcher, `singleTop`)
  - `com.paseowatch.ui.SettingsActivity` (parent `MainActivity`)
