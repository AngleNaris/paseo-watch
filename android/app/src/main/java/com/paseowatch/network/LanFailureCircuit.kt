package com.paseowatch.network

import com.paseowatch.core.RoutePreference

/** Monotonic time, scoped to the configured LAN address. Manual choices bypass the circuit. */
internal class LanFailureCircuit(private val threshold: Int = 3, val cooldownMs: Long = 60_000) {
    private var address = ""
    private var failures = 0
    private var until = 0L

    fun reset() { address = ""; failures = 0; until = 0 }
    fun healthy(lan: String) { if (address == lan) failures = 0 }
    fun blocked(lan: String, preference: RoutePreference, now: Long): Boolean =
        preference == RoutePreference.AUTO && address == lan && now < until

    fun failed(lan: String, preference: RoutePreference, now: Long): Boolean {
        if (preference != RoutePreference.AUTO) return false
        if (address != lan) { reset(); address = lan }
        if (now < until) return false
        if (++failures < threshold) return false
        failures = 0
        until = now + cooldownMs
        return true
    }
}
