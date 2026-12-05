package com.paseowatch.network

import org.bouncycastle.crypto.engines.Salsa20Engine
import org.bouncycastle.crypto.engines.XSalsa20Engine
import org.bouncycastle.crypto.macs.Poly1305
import org.bouncycastle.crypto.params.KeyParameter
import org.bouncycastle.crypto.params.ParametersWithIV
import org.bouncycastle.util.Pack
import java.security.MessageDigest
import java.security.SecureRandom

/** NaCl crypto_box_beforenm: HSalsa20(X25519 shared secret, zero input). */
internal fun legacyBoxKey(shared: ByteArray): ByteArray {
    val state = IntArray(16)
    val sigma = "expand 32-byte k".toByteArray()
    for (i in 0..3) {
        state[i * 5] = Pack.littleEndianToInt(sigma, i * 4)
        state[i + 1] = Pack.littleEndianToInt(shared, i * 4)
        state[i + 11] = Pack.littleEndianToInt(shared, 16 + i * 4)
    }
    val output = IntArray(16)
    Salsa20Engine.salsaCore(20, state, output)
    val key = ByteArray(32)
    // HSalsa selects eight words before Salsa's feed-forward addition.
    for ((index, word) in intArrayOf(0, 5, 10, 15, 6, 7, 8, 9).withIndex())
        Pack.intToLittleEndian(output[word] - state[word], key, 4 * index)
    shared.fill(0)
    state.fill(0)
    output.fill(0)
    return key
}

private fun stream(key: ByteArray, nonce: ByteArray) = XSalsa20Engine().apply {
    init(true, ParametersWithIV(KeyParameter(key), nonce))
}

private fun authKey(stream: XSalsa20Engine) = ByteArray(32).also { stream.processBytes(it, 0, 32, it, 0) }

private fun tag(key: ByteArray, bytes: ByteArray, offset: Int): ByteArray {
    val mac = Poly1305()
    mac.init(KeyParameter(key))
    key.fill(0)
    mac.update(bytes, offset, bytes.size - offset)
    return ByteArray(16).also { mac.doFinal(it, 0) }
}

internal fun legacyEncrypt(key: ByteArray, data: ByteArray): ByteArray {
    val nonce = ByteArray(24).also { SecureRandom().nextBytes(it) }
    val stream = stream(key, nonce)
    val oneTimeKey = authKey(stream)
    val wire = ByteArray(40 + data.size)
    nonce.copyInto(wire)
    stream.processBytes(data, 0, data.size, wire, 40)
    tag(oneTimeKey, wire, 40).copyInto(wire, 24)
    return wire
}

internal fun legacyDecrypt(key: ByteArray, wire: ByteArray): ByteArray {
    require(wire.size >= 40) { "legacy 密文不完整" }
    val stream = stream(key, wire.copyOf(24))
    require(MessageDigest.isEqual(tag(authKey(stream), wire, 40), wire.copyOfRange(24, 40))) { "legacy 消息认证失败" }
    return ByteArray(wire.size - 40).also { stream.processBytes(wire, 40, it.size, it, 0) }
}
