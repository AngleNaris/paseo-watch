package com.paseowatch.service

import com.paseowatch.core.WatchNotificationEvent
import com.paseowatch.core.ActiveWatchAlertRef

internal data class AlertIdentity(val eventId: String, val serverId: String, val agentId: String,
                                  val category: String, val requestId: String) {
    fun matchesHandled(handled: AlertIdentity): Boolean {
        if (serverId.isNotBlank() && handled.serverId.isNotBlank() && serverId != handled.serverId) return false
        if (eventId.isNotBlank() && eventId == handled.eventId) return true
        if (category == "permission" || handled.category == "permission") {
            return category == handled.category && serverId == handled.serverId &&
                agentId.isNotBlank() && agentId == handled.agentId &&
                requestId.isNotBlank() && requestId == handled.requestId
        }
        return serverId == handled.serverId && agentId.isNotBlank() && agentId == handled.agentId &&
            category == handled.category && requestId.isNotBlank() && requestId == handled.requestId
    }

}

/** Return indices so Android can cancel the corresponding notification tags, including legacy tags. */
internal fun reconciledAlertRemovals(notifications: List<AlertIdentity>, activeEvents: List<ActiveWatchAlertRef>): Set<Int> {
    val active = activeEvents.map { AlertIdentity(it.id, it.serverId, it.agentId, it.category, it.requestId) }
    fun exact(previous: AlertIdentity) = active.firstOrNull {
        it.eventId == previous.eventId && (it.serverId == previous.serverId || it.serverId.isBlank() || previous.serverId.isBlank())
    }
    fun AlertIdentity.key() = serverId to eventId
    val represented = notifications.mapNotNull { exact(it)?.key() }.toMutableSet()
    return notifications.indices.filterTo(mutableSetOf()) { index ->
        val previous = notifications[index]
        if (exact(previous) != null) return@filterTo false
        val fallback = previous.requestId.isNotBlank() && previous.eventId == previous.requestId ||
            previous.agentId.isNotBlank() && previous.eventId.startsWith("${previous.agentId}/")
        val matching = if (fallback) active.firstOrNull {
            if (previous.category == "permission") previous.matchesHandled(it)
            else it.serverId == previous.serverId && it.agentId == previous.agentId && it.category == previous.category
        } else null
        matching == null || !represented.add(matching.key())
    }
}

/** Cross-source suppression is scoped to a request. Question and completed remain distinct. */
internal class NotificationDeduplicator(private val windowMs: Long = 10_000) {
    private data class Key(val server: String, val agent: String, val category: String, val request: String)
    private data class Seen(val origin: String, val at: Long, val id: String)
    private val recent = mutableMapOf<Key, Seen>()

    fun duplicate(server: String, event: WatchNotificationEvent, origin: String, now: Long): Boolean {
        recent.entries.removeAll { now - it.value.at >= windowMs }
        val request = if (event.category == "permission") event.requestId.ifBlank { event.id } else ""
        val key = Key(server, event.agentId, event.category, request)
        val previous = recent[key]
        val duplicate = previous != null && (previous.id == event.id || previous.origin != origin)
        if (!duplicate || origin == "plugin") recent[key] = Seen(origin, now, event.id)
        return duplicate
    }
}
