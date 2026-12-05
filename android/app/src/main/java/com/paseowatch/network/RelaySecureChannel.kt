package com.paseowatch.network

import org.bouncycastle.crypto.modes.ChaCha20Poly1305
import org.bouncycastle.crypto.params.AEADParameters
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import org.bouncycastle.crypto.params.X25519PublicKeyParameters
import org.json.JSONObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

internal data class RelayFrame(val bytes: ByteArray, val binary: Boolean)

private val empty = ByteArray(0)
internal fun ByteArray.b64(): String = Base64.getEncoder().encodeToString(this)

private fun hash(input: ByteArray) = MessageDigest.getInstance("SHA-256").digest(input)

private fun hmac(key: ByteArray, input: ByteArray) = Mac.getInstance("HmacSHA256").run {
    init(SecretKeySpec(key, "HmacSHA256"))
    doFinal(input)
}

private fun hkdf2(key: ByteArray, material: ByteArray): Pair<ByteArray, ByteArray> {
    val temp = hmac(key, material)
    val first = hmac(temp, byteArrayOf(1))
    return (first to hmac(temp, first + byteArrayOf(2))).also { temp.fill(0) }
}

internal class NoiseCipher(private val key: ByteArray) {
    private var nonce = 0L

    fun apply(encrypt: Boolean, data: ByteArray, ad: ByteArray = empty): ByteArray {
        check(nonce != -1L) { "Noise nonce exhausted" }
        val iv = ByteBuffer.allocate(12).order(ByteOrder.LITTLE_ENDIAN).putInt(0).putLong(nonce).array()
        val cipher = ChaCha20Poly1305()
        cipher.init(encrypt, AEADParameters(KeyParameter(key), 128, iv, ad))
        val output = ByteArray(cipher.getOutputSize(data.size))
        val count = cipher.processBytes(data, 0, data.size, output, 0)
        cipher.doFinal(output, count)
        nonce++
        return output
    }
}

internal fun X25519PrivateKeyParameters.shared(peer: ByteArray): ByteArray =
    ByteArray(32).also { generateSecret(X25519PublicKeyParameters(peer, 0), it, 0) }

/** One initiator per WebSocket. Retries reuse exactly the same hello and ephemeral keys. */
internal class RelaySecureChannel(
    private val offer: RelayOffer,
    private val ephemeral: X25519PrivateKeyParameters = X25519PrivateKeyParameters(SecureRandom()),
    legacyEphemeral: X25519PrivateKeyParameters = X25519PrivateKeyParameters(SecureRandom())
) {
    private val remote = Base64.getDecoder().decode(offer.daemonPublicKeyB64)
    private val legacyKey = legacyBoxKey(legacyEphemeral.shared(remote))
    private val name = "Noise_NK_25519_ChaChaPoly_SHA256".toByteArray()
    private var chainingKey = if (name.size <= 32) name.copyOf(32) else hash(name)
    private var transcript = hash(hash(chainingKey + "paseo-relay-e2ee/1".toByteArray()) + remote)
    private var sender: NoiseCipher? = null
    private var receiver: NoiseCipher? = null
    private var open = false
    private var binaryCiphertext = false
    val legacy get() = open && sender == null
    val hello: String

    init {
        val publicKey = ephemeral.generatePublicKey().encoded
        transcript = hash(transcript + publicKey)
        val cipher = mixKey(ephemeral.shared(remote))
        val params = cipher.apply(true, byteArrayOf(1, 1), transcript)
        transcript = hash(transcript + params)
        hello = JSONObject().put("type", "e2ee_hello").put("key", legacyEphemeral.generatePublicKey().encoded.b64())
            .put("capabilities", JSONObject().put("binaryCiphertext", true))
            .put("protected", JSONObject().put("v", 1).put("message", (publicKey + params).b64())).toString()
    }

    private fun mixKey(dh: ByteArray): NoiseCipher {
        val (chain, key) = hkdf2(chainingKey, dh)
        dh.fill(0)
        chainingKey = chain
        return NoiseCipher(key)
    }

    fun acceptReady(ready: JSONObject) {
        check(!open)
        require(ready.opt("type") == "e2ee_ready") { "无效的 Relay 握手" }
        val caps = ready.optJSONObject("capabilities")
        require(!ready.has("capabilities") || (caps != null &&
            (!caps.has("binaryCiphertext") || caps.opt("binaryCiphertext") is Boolean))) { "无效的 Relay 能力声明" }
        if (ready.has("protected")) {
            val envelope = ready.optJSONObject("protected")
            require(envelope != null && envelope.opt("v") == 1) { "无效的 protected 握手版本" }
            val message = Base64.getDecoder().decode(envelope.getString("message"))
            require(message.size == 50) { "无效的 Noise 握手长度" }
            val peer = message.copyOfRange(0, 32)
            transcript = hash(transcript + peer)
            val cipher = mixKey(ephemeral.shared(peer))
            val encrypted = message.copyOfRange(32, 50)
            val params = cipher.apply(false, encrypted, transcript)
            require(params[0] == 1.toByte() && params[1].toInt() in 0..1) { "无效的 Noise 参数" }
            binaryCiphertext = params[1] == 1.toByte()
            transcript = hash(transcript + encrypted)
            val (tx, rx) = hkdf2(chainingKey, empty)
            sender = NoiseCipher(tx)
            receiver = NoiseCipher(rx)
            legacyKey.fill(0)
        } else {
            require(offer.minimumSecurityMode != "protected") { "此配对要求 protected 加密" }
            binaryCiphertext = caps?.optBoolean("binaryCiphertext") == true
        }
        chainingKey.fill(0)
        open = true
    }

    fun encode(frame: RelayFrame): RelayFrame {
        check(open)
        val cipher = sender
        val record = if (cipher == null) legacyEncrypt(legacyKey, frame.bytes) else encodeProtectedRecord(cipher, frame)
        return if (frame.binary && binaryCiphertext) RelayFrame(record, true)
            else RelayFrame(record.b64().toByteArray(), false)
    }

    fun decode(wire: RelayFrame): RelayFrame {
        check(open)
        val bytes = when {
            !wire.binary -> Base64.getDecoder().decode(wire.bytes)
            legacy && !binaryCiphertext -> {
                // Early transport adapters sometimes delivered base64 text with a binary opcode.
                try { Base64.getDecoder().decode(wire.bytes) } catch (_: IllegalArgumentException) { wire.bytes }
            }
            else -> wire.bytes
        }
        return receiver?.let { decodeProtectedRecord(it, bytes) }
            ?: RelayFrame(legacyDecrypt(legacyKey, bytes), wire.binary && binaryCiphertext)
    }

    fun verifyServerInfo(payload: JSONObject) {
        require(!legacy || payload.optJSONObject("features")?.opt("relayProtectedSecurity") != true) {
            "daemon 支持 protected 加密，已拒绝降级连接"
        }
        val id = payload.optString("serverId")
        require(id.isEmpty() || id == offer.serverId) { "daemon 标识与配对链接不符" }
    }
}

private const val chunkLimit = 65535 - 16 - 6
private fun wireLength(size: Int): Long = size + maxOf(1, (size.toLong() + chunkLimit - 1) / chunkLimit) * 24

internal fun encodeProtectedRecord(cipher: NoiseCipher, frame: RelayFrame): ByteArray {
    val size = frame.bytes.size
    require(wireLength(size) <= Int.MAX_VALUE)
    val output = ByteBuffer.allocate(wireLength(size).toInt())
    var offset = 0
    do {
        val count = minOf(chunkLimit, size - offset)
        val first = offset == 0
        val last = offset + count == size
        val flags = (if (first) 1 else 0) or (if (last) 2 else 0)
        val chunk = ByteBuffer.allocate(6 + count).put(if (frame.binary) 1 else 0)
            .put(flags.toByte()).putInt(size).put(frame.bytes, offset, count)
        val encrypted = cipher.apply(true, chunk.array())
        output.putShort(encrypted.size.toShort()).put(encrypted)
        offset += count
    } while (offset < size)
    return output.array()
}

internal fun decodeProtectedRecord(cipher: NoiseCipher, wire: ByteArray): RelayFrame {
    val input = ByteBuffer.wrap(wire)
    var result: RelayFrame? = null
    var offset = 0
    do {
        require(input.remaining() >= 2) { "Relay 分块头不完整" }
        val length = input.short.toInt() and 0xffff
        require(length in 22..input.remaining()) { "Relay 分块长度无效" }
        val plain = ByteBuffer.wrap(cipher.apply(false, ByteArray(length).also { input.get(it) }))
        val kind = plain.get().toInt()
        val flags = plain.get().toInt()
        val size = plain.int
        require(kind in 0..1 && size >= 0 && wireLength(size) == wire.size.toLong()) { "Relay 记录头无效" }
        val first = result == null
        val frame = result ?: RelayFrame(ByteArray(size), kind == 1).also { result = it }
        val count = minOf(chunkLimit, size - offset)
        val last = !input.hasRemaining()
        val expectedFlags = (if (first) 1 else 0) or (if (last) 2 else 0)
        require(frame.bytes.size == size && frame.binary == (kind == 1) && flags == expectedFlags &&
            plain.remaining() == count && last == (offset + count == size)) { "Relay 记录分块不一致" }
        plain.get(frame.bytes, offset, count)
        offset += count
    } while (input.hasRemaining())
    return checkNotNull(result)
}
