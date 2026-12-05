package com.paseowatch.ui

import android.app.Activity
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.util.Base64
import android.view.View
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.FileProvider
import androidx.webkit.URLUtilCompat
import com.google.android.material.snackbar.Snackbar
import com.paseowatch.R
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.nio.file.FileAlreadyExistsException
import java.nio.file.Files
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.cancel
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.ensureActive
import kotlin.coroutines.coroutineContext
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaTypeOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

class DownloadFileProvider : FileProvider()

internal class WebDownloads(
    private val view: View,
    private val requestPermission: ((Boolean) -> Unit) -> Unit
) {
    private val context = view.context.applicationContext
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val client = OkHttpClient.Builder()
        .readTimeout(45, TimeUnit.SECONDS)
        .addNetworkInterceptor { chain ->
            val request = chain.request()
            val origin = request.tag(HttpUrl::class.java)
            val cookies = if (origin != null && request.url.sameOrigin(origin)) {
                CookieManager.getInstance().getCookie(request.url.toString())
            } else null
            val outgoing = if (cookies.isNullOrBlank()) request else request.newBuilder().header("Cookie", cookies).build()
            chain.proceed(outgoing)
        }.build()
    private val httpDownloads = HttpDownloadManager(client)
    private var closed = false
    private var generation = 0L
    private var blobId: String? = null
    private var transfer: BlobTransfer? = null

    private data class SavedFile(val uri: Uri, val name: String, val mimeType: String)
    private data class BlobTransfer(val chunks: Channel<ByteArray>, val saved: Deferred<SavedFile>)

    fun downloadHttp(
        url: String,
        userAgent: String?,
        disposition: String?,
        mimeType: String?,
        bearer: String?
    ) {
        if (closed) return
        val requestedGeneration = generation
        val target = url.toHttpUrlOrNull()
        if (target == null) {
            showFailure()
            return
        }
        requestPermission { granted ->
            if (closed || generation != requestedGeneration) return@requestPermission
            if (!granted) {
                showPermissionDenied()
                return@requestPermission
            }
            val result = httpDownloads.submit {
                suspend fun saveResponse(it: okhttp3.Response): SavedFile {
                    val body = it.body
                    if (!it.isSuccessful || it.code == 206 || body == null) throw IOException("Download HTTP status " + it.code)
                    val type = body.contentType()?.toString() ?: mimeType
                    val name = URLUtilCompat.guessFileName(it.request.url.toString(), it.header("Content-Disposition") ?: disposition, type)
                    return save(name, type) { output -> body.byteStream().use { input -> copy(input, output) } }
                }
                val request = Request.Builder().url(target).tag(HttpUrl::class.java, target)
                if (!userAgent.isNullOrBlank()) request.header("User-Agent", userAgent)
                val saved = response(request.build()) { initial ->
                    if ((initial.code == 401 || initial.code == 403) && !bearer.isNullOrBlank() &&
                        bearer.all { it.code in 0x21..0x7e } && initial.request.url.sameOrigin(target)) null
                    else saveResponse(initial)
                }
                saved ?: response(request.header("Authorization", "Bearer $bearer").build()) { saveResponse(it) }
            } ?: run { showFailure(); return@requestPermission }
            scope.launch(Dispatchers.Main) { reportResult(result) }
        }
    }

    fun onBlobMessage(raw: String, reply: (Boolean) -> Unit) {
        if (closed) { reply(false); return }
        if (raw.length > MAX_CHUNK * 4 / 3 + 1024) {
            reply(false)
            return
        }
        val message = runCatching { JSONObject(raw) }.getOrNull()
        val id = message?.optString("id").orEmpty()
        if (message == null || !BLOB_ID.matches(id)) {
            reply(false)
            return
        }
        when (message.optString("op")) {
            "begin" -> beginBlob(id, message, reply)
            "chunk" -> {
                val current = transfer
                if (blobId != id || current == null) {
                    reply(false)
                    return
                }
                scope.launch(Dispatchers.Main) {
                    val sent = runCatching {
                        val bytes = Base64.decode(message.getString("bytes"), Base64.NO_WRAP)
                        require(bytes.isNotEmpty() && bytes.size <= MAX_CHUNK)
                        current.chunks.send(bytes)
                    }.isSuccess
                    if (!sent && transfer === current) {
                        cancelBlob()
                        showFailure()
                    }
                    reply(sent)
                }
            }
            "finish" -> {
                val current = transfer
                if (blobId != id || current == null) {
                    reply(false)
                    return
                }
                transfer = null
                blobId = null
                current.chunks.close()
                scope.launch(Dispatchers.Main) { reply(reportResult(current.saved)) }
            }
            "abort" -> {
                if (blobId == id) cancelBlob()
                showFailure()
            }
            else -> reply(false)
        }
    }

    fun cancelBlob() {
        blobId = null
        transfer?.saved?.cancel()
        transfer?.chunks?.cancel()
        transfer = null
    }

    fun cancelAll() {
        generation++
        cancelBlob()
        httpDownloads.cancelAll()
        scope.coroutineContext.cancelChildren()
    }

    fun close() {
        if (closed) return
        closed = true
        cancelAll()
        httpDownloads.close()
        scope.cancel()
        client.connectionPool.evictAll()
        client.dispatcher.executorService.shutdown()
    }

    fun showFailure() = toast(R.string.download_failed)

    private fun beginBlob(id: String, message: JSONObject, reply: (Boolean) -> Unit) {
        val size = message.optLong("size", -1)
        if (blobId != null || size < 0 || size > MAX_DOWNLOAD_BYTES) {
            reply(false)
            return
        }
        blobId = id
        requestPermission { granted ->
            if (blobId != id) {
                reply(false)
                return@requestPermission
            }
            if (!granted) {
                blobId = null
                showPermissionDenied()
                reply(false)
                return@requestPermission
            }
            val chunks = Channel<ByteArray>(Channel.RENDEZVOUS)
            val saved = scope.async {
                withTimeout(300_000) {
                    save(message.optString("name"), message.optString("mimeType")) { output ->
                        var remaining = size
                        while (true) {
                            val received = withTimeout(120_000) { chunks.receiveCatching() }
                            received.exceptionOrNull()?.let { throw it }
                            val bytes = received.getOrNull() ?: break
                            if (bytes.size > remaining) throw IOException("Unexpected download size")
                            output.write(bytes)
                            remaining -= bytes.size
                        }
                        if (remaining != 0L) throw IOException("Incomplete download")
                    }
                }
            }
            val current = BlobTransfer(chunks, saved)
            transfer = current
            saved.invokeOnCompletion { error ->
                chunks.cancel()
                if (error != null) scope.launch(Dispatchers.Main) {
                    if (transfer === current) {
                        cancelBlob()
                        showFailure()
                    }
                }
            }
            reply(true)
        }
    }

    private suspend fun save(suggestedName: String, suggestedType: String?, write: suspend (OutputStream) -> Unit): SavedFile {
        val name = safeName(suggestedName, suggestedType)
        val ext = name.substringAfterLast('.', "").lowercase()
        val mimeType = if (ext == "apk") {
            APK_MIME_TYPE
        } else {
            normalizedMimeType(suggestedType)
                ?: MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
                ?: "application/octet-stream"
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, name)
                put(MediaStore.MediaColumns.MIME_TYPE, mimeType)
                put(MediaStore.MediaColumns.RELATIVE_PATH, DOWNLOAD_DIRECTORY)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("Couldn't create download")
            try {
                val stream = resolver.openOutputStream(uri) ?: throw IOException("Couldn't open download")
                stream.buffered().use { write(it) }
                coroutineContext.ensureActive()
                val published = resolver.update(uri, ContentValues().apply {
                    put(MediaStore.MediaColumns.IS_PENDING, 0)
                }, null, null)
                if (published != 1) throw IOException("Couldn't publish download")
            } catch (error: Exception) {
                runCatching { resolver.delete(uri, null, null) }
                throw error
            }
            val actualName = runCatching {
                resolver.query(uri, arrayOf(MediaStore.MediaColumns.DISPLAY_NAME), null, null, null)
                    ?.use { if (it.moveToFirst()) it.getString(0) else null }
            }.getOrNull()
            return SavedFile(uri, actualName ?: name, mimeType)
        }

        @Suppress("DEPRECATION")
        val directory = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), DOWNLOAD_FOLDER)
        if (!directory.mkdirs() && !directory.isDirectory) throw IOException("Couldn't create Downloads directory")
        val pending = File.createTempFile(".paseo-", ".part", directory)
        try {
            pending.outputStream().buffered().use { write(it) }
            coroutineContext.ensureActive()
            val file = publishLegacyFile(pending, name)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".downloads", file)
            return SavedFile(uri, file.name, mimeType)
        } finally {
            pending.delete()
        }
    }

    private fun publishLegacyFile(pending: File, name: String): File {
        val extension = name.substringAfterLast('.', "")
        val baseName = name.substringBeforeLast('.', name)
        synchronized(legacyPublishLock) {
            var suffix = 0
            while (true) {
                val uniqueName = if (suffix == 0) name else {
                    "$baseName ($suffix)" + if (extension.isNotEmpty()) ".$extension" else ""
                }
                val file = File(pending.parentFile, uniqueName)
                try {
                    Files.move(pending.toPath(), file.toPath())
                    return file
                } catch (_: FileAlreadyExistsException) {
                    suffix++
                }
            }
        }
    }

    private suspend fun stageFileProviderUri(file: SavedFile): Uri {
        // FileProvider URIs already belong to our authority.
        if (file.uri.authority == context.packageName + ".downloads") {
            return file.uri
        }
        val dir = File(context.cacheDir, "open")
        if (!dir.exists()) dir.mkdirs()
        // Clean up staged files older than 2 hours to avoid wasting disk space.
        val cutoff = System.currentTimeMillis() - 2L * 60L * 60L * 1000L
        dir.listFiles()?.forEach { existing ->
            if (existing.isFile && existing.lastModified() < cutoff) {
                runCatching { existing.delete() }
            }
        }
        val target = File.createTempFile("open-", "-" + file.name, dir)
        try {
            context.contentResolver.openInputStream(file.uri)?.use { input ->
                target.outputStream().buffered().use { output ->
                    val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
                    while (true) {
                        coroutineContext.ensureActive()
                        val count = input.read(buffer)
                        if (count < 0) break
                        output.write(buffer, 0, count)
                    }
                }
            } ?: throw IOException("Couldn't read saved download")
            coroutineContext.ensureActive()
            return FileProvider.getUriForFile(context, context.packageName + ".downloads", target)
        } catch (error: Exception) {
            target.delete()
            throw error
        }
    }

    private fun buildViewIntent(uri: Uri, name: String, mimeType: String, asActivity: Boolean): Intent {
        return Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, mimeType)
            clipData = ClipData.newRawUri(name, uri)
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (!asActivity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
    }

    private fun openSavedFile(file: SavedFile, stagedUri: Uri?) {
        val launcherContext: Context = (view.context as? Activity) ?: context
        val isActivity = launcherContext is Activity
        val isApk = file.mimeType == APK_MIME_TYPE || file.name.endsWith(".apk", ignoreCase = true)

        if (isApk && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            toast(R.string.download_install_permission)
            val permIntent = Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:${context.packageName}")
            ).apply {
                if (!isActivity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            runCatching { launcherContext.startActivity(permIntent) }
                .onFailure { toast(R.string.download_open_failed) }
            return
        }

        val preferredUri = if (isApk || stagedUri != null) (stagedUri ?: file.uri) else file.uri
        val effectiveMime = if (isApk) APK_MIME_TYPE else file.mimeType
        val directIntent = buildViewIntent(preferredUri, file.name, effectiveMime, isActivity)

        val opened = runCatching {
            if (isApk) {
                launcherContext.startActivity(directIntent)
            } else {
                val chooser = Intent.createChooser(
                    directIntent,
                    context.getString(R.string.download_open_chooser)
                ).apply {
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    if (!isActivity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                launcherContext.startActivity(chooser)
            }
        }.isSuccess

        if (opened) return

        // Fallback to wildcard */* chooser so any file manager / viewer app can handle uncommon types.
        val wildcard = buildViewIntent(preferredUri, file.name, "*/*", isActivity)
        val fallbackChooser = Intent.createChooser(
            wildcard,
            context.getString(R.string.download_open_chooser)
        ).apply {
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (!isActivity) addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { launcherContext.startActivity(fallbackChooser) }
            .onFailure { err ->
                if (err is ActivityNotFoundException) toast(R.string.download_open_failed)
                else toast(R.string.download_open_failed)
            }
    }

    private suspend fun reportResult(result: Deferred<SavedFile>): Boolean {
        val file = try { result.await() } catch (e: CancellationException) {
            coroutineContext.ensureActive()
            showFailure()
            return false
        } catch (_: Exception) {
            showFailure()
            return false
        }
        val isApk = file.mimeType == APK_MIME_TYPE || file.name.endsWith(".apk", ignoreCase = true)
        // Stage a FileProvider URI for APKs (and Android 10+ downloads) so OEM installers like MIUI/HyperOS can read it cleanly.
        val stagedUri = runCatching {
            if (isApk || Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                scope.async { stageFileProviderUri(file) }.await()
            } else {
                file.uri
            }
        }.getOrElse { if (it is CancellationException) throw it else null }
        coroutineContext.ensureActive()
        if (closed) return false

        val message = context.getString(R.string.download_saved, file.name)
        val notifUri = stagedUri ?: file.uri
        val notifMime = if (isApk) APK_MIME_TYPE else file.mimeType
        val notifOpenIntent = buildViewIntent(notifUri, file.name, notifMime, asActivity = false)

        if (view.isAttachedToWindow) {
            Snackbar.make(view, message, Snackbar.LENGTH_LONG)
                .setAction(R.string.download_open) {
                    openSavedFile(file, stagedUri)
                }
                .show()
        } else {
            Toast.makeText(context, message, Toast.LENGTH_LONG).show()
        }
        runCatching {
            val notifications = NotificationManagerCompat.from(context)
            if (notifications.areNotificationsEnabled()) {
                val manager = context.getSystemService(NotificationManager::class.java)
                manager.createNotificationChannel(NotificationChannel(
                    DOWNLOAD_CHANNEL, context.getString(R.string.download_channel), NotificationManager.IMPORTANCE_DEFAULT
                ))
                val open = PendingIntent.getActivity(
                    context,
                    file.uri.toString().hashCode(),
                    notifOpenIntent,
                    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
                )
                notifications.notify(file.uri.toString(), 0, NotificationCompat.Builder(context, DOWNLOAD_CHANNEL)
                    .setSmallIcon(R.drawable.ic_stat_watch)
                    .setContentTitle(context.getString(R.string.download_channel))
                    .setContentText(message)
                    .setContentIntent(open)
                    .setAutoCancel(true)
                    .build())
            }
        }
        return true
    }

    private fun showPermissionDenied() = toast(R.string.download_permission_denied)

    private fun toast(message: Int) {
        Toast.makeText(context, message, Toast.LENGTH_LONG).show()
    }

    companion object {
        private const val APK_MIME_TYPE = "application/vnd.android.package-archive"
        private const val DOWNLOAD_FOLDER = "观星台"
        private val DOWNLOAD_DIRECTORY = Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOAD_FOLDER
        private const val DOWNLOAD_CHANNEL = "web_downloads"
        private const val MAX_CHUNK = 256 * 1024
        private const val MAX_DOWNLOAD_BYTES = 512L * 1024 * 1024
        private val BLOB_ID = Regex("[0-9]{1,16}-[0-9]{1,12}")
        private val UNSAFE_FILENAME = Regex("""[/\\:*?"<>|\p{Cc}\p{Cf}]""")
        private val legacyPublishLock = Any()

        private fun HttpUrl.sameOrigin(other: HttpUrl): Boolean =
            scheme == other.scheme && host == other.host && port == other.port

        private fun normalizedMimeType(value: String?): String? {
            val parsed = value?.toMediaTypeOrNull() ?: return null
            return (parsed.type + "/" + parsed.subtype).takeUnless { it == "application/octet-stream" || '*' in it }
        }

        private fun safeName(suggestedName: String, mimeType: String?): String {
            val name = suggestedName.replace(UNSAFE_FILENAME, "_").trim(' ', '.')
            val preferred = name.ifEmpty { URLUtilCompat.guessFileName("", null, normalizedMimeType(mimeType)) }
            if (preferred.toByteArray().size <= 220) return preferred
            val extension = preferred.substringAfterLast('.', "").take(12)
            val baseName = preferred.substringBeforeLast('.', preferred).take(60)
            return baseName + if (extension.isNotEmpty()) ".$extension" else ""
        }
    }
}
