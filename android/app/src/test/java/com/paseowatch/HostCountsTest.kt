package com.paseowatch

import com.paseowatch.core.*
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class HostCountsTest {
    private val remoteId = "srv_remote_host"
    private fun wire(status: String = "online", health: String = "healthy", stale: Boolean = false): JSONObject =
        JSONObject().put("serverId", remoteId).put("hostLabel", "远端主机").put("authoritative", false)
            .put("status", status).put("businessHealth", health).put("stale", stale)
            .put("lastSuccessAt", "2026-12-06T00:00:00Z").put("running", 3).put("question", 2)

    @Test fun wsAndWebBridgeKeepAllRegisteredHealthStates() {
        val cases = listOf(
            Triple(wire(), HostMonitorHealth.ONLINE, 3),
            Triple(wire(health = "degraded", stale = true), HostMonitorHealth.DEGRADED, 0),
            Triple(wire(status = "offline", health = "unreachable", stale = true), HostMonitorHealth.OFFLINE, 0),
            Triple(wire(status = "connecting", stale = true), HostMonitorHealth.DEGRADED, 0),
            Triple(wire(status = "backoff"), HostMonitorHealth.DEGRADED, 0),
            Triple(wire(status = "stale"), HostMonitorHealth.DEGRADED, 0),
            Triple(wire(health = "unreachable"), HostMonitorHealth.UNREACHABLE, 3),
            Triple(wire().put("enabled", false), HostMonitorHealth.DISABLED, 0)
        )
        for ((item, health, running) in cases) {
            val array = JSONArray().put(item)
            val ws = HostCountsParser.counts(JSONObject().put("hosts", array), "self", "本机")
            val web = HostCountsParser.hosts(JSONArray(array.toString()), "self")
            assertEquals(ws, web)
            assertEquals(remoteId, ws.single().serverId)
            assertEquals("self", ws.single().reporterServerId)
            assertEquals(health, ws.single().health)
            assertEquals(running, ws.single().running)
            assertEquals("2026-12-06T00:00:00Z", ws.single().lastSuccessAt)
        }
    }

    @Test fun coldFailedHostWithNoLastSuccessStillParses() {
        val item = wire(health = "degraded", stale = true).put("lastSuccessAt", JSONObject.NULL)
        val host = HostCountsParser.hosts(JSONArray().put(item), "self").single()
        assertNull(host.lastSuccessAt)
        assertEquals(HostMonitorHealth.DEGRADED, host.health)
        assertEquals("远端主机", host.hostLabel)
    }

    @Test fun legacyCountsAndUnknownHealthAreCompatible() {
        val hosts = HostCountsParser.counts(JSONObject().put("running", 1).put("failed", -1), "self", "本机")
        assertEquals("本机", hosts.single().hostLabel)
        assertEquals(1, hosts.single().running)
        assertEquals(0, hosts.single().failed)
        assertEquals(HostMonitorHealth.ONLINE, hosts.single().health)
        val unknown = HostCountsParser.hosts(JSONArray().put(wire(health = "future-state")), "self")
        assertEquals(HostMonitorHealth.DEGRADED, unknown.single().health)
    }

    @Test fun disconnectBackoffAndWebReloadRetainHostsWithoutClaimingTheyAreRunning() {
        val registry = HostCountsRegistry()
        val hosts = listOf(HostLiveCounts("self", "本机", running = 1),
            HostLiveCounts(remoteId, "远端主机", running = 3, authoritative = false, reporterServerId = "self"))
        registry.update("ws:self", hosts, 1)
        registry.update("web:self", hosts, 2)
        registry.invalidatePrefix("ws:")
        assertEquals("WebView is still live", 4, registry.counts().running)
        registry.invalidate("web:self")
        registry.invalidatePrefix("ws:") // session finally + connection(DISCONNECTED) are idempotent
        val stale = registry.counts()
        assertTrue(stale.hasData)
        assertEquals(2, stale.hosts.size)
        assertEquals(0, stale.running)
        assertTrue(stale.hosts.all { it.stale && it.health == HostMonitorHealth.UNKNOWN })
        registry.update("ws:self", hosts, 3)
        assertEquals(4, registry.counts().running)
        assertTrue(registry.counts().hosts.none { it.stale })
    }

    @Test fun liveDirectoryBeatsDisconnectedAuthoritativeSnapshot() {
        val registry = HostCountsRegistry()
        registry.update("web:$remoteId", listOf(HostLiveCounts(remoteId, "远端主机", running = 8)), 1)
        registry.invalidatePrefix("web:")
        val offline = HostCountsParser.hosts(JSONArray().put(wire("offline", "unreachable", true)), "self")
        registry.update("ws:self", offline, 2)
        assertEquals(HostMonitorHealth.OFFLINE, registry.counts().hosts.single().health)
        assertEquals(0, registry.counts().running)
    }

    @Test fun unregisteringInNewDirectoryDoesNotResurrectDisconnectedSource() {
        val registry = HostCountsRegistry()
        registry.update("web:self", listOf(HostLiveCounts("self"), HostLiveCounts(remoteId)), 1)
        registry.invalidatePrefix("web:")
        registry.update("ws:self", listOf(HostLiveCounts("self")), 2)
        assertEquals(listOf("self"), registry.counts().hosts.map { it.serverId })
        registry.clear() // a different configured account/endpoint must not inherit cached hosts
        assertFalse(registry.counts().hasData)
    }

    @Test fun freshAuthoritativeAndHumanLabelWinWithoutDuplicatingHosts() {
        val registry = HostCountsRegistry()
        registry.update("ws:self", listOf(HostLiveCounts(remoteId, "远端主机", running = 2, authoritative = false)), 1)
        registry.update("web:$remoteId", listOf(HostLiveCounts(remoteId, remoteId, running = 5)), 2)
        assertEquals(1, registry.counts().hosts.size)
        assertEquals(5, registry.counts().running)
        assertEquals("远端主机", registry.counts().hosts.single().hostLabel)
        registry.invalidate("web:$remoteId")
        assertEquals(2, registry.counts().running)
    }
}
