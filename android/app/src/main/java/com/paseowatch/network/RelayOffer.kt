package com.paseowatch.network

import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.util.Base64

data class RelayOffer(
    val serverId: String,
    val daemonPublicKeyB64: String,
    val relayEndpoint: String,
    val useTls: Boolean,
    val minimumSecurityMode: String?,
    val password: String?
) {
    // A copied or manually constructed offer is serialized from its new fields.
    internal var originalOfferFragment: String? = null
        private set

    internal fun withOfferFragment(encoded: String) = apply { originalOfferFragment = encoded }
}

private fun component(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20")
private fun decode(value: String) = URLDecoder.decode(value, "UTF-8")

fun parseRelayPairingInput(raw: String): RelayOffer? = parseRelayPairingResult(raw).getOrNull()

fun parseRelayPairingResult(raw: String): Result<RelayOffer> = runCatching {
    require(raw.isNotBlank()) { "未配置 Relay 配对链接" }
    val uri = safeUri(raw.trim())
    val offer = if (uri.scheme == "relay") parseRelayUri(uri) else {
        require(uri.scheme in listOf("http", "https") && uri.host != null) { "需要 Relay 配对链接" }
        val fragment = uri.rawFragment.orEmpty()
        when {
            fragment.startsWith("offer=") -> parseOfferFragment(fragment.removePrefix("offer="))
            fragment.startsWith("connect=") -> parseRelayUri(safeUri(decode(fragment.removePrefix("connect="))))
            else -> throw IllegalArgumentException("配对链接缺少 offer 或 connect")
        }
    }
    require(offer.serverId.isNotBlank() && '/' !in offer.serverId) { "无效的 Relay serverId" }
    val relay = safeUri("relay://" + offer.relayEndpoint)
    require(relay.host != null && relay.port in 1..65535 && relay.rawUserInfo == null &&
        relay.rawPath.isEmpty() && relay.rawQuery == null && relay.rawFragment == null) { "Relay 端点需要主机和端口" }
    val key = runCatching { Base64.getDecoder().decode(offer.daemonPublicKeyB64) }.getOrNull()
    require(key != null && key.size == 32 && Base64.getEncoder().encodeToString(key) == offer.daemonPublicKeyB64) {
        "daemon 公钥必须是 Base64 编码的 32 字节 X25519 公钥"
    }
    require(offer.minimumSecurityMode == null || offer.minimumSecurityMode == "protected") { "不支持的 Relay 安全模式" }
    offer
}

private fun safeUri(value: String) = try { URI(value) } catch (_: Exception) {
    throw IllegalArgumentException("配对链接地址格式无效")
}

private fun parseOfferFragment(encoded: String): RelayOffer {
    val obj = try {
        JSONObject(String(Base64.getUrlDecoder().decode(encoded), Charsets.UTF_8))
    } catch (_: Exception) { throw IllegalArgumentException("offer 不是有效的 Base64URL JSON") }
    require(obj.opt("v") == 2) { "不支持的 offer 版本" }
    val relay = obj.optJSONObject("relay") ?: throw IllegalArgumentException("offer 缺少 relay")
    val endpoint = relay.opt("endpoint") as? String ?: throw IllegalArgumentException("offer 缺少 relay.endpoint")
    require(!relay.has("useTls") || relay.opt("useTls") is Boolean) { "useTls 应为布尔值" }
    require(!obj.has("minimumSecurityMode") || obj.opt("minimumSecurityMode") == "protected") { "不支持的 Relay 安全模式" }
    return RelayOffer(obj.opt("serverId") as? String ?: "", obj.opt("daemonPublicKeyB64") as? String ?: "",
        endpoint, relay.optBoolean("useTls", safeUri("relay://" + endpoint).port == 443),
        obj.opt("minimumSecurityMode") as? String, null).withOfferFragment(encoded)
}

private fun parseRelayUri(uri: URI): RelayOffer {
    require(uri.scheme == "relay" && uri.rawUserInfo == null && uri.host != null && uri.rawFragment == null) {
        "无效的 relay:// 配对地址"
    }
    val params = mutableMapOf<String, String>()
    for (field in uri.rawQuery.orEmpty().split('&')) {
        val name = decode(field.substringBefore('='))
        require(name !in params) { "配对链接包含重复参数" }
        params[name] = decode(field.substringAfter('=', ""))
    }
    require(params["ssl"] in listOf(null, "true", "false")) { "ssl 应为 true 或 false" }
    return RelayOffer(uri.path.removePrefix("/"), params["key"].orEmpty(), uri.rawAuthority,
        params["ssl"] == "true" || uri.port == 443, params["security"], params["password"])
}

fun buildRelayWebSocketUrl(offer: RelayOffer): String {
    val tls = offer.useTls || safeUri("relay://" + offer.relayEndpoint).port == 443
    val scheme = if (tls) "wss" else "ws"
    return "$scheme://${offer.relayEndpoint}/ws?serverId=${component(offer.serverId)}&role=client&v=2"
}

fun buildRelayWebViewUrl(offer: RelayOffer, webAppBaseUrl: String, overridePassword: String): String {
    val base = endpoint(webAppBaseUrl.trim().substringBefore('#'))?.toString()?.trimEnd('/')
        ?: throw IllegalArgumentException("Web App 地址需要有效的 HTTP 或 HTTPS URL")
    if (overridePassword.isBlank()) offer.originalOfferFragment?.let { return "$base/#offer=$it" }
    val password = overridePassword.ifBlank { offer.password.orEmpty() }
    val uri = buildString {
        append("relay://").append(offer.relayEndpoint).append('/').append(component(offer.serverId))
        append("?key=").append(component(offer.daemonPublicKeyB64))
        if (offer.useTls || safeUri("relay://" + offer.relayEndpoint).port == 443) append("&ssl=true")
        if (offer.minimumSecurityMode == "protected") append("&security=protected")
        if (password.isNotEmpty()) append("&password=").append(component(password))
    }
    return "$base/#connect=${component(uri)}"
}
