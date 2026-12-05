package com.paseowatch.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import androidx.core.app.NotificationCompat
import com.paseowatch.R
import com.paseowatch.core.*

object WatchIntentExtras {
    const val EXTRA_OPEN_WATCH = "com.paseowatch.OPEN_WATCH"
    const val EXTRA_AGENT_ID = "com.paseowatch.AGENT_ID"
    const val EXTRA_EVENT_ID = "com.paseowatch.EVENT_ID"
}

internal object WatchNotificationChannels {
    const val STATUS_ID = 1
    private const val STATUS = "watch.status"
    const val ALERT = "watch.alerts"
    private const val EVENT_ID = "watch_event_id"
    private const val AGENT_ID = "watch_agent_id"
    private const val CATEGORY = "watch_category"
    private const val REQUEST_ID = "watch_request_id"
    private const val SERVER_ID = "watch_server_id"
    private val themeColor = Color.rgb(92, 170, 184)
    private val turnCategories = setOf("completed", "question", "failed")

    fun create(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannels(listOf(
            NotificationChannel(STATUS, "观星台后台运行状态", NotificationManager.IMPORTANCE_LOW),
            NotificationChannel(ALERT, "观星台对话提醒", NotificationManager.IMPORTANCE_HIGH)
        ))
    }

    private fun open(context: Context, event: WatchNotificationEvent? = null): PendingIntent {
        val intent = Intent().setClassName(context, "com.paseowatch.ui.MainActivity").apply {
            flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(WatchIntentExtras.EXTRA_OPEN_WATCH, true)
            if (event != null) {
                data = Uri.Builder().scheme("paseowatch").authority("attention").appendPath(event.serverId).appendPath(event.id).build()
                putExtra(WatchIntentExtras.EXTRA_AGENT_ID, event.agentId)
                putExtra(WatchIntentExtras.EXTRA_EVENT_ID, event.id)
            }
        }
        return PendingIntent.getActivity(
            context,
            event?.id?.hashCode() ?: 0,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    fun status(context: Context, s: MonitorStatus): Notification {
        val route = when (s.activeRoute.kind) {
            RouteKind.LAN -> "局域网"
            RouteKind.RELAY -> "Relay"
            RouteKind.PUBLIC -> "公网"
            RouteKind.NONE -> "探测中"
        }
        val hostCount = s.counts.hosts.size
        val description = s.lastError ?: when (s.state) {
            MonitorConnectionState.CONNECTED -> {
                val pending = buildList {
                    if (s.counts.permission > 0) add("${s.counts.permission} 待审批")
                    if (s.counts.question > 0) add("${s.counts.question} 等待回答")
                    if (s.counts.failed > 0) add("${s.counts.failed} 出错")
                    if (s.counts.running > 0) add("${s.counts.running} 运行中")
                }
                if (pending.isEmpty()) "已连接 · 监控 $hostCount 台主机 · 一切平稳"
                else (listOf("已连接", "$hostCount 台主机") + pending).joinToString(" · ")
            }
            MonitorConnectionState.CONNECTING -> "正在连接"
            MonitorConnectionState.DISCONNECTED -> "连接中断，正在重试"
            MonitorConnectionState.AUTH_FAILED -> "请检查访问密码"
            MonitorConnectionState.STOPPED -> "正在启动"
        }
        return NotificationCompat.Builder(context, STATUS)
            .setSmallIcon(R.drawable.ic_stat_watch)
            .setContentTitle("观星台运行中 — $route")
            .setContentText(description)
            .setContentIntent(open(context))
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setColor(themeColor)
            .build()
    }

    fun alert(context: Context, e: WatchNotificationEvent): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled() || manager.getNotificationChannel(ALERT)?.importance == NotificationManager.IMPORTANCE_NONE) {
            return false
        }
        val statusLabel = when (e.category) {
            "question" -> "等待回答"
            "permission" -> "待权限审批"
            "failed" -> "执行出错"
            else -> "回合完成"
        }
        val cleanTitle = e.agentTitle.replace(Regex("\\s+"), " ").trim().ifBlank { "未命名对话" }
        val hostName = e.hostLabel.replace(Regex("\\s+"), " ").trim().ifBlank { "观星台" }
        val color = when (e.category) {
            "failed" -> Color.rgb(211, 86, 86)
            "permission" -> Color.rgb(213, 157, 61)
            "question" -> Color.rgb(83, 151, 214)
            else -> themeColor
        }
        val builder = NotificationCompat.Builder(context, ALERT)
            .setSmallIcon(R.drawable.ic_stat_watch)
            .setContentTitle("$statusLabel · $cleanTitle")
            .setContentText(hostName)
            .setColor(color)
            .setCategory(if (e.category == "failed") NotificationCompat.CATEGORY_ERROR else NotificationCompat.CATEGORY_MESSAGE)
            .setWhen(e.timestampMs)
            .setShowWhen(true)
            .addExtras(Bundle().apply {
                putString(EVENT_ID, e.id)
                putString(AGENT_ID, e.agentId)
                putString(CATEGORY, e.category)
                putString(REQUEST_ID, e.requestId)
                putString(SERVER_ID, e.serverId)
            })
            .setContentIntent(open(context, e))
            .setAutoCancel(true)
            .setOnlyAlertOnce(true)
        return try {
            if (e.category != "permission" && e.agentId.isNotBlank()) {
                for (sbn in activeAlerts(manager)) {
                    val extras = sbn.notification.extras
                    if (extras.getString(SERVER_ID).orEmpty() == e.serverId &&
                        extras.getString(AGENT_ID) == e.agentId && extras.getString(CATEGORY) in turnCategories) {
                        manager.cancel(sbn.tag, sbn.id)
                    }
                }
            }
            manager.notify(alertTag(e.serverId, e.id), 0, builder.build())
            true
        } catch (_: SecurityException) {
            false
        }
    }

    private fun activeAlerts(manager: NotificationManager) = manager.activeNotifications.filter {
        it.notification.channelId == ALERT && it.id != STATUS_ID && it.tag != "resume"
    }

    private fun alertTag(serverId: String, eventId: String) = "${serverId.length}:$serverId$eventId"

    private fun identity(extras: Bundle, tag: String?) = AlertIdentity(
        extras.getString(EVENT_ID).orEmpty().ifBlank { tag.orEmpty() }, extras.getString(SERVER_ID).orEmpty(),
        extras.getString(AGENT_ID).orEmpty(), extras.getString(CATEGORY).orEmpty(), extras.getString(REQUEST_ID).orEmpty())

    fun cancelAlert(context: Context, eventId: String, agentId: String = "", category: String = "", requestId: String = "", serverId: String = "") {
        val manager = context.getSystemService(NotificationManager::class.java)
        val handled = AlertIdentity(eventId, serverId, agentId, category, requestId)
        for (sbn in activeAlerts(manager)) {
            if (identity(sbn.notification.extras, sbn.tag).matchesHandled(handled)) {
                manager.cancel(sbn.tag, sbn.id)
            }
        }
    }

    fun reconcileActiveAlerts(context: Context, activeEvents: List<ActiveWatchAlertRef>) {
        val manager = context.getSystemService(NotificationManager::class.java)
        val notifications = activeAlerts(manager)
        val identities = notifications.map { identity(it.notification.extras, it.tag) }
        for (index in reconciledAlertRemovals(identities, activeEvents)) {
            val sbn = notifications[index]
            manager.cancel(sbn.tag, sbn.id)
        }
    }

    fun resume(context: Context, reason: String) {
        create(context)
        val manager = context.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return
        val n = NotificationCompat.Builder(context, STATUS)
            .setSmallIcon(R.drawable.ic_stat_watch)
            .setContentTitle("点按恢复观星台监听")
            .setContentText(reason)
            .setContentIntent(open(context))
            .setAutoCancel(true)
            .build()
        try {
            manager.notify("resume", 0, n)
        } catch (_: SecurityException) {}
    }
}
