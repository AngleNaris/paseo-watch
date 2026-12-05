package com.paseowatch.ui

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/** Each WebView owns one manager. Admission includes queued tasks; deadline includes queue + auth retry. */
internal class HttpDownloadManager(
    private val client: OkHttpClient,
    private val concurrency: Int = 2,
    private val queueLimit: Int = 4,
    private val totalTimeoutMs: Long = 300_000,
    private val maxBytes: Long = 512L * 1024 * 1024
) : AutoCloseable {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val permits = Semaphore(concurrency)
    private val lock = Any()
    private val transfers = mutableSetOf<Transfer>()
    private var closed = false
    val pendingCount: Int get() = synchronized(lock) { transfers.size }
    val activeCallCount: Int get() = synchronized(lock) { transfers.sumOf { it.callCount } }

    inner class Transfer internal constructor(private val deadlineNs: Long) {
        private val calls = mutableSetOf<Call>()
        private var cancelled = false
        internal val callCount: Int get() = synchronized(this) { calls.size }
        internal var task: Deferred<*>? = null

        internal fun cancelCalls() = synchronized(this) {
            cancelled = true
            calls.forEach { it.cancel() }
        }

        fun checkDeadline() {
            synchronized(this) { if (cancelled) throw CancellationException("下载已取消") }
            if (System.nanoTime() >= deadlineNs) throw IOException("下载总耗时超限")
        }

        suspend fun <T> response(request: Request, consume: suspend (Response) -> T): T {
            checkDeadline()
            val call = client.newCall(request)
            call.timeout().timeout((deadlineNs - System.nanoTime()).coerceAtLeast(1), TimeUnit.NANOSECONDS)
            synchronized(this) {
                if (cancelled) { call.cancel(); throw CancellationException("下载已取消") }
                calls.add(call)
            }
            try {
                return call.execute().use { response ->
                    if ((response.body?.contentLength() ?: -1) > maxBytes) throw IOException("下载体积超限")
                    consume(response)
                }
            } finally { synchronized(this) { calls.remove(call) } }
        }

        fun copy(input: InputStream, output: OutputStream) {
            val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
            var total = 0L
            while (true) {
                checkDeadline()
                val read = input.read(buffer)
                if (read < 0) break
                total += read
                if (total > maxBytes) throw IOException("下载体积超限")
                output.write(buffer, 0, read)
            }
            checkDeadline()
        }
    }

    fun <T> submit(block: suspend Transfer.() -> T): Deferred<T>? = synchronized(lock) {
        if (closed || transfers.size >= concurrency + queueLimit) return null
        val transfer = Transfer(System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(totalTimeoutMs))
        transfers.add(transfer)
        val task = scope.async(start = CoroutineStart.LAZY) {
            // Default dispatcher guard can cancel a blocking OkHttp read on the IO dispatcher.
            withTimeout(totalTimeoutMs) {
                coroutineScope {
                    val guard = launch(Dispatchers.Default, start = CoroutineStart.UNDISPATCHED) {
                        try { awaitCancellation() } finally { transfer.cancelCalls() }
                    }
                    try {
                        permits.withPermit { transfer.checkDeadline(); transfer.block() }
                    } finally { guard.cancel() }
                }
            }
        }
        transfer.task = task
        task.invokeOnCompletion { synchronized(lock) { transfers.remove(transfer) } }
        task.start()
        task
    }

    fun cancelAll() {
        val snapshot = synchronized(lock) { transfers.toList() }
        snapshot.forEach { it.cancelCalls(); it.task?.cancel() }
    }

    override fun close() {
        synchronized(lock) { closed = true }
        cancelAll()
        scope.cancel()
    }
}
