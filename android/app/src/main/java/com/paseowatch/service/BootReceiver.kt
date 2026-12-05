package com.paseowatch.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import com.paseowatch.PaseoWatchApp

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        val coordinator = PaseoWatchApp.coordinator
        if (!coordinator.config.value.backgroundMonitorEnabled) return
        if (Build.VERSION.SDK_INT >= 35) {
            WatchNotificationChannels.resume(context, "设备已重启，打开应用可恢复后台通知")
        } else coordinator.startBackgroundMonitor()
    }
}
