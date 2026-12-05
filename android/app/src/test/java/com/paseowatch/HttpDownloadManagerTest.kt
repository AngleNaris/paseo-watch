package com.paseowatch

import com.paseowatch.ui.HttpDownloadManager
import kotlinx.coroutines.*
import okhttp3.*
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class HttpDownloadManagerTest {
    private suspend fun waitUntil(condition: () -> Boolean) = withTimeout(3000) {
        while (!condition()) delay(10)
    }

    @Test fun concurrencyAndQueueAreBoundedAndCloseRejectsNewWork() = runBlocking {
        val client = OkHttpClient()
        try {
            HttpDownloadManager(client, concurrency = 2, queueLimit = 1).use { manager ->
                val running = AtomicInteger()
                val peak = AtomicInteger()
                val gate = CompletableDeferred<Unit>()
                val tasks = (1..3).map {
                    manager.submit {
                        val active = running.incrementAndGet()
                        peak.updateAndGet { old -> maxOf(old, active) }
                        try { gate.await() } finally { running.decrementAndGet() }
                    }!!
                }
                waitUntil { running.get() == 2 }
                assertEquals(3, manager.pendingCount)
                assertNull(manager.submit { error("Queue overflow ran") })
                gate.complete(Unit)
                tasks.awaitAll()
                waitUntil { manager.pendingCount == 0 }
                assertEquals(2, peak.get())
                manager.close()
                assertNull(manager.submit { Unit })
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun totalDeadlineStopsDripFeedEvenWhenReadTimeoutNeverExpires() = runBlocking {
        val client = OkHttpClient.Builder().readTimeout(5, TimeUnit.SECONDS).build()
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setBody("a".repeat(100)).throttleBody(1, 100, TimeUnit.MILLISECONDS))
                HttpDownloadManager(client, totalTimeoutMs = 350).use { manager ->
                    val started = System.nanoTime()
                    val task = manager.submit { response(Request.Builder().url(server.url("/")).build()) {
                        copy(it.body!!.byteStream(), ByteArrayOutputStream())
                    } }!!
                    assertNotNull(runCatching { withTimeout(3000) { task.await() } }.exceptionOrNull())
                    assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) < 2500)
                    waitUntil { manager.activeCallCount == 0 && manager.pendingCount == 0 }
                }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun explicitCancellationAndLifecycleCloseCancelActiveAndQueuedTasks() = runBlocking {
        val client = OkHttpClient()
        try {
            MockWebServer().use { server ->
                repeat(2) { server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)) }
                val manager = HttpDownloadManager(client, concurrency = 1, queueLimit = 1)
                try {
                    val active = manager.submit { response(Request.Builder().url(server.url("/")).build()) { it.code } }!!
                    waitUntil { manager.activeCallCount == 1 }
                    val queued = manager.submit { error("Cancelled queue ran") }!!
                    manager.cancelAll()
                    withTimeout(3000) { active.join(); queued.join() }
                    assertTrue(active.isCancelled)
                    assertTrue(queued.isCancelled)
                    waitUntil { manager.pendingCount == 0 && manager.activeCallCount == 0 }
                    val next = manager.submit { response(Request.Builder().url(server.url("/")).build()) { it.code } }!!
                    waitUntil { manager.activeCallCount == 1 }
                    manager.close()
                    withTimeout(3000) { next.join() }
                    assertTrue(next.isCancelled)
                    assertEquals(0, manager.activeCallCount)
                    assertNull(manager.submit { Unit })
                } finally { manager.close() }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun knownAndUnknownBodySizesCannotExceedLimit() = runBlocking {
        val client = OkHttpClient()
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setBody("0123456789"))
                server.enqueue(MockResponse().setChunkedBody("0123456789", 2))
                HttpDownloadManager(client, maxBytes = 5).use { manager ->
                    repeat(2) {
                        val task = manager.submit { response(Request.Builder().url(server.url("/")).build()) {
                            copy(it.body!!.byteStream(), ByteArrayOutputStream())
                        } }!!
                        assertTrue(runCatching { task.await() }.exceptionOrNull()?.message.orEmpty().contains("体积"))
                    }
                }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun queueWaitCountsTowardTotalDeadline() = runBlocking {
        val client = OkHttpClient()
        try {
            HttpDownloadManager(client, concurrency = 1, queueLimit = 1, totalTimeoutMs = 1000).use { manager ->
                val first = manager.submit { delay(600) }!!
                val queued = manager.submit { delay(600); "too late" }!!
                assertTrue(runCatching { withTimeout(3000) { queued.await() } }.exceptionOrNull() is TimeoutCancellationException)
                first.await()
                waitUntil { manager.pendingCount == 0 }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun cancellingReturnedTaskInterruptsBlockingCall() = runBlocking {
        val client = OkHttpClient()
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
                HttpDownloadManager(client).use { manager ->
                    val task = manager.submit { response(Request.Builder().url(server.url("/")).build()) { it.code } }!!
                    waitUntil { manager.activeCallCount == 1 }
                    task.cancel()
                    withTimeout(3000) { task.join() }
                    assertEquals(0, manager.activeCallCount)
                    waitUntil { manager.pendingCount == 0 }
                }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }

    @Test fun authRetrySharesRemainingDeadline() = runBlocking {
        val client = OkHttpClient()
        try {
            MockWebServer().use { server ->
                server.enqueue(MockResponse().setResponseCode(401).setHeadersDelay(300, TimeUnit.MILLISECONDS))
                server.enqueue(MockResponse().setBody("ok").setHeadersDelay(300, TimeUnit.MILLISECONDS))
                HttpDownloadManager(client, totalTimeoutMs = 500).use { manager ->
                    val request = Request.Builder().url(server.url("/")).build()
                    val task = manager.submit {
                        assertEquals(401, response(request) { it.code })
                        response(request.newBuilder().header("Authorization", "Bearer test").build()) { it.body!!.string() }
                    }!!
                    assertNotNull(runCatching { withTimeout(2500) { task.await() } }.exceptionOrNull())
                    assertEquals(2, server.requestCount)
                    waitUntil { manager.activeCallCount == 0 }
                }
            }
        } finally { client.dispatcher.executorService.shutdownNow(); client.connectionPool.evictAll() }
    }
}
