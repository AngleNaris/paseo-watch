package com.paseowatch

import com.paseowatch.network.*
import org.junit.Assert.*
import org.junit.Test
import java.net.URLEncoder
import java.util.Base64

internal const val daemonKey = "pOCSkrZRwni5dyxWn1+puxPZBrRqtoyd+dwrRAn4ogk="
internal fun escaped(value: String): String = URLEncoder.encode(value, "UTF-8").replace("+", "%20")

class RelayOfferTest {
    private val uri = "relay://[::1]:4444/host%20A?key=${escaped(daemonKey)}&ssl=true&security=protected&password=a%2Bb+c"
    private val offer = """{"v":2,"serverId":"host A","daemonPublicKeyB64":"$daemonKey","relay":{"endpoint":"[::1]:443"},"minimumSecurityMode":"protected"}"""
    private fun link(json: String) = "https://custom.example/#offer=" +
        Base64.getUrlEncoder().withoutPadding().encodeToString(json.toByteArray())

    @Test fun offerFragmentKeepsOriginalPayloadAndInfersTls() {
        val parsed = parseRelayPairingResult(link(offer)).getOrThrow()
        assertEquals("host A", parsed.serverId)
        assertEquals("protected", parsed.minimumSecurityMode)
        assertEquals("wss://[::1]:443/ws?serverId=host%20A&role=client&v=2", buildRelayWebSocketUrl(parsed))
        assertEquals(link(offer).replace("custom.example", "web.example/sub"), buildRelayWebViewUrl(parsed, "https://web.example/sub/", ""))
        val replaced = parseRelayPairingResult(buildRelayWebViewUrl(parsed, "https://web.example", "p + & 密码")).getOrThrow()
        assertEquals("p + & 密码", replaced.password)
        assertEquals(parsed.copy(password = replaced.password), replaced)
    }

    @Test fun relayUriAndWrappedConnectRoundTripQueryComponents() {
        val parsed = parseRelayPairingResult(uri).getOrThrow()
        assertEquals("a+b c", parsed.password)
        assertEquals(parsed, parseRelayPairingInput("https://app.paseo.sh/#connect=" + escaped(uri)))
        val rebuilt = buildRelayWebViewUrl(parsed, "https://web.example/", "")
        assertTrue(rebuilt.startsWith("https://web.example/#connect="))
        assertEquals(parsed, parseRelayPairingInput(rebuilt))
        assertEquals("ws://[::1]:4444/ws?serverId=host%20A&role=client&v=2",
            buildRelayWebSocketUrl(parsed.copy(useTls = false)))
    }

    @Test fun malformedLinksReturnReasonsWithoutEchoingCredentials() {
        for (value in listOf("", "https://example.test/", "https://example.test/#offer=--",
            link(offer.replace("\"v\":2", "\"v\":1")), link(offer.replace(daemonKey,"AAAA")),
            uri.replace(":4444", ""), uri.replace("protected", "unknown"), uri.replace("host%20A", "x%2Fy"),
            uri.replace("[::1]", "secret@[::1]"))) {
            assertNull(parseRelayPairingInput(value))
            val error = parseRelayPairingResult(value).exceptionOrNull()?.message.orEmpty()
            assertTrue(error.isNotBlank())
            assertFalse(error.contains("secret"))
            assertFalse(error.contains(daemonKey))
        }
    }
}
