package com.paseowatch

import com.paseowatch.core.*
import com.paseowatch.network.*
import kotlinx.coroutines.runBlocking
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference

class NetworkRouteResolverTest {
    private val resolver = NetworkRouteResolver()

    @Test fun defaultsAndInvalidPairingAreUnconfigured() = runBlocking {
        val config = WatchConfig()
        assertEquals("", config.lanUrl)
        assertEquals("", config.publicUrl)
        assertEquals(RemoteMode.RELAY, config.remoteMode)
        val report = resolver.test(config)
        assertEquals(RouteKind.NONE, report.recommended.kind)
        assertFalse(report.publicReachable)
        assertTrue(report.publicError!!.contains("未配置"))
        val invalid = resolver.test(config.copy(relayPairingLink = "invalid"))
        assertEquals(RouteKind.NONE, invalid.recommended.kind)
        assertFalse(invalid.publicError.isNullOrEmpty())
    }

    @Test fun autoPrefersLanAndManualRoutesProbeOnlySelectedEndpoint() = runBlocking {
        MockWebServer().use { lan ->
            MockWebServer().use { remote ->
                val config = WatchConfig(lanUrl = lan.url("/").toString(), publicUrl = remote.url("/").toString(),
                    remoteMode = RemoteMode.CUSTOM_URL)
                lan.enqueue(MockResponse())
                assertEquals(RouteKind.LAN, resolver.resolve(config).kind)
                assertEquals("/api/health", lan.takeRequest().path)
                assertEquals(0, remote.requestCount)
                remote.enqueue(MockResponse())
                assertEquals(RouteKind.PUBLIC, resolver.resolve(config.copy(routePreference = RoutePreference.FORCE_PUBLIC)).kind)
                assertEquals(1, lan.requestCount)
                lan.enqueue(MockResponse().setResponseCode(503))
                remote.enqueue(MockResponse())
                val report = resolver.test(config)
                assertEquals("HTTP 503", report.lanError)
                assertEquals(RouteKind.PUBLIC, report.recommended.kind)
                assertTrue(report.publicReachable)
                lan.enqueue(MockResponse().setResponseCode(503))
                assertEquals(RouteKind.LAN, resolver.resolve(config.copy(routePreference = RoutePreference.FORCE_LAN)).kind)
                assertEquals(2, remote.requestCount)
            }
        }
    }

    private fun config(server: MockWebServer) = WatchConfig(
        relayPairingLink = "relay://localhost:${server.port}/example?key=${escaped(daemonKey)}&password=pair-password")

    @Test fun validOfflineRelayRemainsAvailableToReconnect() = runBlocking {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setResponseCode(503))
            val report = resolver.test(config(server))
            assertFalse(report.publicReachable)
            assertNull(report.publicLatencyMs)
            assertFalse(report.publicError.isNullOrBlank())
            assertEquals(RouteKind.RELAY, report.recommended.kind)
            assertTrue(report.recommended.activeUrl.startsWith("https://app.paseo.sh/#connect="))
        }
    }

    @Test fun relayProbeRequiresEncryptedServerInfoAndRejectsDowngrade() = runBlocking {
        MockWebServer().use { server ->
            for (supportsProtected in listOf(false, true)) {
                val password = AtomicReference<String>()
                server.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    var key: ByteArray? = null
                    override fun onMessage(webSocket: WebSocket, text: String) {
                        val sessionKey = key
                        if (sessionKey == null) {
                            val pub = Base64.getDecoder().decode(JSONObject(text).getString("key"))
                            key = legacyBoxKey(X25519PrivateKeyParameters(ByteArray(32) { 1 }, 0).shared(pub))
                            webSocket.send("""{"type":"e2ee_ready"}""")
                        } else {
                            val plain = legacyDecrypt(sessionKey, Base64.getDecoder().decode(text))
                            password.set(JSONObject(plain.decodeToString()).getJSONObject("auth").getString("password"))
                            val info = """{"type":"session","message":{"type":"status","payload":{"status":"server_info","serverId":"example","features":{"relayProtectedSecurity":$supportsProtected}}}}"""
                            webSocket.send(legacyEncrypt(sessionKey,info.toByteArray()).b64())
                        }
                    }
                }))
                val expectedPassword = if (supportsProtected) "override" else "pair-password"
                val report = resolver.test(config(server).copy(daemonPassword = if (supportsProtected) expectedPassword else ""))
                val request = server.takeRequest()
                assertNull(request.getHeader("Authorization"))
                assertEquals("/ws?serverId=example&role=client&v=2", request.path)
                assertEquals(expectedPassword, password.get())
                assertEquals(!supportsProtected, report.publicReachable)
                if (supportsProtected) assertTrue(report.publicError!!.contains("降级"))
                else assertNotNull(report.publicLatencyMs)
            }
        }
    }
}
