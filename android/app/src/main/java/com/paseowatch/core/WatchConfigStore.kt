package com.paseowatch.core

import android.content.Context
import okio.ByteString.Companion.encodeUtf8

internal class WatchConfigStore(context: Context) {
    private val prefs = context.getSharedPreferences("watch_config", Context.MODE_PRIVATE)

    fun read(): WatchConfig {
        val d = WatchConfig()
        val theme = prefs.getString("app_theme", null)
        if (!prefs.contains("remote_mode")) {
            // Match the two retired defaults without shipping personal hostnames in the APK.
            fun migrated(key: String, fingerprint: String): String {
                val value = prefs.getString(key, "").orEmpty()
                val normalized = value.trim().trimEnd('/').lowercase(java.util.Locale.ROOT)
                return if (normalized.encodeUtf8().sha256().hex() == fingerprint) "" else value
            }
            val lan = migrated("lan", "770506f58839028b0f88c8312480dfe122247df81f421e80f8eb87414dfcd33f")
            val remote = migrated("public", "c3cba9d4cddb0ed3cd687a624fb0e12ae253baf3e9a8676ea08599ce54a5c229")
            val mode = if (remote.isBlank()) RemoteMode.RELAY else RemoteMode.CUSTOM_URL
            prefs.edit().putString("lan", lan).putString("public", remote)
                .putString("remote_mode", mode.name).apply()
        }
        return WatchConfig(
            remoteMode = RemoteMode.entries.find { it.name == prefs.getString("remote_mode", null) } ?: d.remoteMode,
            relayPairingLink = prefs.getString("relay_link", "").orEmpty(),
            relayWebAppUrl = prefs.getString("relay_web_app", d.relayWebAppUrl) ?: d.relayWebAppUrl,
            lanUrl = prefs.getString("lan", d.lanUrl) ?: d.lanUrl,
            publicUrl = prefs.getString("public", d.publicUrl) ?: d.publicUrl,
            homeWifiSsids = prefs.getString("ssids", "") ?: "",
            daemonPassword = prefs.getString("password", "") ?: "",
            routePreference = RoutePreference.entries.find { it.name == prefs.getString("route", null) } ?: d.routePreference,
            lanProbeTimeoutMs = prefs.getInt("timeout", d.lanProbeTimeoutMs),
            backgroundMonitorEnabled = prefs.getBoolean("monitor", d.backgroundMonitorEnabled),
            notifyOnCompleted = prefs.getBoolean("completed", d.notifyOnCompleted),
            notifyOnQuestion = prefs.getBoolean("question", d.notifyOnQuestion),
            notifyOnPermission = prefs.getBoolean("permission", d.notifyOnPermission),
            notifyOnFailed = prefs.getBoolean("failed", d.notifyOnFailed),
            forceDarkWebChrome = prefs.getBoolean("dark", d.forceDarkWebChrome),
            appThemeMode = AppThemeMode.entries.find { it.name == theme } ?: d.appThemeMode
        )
    }

    fun write(c: WatchConfig) {
        prefs.edit()
            .putString("lan", c.lanUrl).putString("public", c.publicUrl)
            .putString("remote_mode", c.remoteMode.name).putString("relay_link", c.relayPairingLink)
            .putString("relay_web_app", c.relayWebAppUrl)
            .putString("ssids", c.homeWifiSsids).putString("password", c.daemonPassword)
            .putString("route", c.routePreference.name).putInt("timeout", c.lanProbeTimeoutMs)
            .putBoolean("monitor", c.backgroundMonitorEnabled).putBoolean("completed", c.notifyOnCompleted)
            .putBoolean("question", c.notifyOnQuestion).putBoolean("permission", c.notifyOnPermission)
            .putBoolean("failed", c.notifyOnFailed).putBoolean("dark", c.forceDarkWebChrome)
            .putString("app_theme", c.appThemeMode.name)
            .apply()
    }
}
