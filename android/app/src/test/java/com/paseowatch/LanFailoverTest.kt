package com.paseowatch

import com.paseowatch.core.*
import com.paseowatch.network.*
import kotlinx.coroutines.runBlocking
import okhttp3.*
import okhttp3.mockwebserver.*
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

class LanFailoverTest {
    @Test fun autoCircuitRequiresConsecutiveFailuresAndIsRateLimited() {
        val circuit = LanFailureCircuit()
        assertFalse(circuit.failed("lan", RoutePreference.AUTO, 0))
        assertFalse(circuit.failed("lan", RoutePreference.AUTO, 1))
        circuit.healthy("lan")
        assertFalse(circuit.failed("lan", RoutePreference.AUTO, 2))
        assertFalse(circuit.failed("lan", RoutePreference.AUTO, 3))
        assertTrue(circuit.failed("lan", RoutePreference.AUTO, 4))
        assertTrue(circuit.blocked("lan", RoutePreference.AUTO, 5))
        repeat(10) { assertFalse(circuit.failed("lan", RoutePreference.AUTO, 10L + it)) }
        assertFalse(circuit.blocked("different-lan", RoutePreference.AUTO, 5))
        assertFalse(circuit.blocked("lan", RoutePreference.AUTO, 60_004))
        circuit.reset()
        assertFalse(circuit.blocked("lan", RoutePreference.AUTO, 5))
    }

    @Test fun forcedRoutesNeverTripOrHonorAutoCircuit() {
        val circuit = LanFailureCircuit()
        repeat(10) { assertFalse(circuit.failed("lan", RoutePreference.FORCE_LAN, it.toLong())) }
        repeat(3) { circuit.failed("lan", RoutePreference.AUTO, 20L + it) }
        assertFalse(circuit.blocked("lan", RoutePreference.FORCE_LAN, 25))
        assertFalse(circuit.blocked("lan", RoutePreference.FORCE_PUBLIC, 25))
    }

    @Test fun healthyHttpButBrokenLanSocketFallsBackToEncryptedRelayWithoutNetworkChange() = runBlocking {
        MockWebServer().use { lan -> MockWebServer().use { relay ->
            val config = WatchConfig(lanUrl = lan.url("/").toString(),
                relayPairingLink = "relay://localhost:${relay.port}/host?key=${escaped(daemonKey)}")
            val resolver = NetworkRouteResolver()
            val circuit = LanFailureCircuit()
            lan.enqueue(MockResponse())
            assertEquals(RouteKind.LAN, resolver.resolve(config).kind)
            assertEquals("/api/health", lan.takeRequest().path)
            val client = OkHttpClient()
            try {
                repeat(3) { attempt ->
                    lan.enqueue(MockResponse().setResponseCode(503))
                    PaseoSocket(client, Request.Builder().url(lan.url("/ws")).build(), null).use { socket ->
                        assertTrue(runCatching { socket.receive() }.isFailure)
                    }
                    assertEquals("/ws", lan.takeRequest().path)
                    assertEquals(attempt == 2, circuit.failed(config.lanUrl, config.routePreference, attempt.toLong()))
                }
                relay.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    var key: ByteArray? = null
                    override fun onMessage(ws: WebSocket, text: String) {
                        val current = key
                        if (current == null) {
                            val pub = Base64.getDecoder().decode(JSONObject(text).getString("key"))
                            key = legacyBoxKey(X25519PrivateKeyParameters(ByteArray(32) { 1 }, 0).shared(pub))
                            ws.send("""{"type":"e2ee_ready"}""")
                        } else {
                            val info = """{"type":"session","message":{"type":"server_info","serverId":"host"}}"""
                            ws.send(legacyEncrypt(current, info.toByteArray()).b64())
                        }
                    }
                }))
                assertEquals(RouteKind.RELAY, resolver.resolve(config,
                    circuit.blocked(config.lanUrl, config.routePreference, 3)).kind)
                assertEquals(4, lan.requestCount) // no misleading health re-probe during cooldown
                lan.enqueue(MockResponse())
                assertEquals(RouteKind.LAN, resolver.resolve(config.copy(routePreference = RoutePreference.FORCE_LAN), skipLan = true).kind)
                assertEquals(1, relay.requestCount)
            } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
        } }
    }
}
