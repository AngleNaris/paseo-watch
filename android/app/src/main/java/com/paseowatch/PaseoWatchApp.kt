package com.paseowatch

import android.app.Activity
import android.app.Application
import android.os.Bundle
import androidx.appcompat.app.AppCompatDelegate
import com.paseowatch.core.AppThemeMode
import com.paseowatch.core.DefaultWatchCoordinator
import com.paseowatch.core.WatchCoordinator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.launch

class PaseoWatchApp : Application() {
    internal lateinit var watchCoordinator: DefaultWatchCoordinator
        private set
    override fun onCreate() {
        super.onCreate()
        instance = this
        watchCoordinator = DefaultWatchCoordinator(this)
        CoroutineScope(Dispatchers.Main.immediate).launch {
            coordinator.config.map { it.appThemeMode }.distinctUntilChanged().collect { mode ->
                AppCompatDelegate.setDefaultNightMode(
                    when (mode) {
                        AppThemeMode.SYSTEM -> AppCompatDelegate.MODE_NIGHT_FOLLOW_SYSTEM
                        AppThemeMode.DARK -> AppCompatDelegate.MODE_NIGHT_YES
                        AppThemeMode.LIGHT -> AppCompatDelegate.MODE_NIGHT_NO
                    }
                )
            }
        }
        registerActivityLifecycleCallbacks(object : ActivityLifecycleCallbacks {
            override fun onActivityResumed(activity: Activity) {
                if (coordinator.config.value.backgroundMonitorEnabled) coordinator.startBackgroundMonitor()
            }
            override fun onActivityCreated(activity: Activity, state: Bundle?) {}
            override fun onActivityStarted(activity: Activity) {}
            override fun onActivityPaused(activity: Activity) {}
            override fun onActivityStopped(activity: Activity) {}
            override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) {}
            override fun onActivityDestroyed(activity: Activity) {}
        })
    }
    companion object {
        lateinit var instance: PaseoWatchApp
            private set
        val coordinator: WatchCoordinator get() = instance.watchCoordinator
    }
}
