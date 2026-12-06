package com.paseowatch.core

import org.json.JSONArray
import org.json.JSONObject

/** Shared by the native WS subscription and the WebView bridge. Health never filters membership. */
internal object HostCountsParser {
    fun hosts(array: JSONArray, reporter: String, reporterLabel: String = reporter): List<HostLiveCounts> = buildList {
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val sid = item.optString("serverId").trim()
            if (sid.isEmpty() || sid == "null") continue
            val authoritative = item.optBoolean("authoritative", sid == reporter)
            val stale = item.optBoolean("stale")
            val status = item.optString("status", "online")
            val enabled = item.optBoolean("enabled", true)
            add(HostLiveCounts(
                serverId = sid,
                hostLabel = item.optString("hostLabel").trim().ifBlank { if (sid == reporter) reporterLabel else sid },
                running = if (stale || !enabled || status != "online") 0 else item.optInt("running").coerceAtLeast(0),
                question = item.optInt("question").coerceAtLeast(0),
                permission = item.optInt("permission").coerceAtLeast(0),
                failed = item.optInt("failed").coerceAtLeast(0),
                completed = item.optInt("completed").coerceAtLeast(0),
                totalActive = item.optInt("totalActive").coerceAtLeast(0),
                authoritative = authoritative,
                reporterServerId = if (authoritative) sid else reporter,
                stale = stale, status = status, enabled = enabled,
                businessHealth = item.optString("businessHealth", if (stale) "degraded" else "healthy"),
                lastSuccessAt = if (item.isNull("lastSuccessAt")) null else item.optString("lastSuccessAt")
            ))
        }
    }

    fun counts(counts: JSONObject, reporter: String, reporterLabel: String): List<HostLiveCounts> {
        val parsed = counts.optJSONArray("hosts")?.let { hosts(it, reporter, reporterLabel) }.orEmpty()
        if (parsed.isNotEmpty()) return parsed
        val fallback = JSONObject(counts.toString()).put("serverId", reporter)
            .put("hostLabel", reporterLabel.ifBlank { reporter }).put("authoritative", true)
        return hosts(JSONArray().put(fallback), reporter, reporterLabel)
    }
}
