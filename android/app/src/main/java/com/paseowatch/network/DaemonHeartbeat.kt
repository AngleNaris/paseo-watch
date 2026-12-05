package com.paseowatch.network

import java.io.IOException

/** Only an application pong decoded by PaseoSocket counts; transport pongs never reach here. */
internal class DaemonHeartbeat(private val timeoutMs: Long = 10_000) {
    private var sentAt: Long? = null

    fun sent(now: Long) { check(sentAt == null); sentAt = now }
    fun pong(now: Long): Boolean {
        checkDeadline(now)
        return (sentAt != null).also { if (it) sentAt = null }
    }
    fun checkDeadline(now: Long) {
        if (sentAt?.let { now - it >= timeoutMs } == true) throw IOException("等待 daemon 探活应答超时")
    }
}
