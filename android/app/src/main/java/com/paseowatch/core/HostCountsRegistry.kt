package com.paseowatch.core

/** Sources can go away during reconnect/navigation without unregistering their hosts. */
internal class HostCountsRegistry {
    private data class CountSourceSnapshot(val hosts: List<HostLiveCounts>, val updatedAtMs: Long, val available: Boolean = true)
    private val countSources = linkedMapOf<String, CountSourceSnapshot>()
    private var primaryWsServerId = ""
    private var legacyCounts: WatchLiveCounts? = null

    fun updateLegacy(counts: WatchLiveCounts) { legacyCounts = counts }

    fun update(sourceKey: String, hosts: List<HostLiveCounts>, now: Long) {
        if (sourceKey.isBlank()) return
        if (sourceKey.startsWith("ws:")) primaryWsServerId = sourceKey.removePrefix("ws:")
        // A new directory supersedes disconnected snapshots from the same reporter (LAN/Relay/WebView).
        val reporter = sourceKey.substringAfter(":")
        countSources.entries.removeAll { !it.value.available && it.key.substringAfter(":") == reporter }
        countSources[sourceKey] = CountSourceSnapshot(hosts.filter { it.serverId.isNotBlank() }, now)
    }

    fun invalidate(sourceKey: String) {
        countSources[sourceKey]?.let { countSources[sourceKey] = it.copy(available = false) }
    }

    fun invalidatePrefix(prefix: String) {
        countSources.keys.filter { it.startsWith(prefix) }.forEach(::invalidate)
    }

    fun clear() { countSources.clear(); primaryWsServerId = ""; legacyCounts = null }

    fun counts(): WatchLiveCounts {
        if (countSources.isEmpty()) {
            return legacyCounts ?: WatchLiveCounts()
        }
        data class Winner(val host: HostLiveCounts, val updatedAtMs: Long, val available: Boolean, var bestLabel: String)
        val merged = linkedMapOf<String, Winner>()
        for (snapshot in countSources.values) {
            for (raw in snapshot.hosts) {
                val item = if (snapshot.available) raw else raw.copy(running = 0, stale = true,
                    status = if (raw.status == "offline") "offline" else "unknown", businessHealth = "degraded")
                val sid = item.serverId
                if (sid.isBlank()) continue
                val candidateLabel = item.hostLabel.trim()
                val existing = merged[sid]
                if (existing == null) {
                    merged[sid] = Winner(item, snapshot.updatedAtMs, snapshot.available, candidateLabel.ifBlank { sid })
                } else {
                    val replace = when {
                        snapshot.available != existing.available -> snapshot.available
                        item.stale != existing.host.stale -> !item.stale
                        item.authoritative != existing.host.authoritative -> item.authoritative
                        else -> snapshot.updatedAtMs >= existing.updatedAtMs
                    }
                    val preferredLabel = pickBetterLabel(existing.bestLabel, candidateLabel, sid, replace)
                    if (replace) {
                        merged[sid] = Winner(item, snapshot.updatedAtMs, snapshot.available, preferredLabel)
                    } else {
                        existing.bestLabel = preferredLabel
                    }
                }
            }
        }
        if (merged.isEmpty()) {
            return legacyCounts ?: WatchLiveCounts()
        }
        val sortedHosts = merged.values
            .map { winner ->
                val h = winner.host
                val reporter = if (h.authoritative) {
                    h.serverId
                } else {
                    h.reporterServerId.ifBlank { primaryWsServerId.ifBlank { h.serverId } }
                }
                h.copy(
                    hostLabel = winner.bestLabel.ifBlank { h.serverId },
                    reporterServerId = reporter
                )
            }
            .sortedWith(
                compareByDescending<HostLiveCounts> { it.serverId == primaryWsServerId }
                    .thenBy { it.hostLabel.lowercase() }
                    .thenBy { it.serverId }
            )
        var running = 0
        var question = 0
        var permission = 0
        var failed = 0
        for (h in sortedHosts) {
            running += h.running.coerceAtLeast(0)
            question += h.question.coerceAtLeast(0)
            permission += h.permission.coerceAtLeast(0)
            failed += h.failed.coerceAtLeast(0)
        }
        return WatchLiveCounts(
            running = running,
            question = question,
            permission = permission,
            failed = failed,
            hasData = true,
            hosts = sortedHosts
        )
    }

    private fun pickBetterLabel(current: String, incoming: String, serverId: String, preferIncoming: Boolean): String {
        val currentHuman = current.isNotBlank() && current != serverId
        val incomingHuman = incoming.isNotBlank() && incoming != serverId
        return when {
            incomingHuman && !currentHuman -> incoming
            currentHuman && !incomingHuman -> current
            preferIncoming && incoming.isNotBlank() -> incoming
            current.isNotBlank() -> current
            incoming.isNotBlank() -> incoming
            else -> serverId
        }
    }

}
