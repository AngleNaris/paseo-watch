package com.paseowatch

import com.paseowatch.network.*
import org.bouncycastle.crypto.params.X25519PrivateKeyParameters
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import java.util.Base64

class RelaySecureChannelTest {
    // Independent fixtures from @getpaseo/relay 0.18.1 and tweetnacl.
    // Static, client Noise, daemon Noise and client legacy secrets are 32 repeated bytes 1..4.
    private fun client(minimum: String? = null) = RelaySecureChannel(
        RelayOffer("daemon", daemonKey, "localhost:1234", false, minimum, null),
        X25519PrivateKeyParameters(ByteArray(32) { 2 }, 0), X25519PrivateKeyParameters(ByteArray(32) { 4 }, 0))
    private val readyMessage = "Xf7dO2vUf2+ijuFdlp1bsOpTd01Ii9r53xxuASSz7yJ8BpG+7qkmf0EvlqdYqQePYKk="
    private fun ready() = JSONObject().put("type", "e2ee_ready")
    private fun readyProtected(message: String) = ready().put("protected", JSONObject().put("v",1).put("message",message))

    @Test fun officialNoiseHandshakeAndDirectionSpecificTransportVectors() {
        val client = client("protected")
        val hello = JSONObject(client.hello)
        assertEquals("zo060cy2M+x7cMF4FKXHbs0CloUFDTRHRboFhw5YfVnZBlfdV5O8fjEivvPlqSY60R8=",
            hello.getJSONObject("protected").getString("message"))
        client.acceptReady(readyProtected(readyMessage))
        val sent = client.encode(RelayFrame("hello".toByteArray(), false))
        assertFalse(sent.binary)
        assertTrue(client.encode(RelayFrame(byteArrayOf(7), true)).binary)
        assertEquals("ABtNexfWQCmPYXLMwI7nfu74pgN72XXo0onmEMs=",sent.bytes.decodeToString())
        val wire = RelayFrame(Base64.getDecoder().decode("ABg8Rv4wxbyxo50HRtLmShNXDGgeiufYCBo="), true)
        val reply = client.decode(wire)
        assertTrue(reply.binary)
        assertArrayEquals(byteArrayOf(0, -1), reply.bytes)
        assertThrows(Exception::class.java) { client.decode(wire) }
    }

    @Test fun legacyNaclVectorAndDowngradePolicy() {
        val client = client()
        client.acceptReady(ready())
        val old = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHSa1W6SiivRybFGzNO7/lhga1Z05jzA=="
        assertEquals("legacy", client.decode(RelayFrame(old.toByteArray(), false)).bytes.decodeToString())
        assertEquals("legacy", client.decode(RelayFrame(old.toByteArray(), true)).bytes.decodeToString())
        val text = RelayFrame("旧版".toByteArray(), false)
        assertArrayEquals(text.bytes, client.decode(client.encode(text)).bytes)
        assertThrows(IllegalArgumentException::class.java) { client.verifyServerInfo(JSONObject("""{"features":{"relayProtectedSecurity":true}}""")) }
        assertThrows(Exception::class.java) { client("protected").acceptReady(ready()) }
        assertThrows(Exception::class.java) { client().acceptReady(ready().put("protected",JSONObject.NULL)) }
        assertThrows(Exception::class.java) { client().acceptReady(readyProtected(readyMessage.replace("7qk","8qk"))) }
    }

    @Test fun emptyBoundaryAndMultiChunkFramesRoundTripAndRejectTruncation() {
        for (length in listOf(0, 1, 65513, 65514, 160000)) {
            val frame = RelayFrame(ByteArray(length) { (it % 251).toByte() }, length != 1)
            val key = ByteArray(32) { 75 }
            val encoded = encodeProtectedRecord(NoiseCipher(key),frame)
            if (length == 160000) assertEquals("dced485a0943191ce0c0300ea79bbcadbaffe4bc59a5d7148078d0eeff722729",
                encoded.toByteString().sha256().hex())
            val chunks = maxOf(1,(length + 65512) / 65513)
            assertEquals(length + 24 * chunks, encoded.size)
            val decoded = decodeProtectedRecord(NoiseCipher(key), encoded)
            assertEquals(frame.binary, decoded.binary)
            assertArrayEquals(frame.bytes, decoded.bytes)
            assertThrows(Exception::class.java) { decodeProtectedRecord(NoiseCipher(key),encoded.copyOf(encoded.size - 1)) }
            encoded[encoded.lastIndex] = (encoded.last().toInt() xor 1).toByte()
            assertThrows(Exception::class.java) { decodeProtectedRecord(NoiseCipher(key),encoded) }
        }
    }

    @Test fun authenticatedBadHeadersAreRejected() {
        for (header in listOf(byteArrayOf(3,3,0,0,0,0), byteArrayOf(0,2,0,0,0,0),
            byteArrayOf(0,7,0,0,0,0), byteArrayOf(0,3,127,-1,-1,-1))) {
            val key = ByteArray(32) { 33 }
            val record = byteArrayOf(0,22) + NoiseCipher(key).apply(true,header)
            assertThrows(Exception::class.java) { decodeProtectedRecord(NoiseCipher(key),record) }
        }
    }
}
