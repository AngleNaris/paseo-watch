package com.paseowatch.core

import kotlinx.coroutines.flow.StateFlow

interface WatchCoordinator {
    val config: StateFlow<WatchConfig>
    val networkVersion: StateFlow<Long>
    val activeRoute: StateFlow<ResolvedRoute>
    val monitorStatus: StateFlow<MonitorStatus>

    fun saveConfig(newConfig: WatchConfig)
    suspend fun refreshRoute(forceReprobe: Boolean = true): ResolvedRoute
    suspend fun testRoutes(candidate: WatchConfig): RouteProbeReport
    fun setRoutePreference(pref: RoutePreference)
    fun clearUnreadCount()
    fun updateCounts(counts: WatchLiveCounts)
    fun reconcileActiveNotifications(activeEvents: List<ActiveWatchAlertRef>)
    fun updateHostCounts(sourceKey: String, hosts: List<HostLiveCounts>)
    fun removeCountsSource(sourceKey: String)
    fun clearCountsSourcesWithPrefix(prefix: String)
    fun startBackgroundMonitor()
    fun stopBackgroundMonitor()
}
