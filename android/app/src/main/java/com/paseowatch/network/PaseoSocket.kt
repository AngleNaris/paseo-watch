package com.paseowatch.network

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import okhttp3.*
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException

internal class AuthFailure(message: String) : IOException(message)

/** A socket and its cipher states have one coroutine owner. OkHttp only queues wire frames. */
internal class PaseoSocket(client: OkHttpClient, request: Request, offer: RelayOffer?) : AutoCloseable {
    private val channel = offer?.let { RelaySecureChannel(it) }
    private val incoming = Channel<RelayFrame>(256)
    private val socket = client.newWebSocket(request, object : WebSocketListener() {
        private fun queue(frame: RelayFrame) {
            if (incoming.trySend(frame).isFailure) incoming.close(IOException("事件积压，重新连接后续传"))
        }
        override fun onMessage(webSocket: WebSocket, text: String) = queue(RelayFrame(text.toByteArray(), false))
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) = queue(RelayFrame(bytes.toByteArray(), true))
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            incoming.close(if (response?.code in listOf(401, 403)) AuthFailure("认证失败，请检查密码")
                else IOException(t.localizedMessage ?: "WebSocket 连接失败", t))
        }
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(code, null)
            incoming.close(IOException("服务器已断开连接 ($code)"))
        }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            incoming.close(IOException("连接已关闭"))
        }
    })

    suspend fun handshake(scope: CoroutineScope, clientId: String, password: String) {
        if (channel != null) {
            check(socket.send(channel.hello)) { "Relay 已断开" }
            val retry = scope.launch {
                while (true) { delay(1000); if (!socket.send(channel.hello)) break }
            }
            try {
                while (true) {
                    val frame = incoming.receive()
                    if (frame.binary) continue
                    val ready = runCatching { JSONObject(frame.bytes.decodeToString()) }.getOrNull() ?: continue
                    if (ready.optString("type") != "e2ee_ready") continue
                    channel.acceptReady(ready)
                    break
                }
            } finally { retry.cancel() }
        }
        val hello = JSONObject().put("type", "hello").put("clientId", clientId).put("clientType", "mobile")
            .put("protocolVersion", 1).put("capabilities", JSONObject())
        if (password.isNotBlank()) hello.put("auth", JSONObject().put("kind", "password").put("password", password))
        send(hello.toString())
    }

    fun send(text: String) = send(RelayFrame(text.toByteArray(), false))

    fun send(plain: RelayFrame) {
        val wire = channel?.encode(plain) ?: plain
        val accepted = if (wire.binary) socket.send(wire.bytes.toByteString()) else socket.send(wire.bytes.decodeToString())
        if (!accepted) throw IOException("WebSocket 发送失败")
    }

    suspend fun receive(): JSONObject {
        while (true) {
            val wire = incoming.receive()
            // The daemon can reply twice if an identical hello was retried in flight.
            if (channel != null && !wire.binary && wire.bytes.firstOrNull() == '{'.code.toByte() &&
                JSONObject(wire.bytes.decodeToString()).optString("type") == "e2ee_ready") continue
            val plain = channel?.decode(wire) ?: wire
            if (plain.binary) continue
            val frame = try { JSONObject(plain.bytes.decodeToString()) } catch (_: JSONException) { continue }
            if (frame.optString("type") == "hello.rejected") throw AuthFailure(when (frame.optString("reason")) {
                "incorrect_password" -> "密码错误"
                "password_required" -> "此主机需要密码"
                "incompatible_protocol" -> "协议版本不兼容"
                else -> "daemon 拒绝连接"
            })
            serverInfo(frame)?.let { channel?.verifyServerInfo(it) }
            return frame
        }
    }

    fun fail(reason: String) { incoming.close(IOException(reason)); socket.cancel() }
    override fun close() { socket.cancel(); incoming.cancel() }
}

internal fun serverInfo(frame: JSONObject): JSONObject? {
    if (frame.optString("type") != "session") return null
    val msg = frame.optJSONObject("message") ?: return null
    val payload = msg.optJSONObject("payload") ?: msg
    return payload.takeIf { msg.optString("type") == "server_info" ||
        (msg.optString("type") == "status" && it.optString("status") == "server_info") }
}
