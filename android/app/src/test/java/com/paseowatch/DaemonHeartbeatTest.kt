package com.paseowatch

import com.paseowatch.network.*
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.mockwebserver.*
import org.json.JSONObject
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.Base64

class DaemonHeartbeatTest {
    @Test fun idleDaemonStaysHealthyWithPongsAndUnsolicitedPongDoesNotRenewDeadline() {
        val health = DaemonHeartbeat(100)
        assertFalse(health.pong(0))
        repeat(10) { cycle ->
            val now = cycle * 1000L
            health.sent(now)
            health.checkDeadline(now + 99)
            assertTrue(health.pong(now + 99))
            health.checkDeadline(now + 200)
        }
        health.sent(20_000)
        assertThrows(IOException::class.java) { health.checkDeadline(20_100) }
        assertThrows(IOException::class.java) { health.pong(20_101) }
    }

    @Test fun liveWebSocketTransportWithoutDaemonReplyExpires() = runBlocking {
        val client = OkHttpClient.Builder().pingInterval(250, TimeUnit.MILLISECONDS).build()
        try {
            MockWebServer().use { edge ->
                edge.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    var key: ByteArray? = null
                    override fun onMessage(ws: WebSocket, text: String) {
                        val current = key
                        if (current == null) {
                            val pub = Base64.getDecoder().decode(JSONObject(text).getString("key"))
                            key = legacyBoxKey(X25519PrivateKeyParameters(ByteArray(32) { 1 }, 0).shared(pub))
                            ws.send("""{"type":"e2ee_ready"}""")
                            return
                        }
                        val message = JSONObject(legacyDecrypt(current, Base64.getDecoder().decode(text)).decodeToString())
                        val response = when (message.optString("type")) {
                            "hello" -> """{"type":"session","message":{"type":"server_info","serverId":"host"}}"""
                            "session" -> """{"type":"session","message":{"type":"plugin.rpc.subscribe.response","subscriptionId":"active"}}"""
                            else -> null
                        }
                        if (response != null) ws.send(legacyEncrypt(current, response.toByteArray()).b64())
                        // Edge still answers native control pings; daemon application ping is blackholed.
                    }
                }))
                val offer = RelayOffer("host", daemonKey, "localhost:${edge.port}", false, null, null)
                PaseoSocket(client, Request.Builder().url(edge.url("/ws")).build(), offer).use { socket ->
                    socket.handshake(this, "test", "")
                    assertNotNull(serverInfo(withTimeout(2000) { socket.receive() }))
                    socket.send("""{"type":"session","message":{"type":"plugin.rpc.subscribe.request"}}""")
                    assertEquals("active", withTimeout(2000) { socket.receive() }.getJSONObject("message").getString("subscriptionId"))
                    val health = DaemonHeartbeat(1000)
                    health.sent(0)
                    socket.send("""{"type":"ping"}""")
                    assertNull(withTimeoutOrNull(1200) { socket.receive() })
                    assertThrows(IOException::class.java) { health.checkDeadline(1200) }
                    socket.fail("daemon timeout")
                    assertTrue(runCatching { socket.receive() }.exceptionOrNull() is IOException)
                }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun daemonApplicationPongPassesThroughSocket() = runBlocking {
        val client = OkHttpClient()
        try {
            MockWebServer().use { daemon ->
                daemon.enqueue(MockResponse().withWebSocketUpgrade(object : WebSocketListener() {
                    override fun onMessage(ws: WebSocket, text: String) { ws.send("""{"type":"pong"}""") }
                }))
                PaseoSocket(client, Request.Builder().url(daemon.url("/ws")).build(), null).use { socket ->
                    val health = DaemonHeartbeat(1000)
                    health.sent(0)
                    socket.send("""{"type":"ping"}""")
                    assertEquals("pong", withTimeout(2000) { socket.receive() }.getString("type"))
                    assertTrue(health.pong(100))
                    health.checkDeadline(1001)
                }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }
}
