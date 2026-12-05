package com.paseowatch

import com.paseowatch.core.WatchNotificationEvent
import com.paseowatch.core.ActiveWatchAlertRef
import com.paseowatch.service.*
import org.junit.Assert.*
import org.junit.Test

class NotificationReliabilityTest {
    private val a = AlertIdentity("event-A", "host", "agent", "permission", "request-A")
    private val b = a.copy(eventId = "event-B", requestId = "request-B")
    private fun event(id: String, request: String, category: String = "permission") =
        WatchNotificationEvent(id, category, "agent", "title", "", 0, requestId = request, serverId = "host")

    @Test fun handlingOnePermissionKeepsOtherPermissionInSameConversation() {
        assertTrue(a.matchesHandled(a))
        assertFalse(b.matchesHandled(a))
        assertTrue(a.copy(eventId = "request-A").matchesHandled(a))
        assertFalse(b.matchesHandled(a.copy(eventId = "", requestId = "")))
        assertFalse(a.copy(serverId = "other").matchesHandled(a))
        assertFalse(a.copy(agentId = "other", eventId = "fallback").matchesHandled(a))
        assertFalse(a.copy(requestId = "", eventId = "unknown").matchesHandled(a))
        assertTrue(a.copy(requestId = "").matchesHandled(a.copy(requestId = "")))
    }

    @Test fun crossSourceDuplicatesAreSuppressedButDistinctRequestsAndCategoriesSurvive() {
        val dedup = NotificationDeduplicator()
        assertFalse(dedup.duplicate("host", event("request-A", "request-A"), "fallback", 0))
        assertTrue(dedup.duplicate("host", event("event-A", "request-A"), "plugin", 1))
        assertFalse(dedup.duplicate("host", event("event-B", "request-B"), "plugin", 2))
        assertTrue(dedup.duplicate("host", event("request-B", "request-B"), "fallback", 3))
        assertFalse(dedup.duplicate("other-host", event("event-A", "request-A"), "plugin", 4))
        assertFalse(dedup.duplicate("host", event("completed", "", "completed"), "fallback", 5))
        assertFalse(dedup.duplicate("host", event("question", "", "question"), "plugin", 6))
        assertFalse(dedup.duplicate("host", event("next", "request-A"), "fallback", 10_002))
    }

    @Test fun missingRequestIdsUseEventIdentityRatherThanSwallowingOtherApprovals() {
        val dedup = NotificationDeduplicator()
        assertFalse(dedup.duplicate("host", event("one", ""), "plugin", 0))
        assertFalse(dedup.duplicate("host", event("two", ""), "fallback", 1))
    }

    @Test fun reconciliationKeepsSecondApprovalAndScopesSameIdsToTheirServers() {
        fun AlertIdentity.ref() = ActiveWatchAlertRef(eventId, agentId, category, requestId, serverId)
        assertEquals(setOf(0), reconciledAlertRemovals(listOf(a, b), listOf(b.ref())))
        val other = a.copy(serverId = "other")
        assertTrue(reconciledAlertRemovals(listOf(a, other), listOf(a.ref(), other.ref())).isEmpty())
        assertEquals(setOf(1), reconciledAlertRemovals(listOf(a, other), listOf(a.ref())))
        val fallback = other.copy(eventId = other.requestId)
        // A plugin alert on host A must not claim host B's fallback as already represented.
        assertTrue(reconciledAlertRemovals(listOf(a, fallback), listOf(a.ref(), other.ref())).isEmpty())
        assertEquals(setOf(1), reconciledAlertRemovals(listOf(a, a.copy(eventId = a.requestId)), listOf(a.ref())))
        assertTrue(reconciledAlertRemovals(listOf(b.copy(eventId = b.requestId)), listOf(b.ref())).isEmpty())
    }

    @Test fun handledOldTurnDoesNotCancelNewQuestionInSameConversation() {
        val old = a.copy(category = "completed", requestId = "")
        assertFalse(old.copy(eventId = "new", category = "question").matchesHandled(old))
        assertFalse(old.copy(eventId = "new").matchesHandled(old))
    }
}
