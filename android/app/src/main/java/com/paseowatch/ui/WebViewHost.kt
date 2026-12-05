package com.paseowatch.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.CookieManager
import android.webkit.MimeTypeMap
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.webkit.ScriptHandler
import androidx.webkit.URLUtilCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.paseowatch.R
import com.paseowatch.core.ActiveWatchAlertRef
import com.paseowatch.core.HostLiveCounts
import org.json.JSONArray
import org.json.JSONObject

class WebViewHost(
    private val context: Context,
    private val webView: WebView,
    private val callbacks: Callbacks
) {
    interface Callbacks {
        fun onMainFrameStarted()
        fun onProgressChanged(progress: Int)
        fun onMainFrameError(message: String)
        fun onMainFrameLoaded(url: String)
        fun onWebUrlChanged(url: String)
        fun onWatchRouteInfo(serverId: String, workspaceId: String, unreadCount: Int)
        fun onWatchCounts(running: Int, question: Int, permission: Int, failed: Int)
        fun onWatchHostCounts(reporterKey: String, hosts: List<HostLiveCounts>)
        fun onWatchHostRemoved(reporterKey: String)
        fun onActiveWatchEvents(events: List<ActiveWatchAlertRef>)
        fun onWebCountsReset()
        fun onWebAuthFailure(reason: String)
        fun onOpenFileChooser(
            intent: Intent,
            filePathCallback: ValueCallback<Array<Uri>>
        )
        fun onRequestDownloadPermission(result: (Boolean) -> Unit)
        fun onOpenExternalUrl(uri: Uri)
        fun onRenderProcessCrashed()
    }

    private val syncPrefs = context.getSharedPreferences("watch_web_sync", Context.MODE_PRIVATE)
    private val downloads = WebDownloads(webView, callbacks::onRequestDownloadPermission)
    private val downloadScript by lazy {
        context.assets.open("web-downloads.js").bufferedReader().use { it.readText() }
    }
    private var allowedOrigins: Set<String> = emptySet()
    private var directOrigins: Set<String> = emptySet()
    private var controlOrigins: Set<String> = emptySet()
    private var downloadOrigins: Set<String> = emptySet()
    private var downloadPassword: String = ""
    private var lastLoadedBaseUrl: String? = null
    private var lastAuthSignature: String = ""
    private var pageServerId: String = ""
    private var forceDarkChrome: Boolean = false
    private var documentStartScript: ScriptHandler? = null
    private var relayDocumentStartScript: ScriptHandler? = null

    private fun handleControlMessage(raw: String) {
        if (raw.isEmpty() || raw.length > 131072) return
        val obj = try {
            JSONObject(raw)
        } catch (_: Throwable) {
            return
        }
        when (obj.optString("type")) {
            "authRejected" -> {
                val reason = obj.optString("reason", "password_required")
                webView.post { callbacks.onWebAuthFailure(reason) }
            }
            "urlChanged" -> {
                val url = obj.optString("url")
                webView.post { callbacks.onWebUrlChanged(url) }
            }
            "watchRouteInfo" -> {
                val serverId = obj.optString("serverId")
                pageServerId = serverId
                val workspaceId = obj.optString("workspaceId")
                val unreadCount = obj.optInt("unreadCount", 0).coerceAtLeast(0)
                webView.post { callbacks.onWatchRouteInfo(serverId, workspaceId, unreadCount) }
            }
            "watchCounts" -> {
                val running = obj.optInt("running", 0).coerceAtLeast(0)
                val question = obj.optInt("question", 0).coerceAtLeast(0)
                val permission = obj.optInt("permission", 0).coerceAtLeast(0)
                val failed = obj.optInt("failed", 0).coerceAtLeast(0)
                webView.post { callbacks.onWatchCounts(running, question, permission, failed) }
            }
            "watchHostCounts" -> {
                val cleanReporter = obj.optString("reporterKey").trim()
                val hostsJson = obj.optString("hostsJson")
                if (cleanReporter.isEmpty() || hostsJson.length > 65536) return
                val parsed = parseHostCountsJson(cleanReporter, hostsJson)
                webView.post { callbacks.onWatchHostCounts(cleanReporter, parsed) }
            }
            "watchHostRemoved" -> {
                val cleanReporter = obj.optString("reporterKey").trim()
                if (cleanReporter.isEmpty()) return
                webView.post { callbacks.onWatchHostRemoved(cleanReporter) }
            }
            "activeWatchEvents" -> {
                val eventsJson = obj.optString("eventsJson")
                if (eventsJson.length > 65536) return
                val parsed = parseActiveWatchEventsJson(eventsJson, pageServerId)
                if (parsed != null) {
                    webView.post { callbacks.onActiveWatchEvents(parsed) }
                }
            }
            "writeSyncedAppSettings" -> {
                val rawJson = obj.optString("rawJson")
                if (rawJson.length in 2..65536 && rawJson.trimStart().startsWith("{")) {
                    syncPrefs.edit().putString("paseo_app_settings", rawJson).apply()
                    reinstallDocumentStartScript()
                }
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun attach() {
        webView.setBackgroundColor(context.getColor(R.color.bg_surface_0))
        webView.isVerticalScrollBarEnabled = true
        webView.isHorizontalScrollBarEnabled = false
        webView.overScrollMode = WebView.OVER_SCROLL_NEVER

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        settings.useWideViewPort = true
        settings.loadWithOverviewMode = true
        settings.allowFileAccess = true
        settings.allowContentAccess = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.setSupportZoom(false)
        settings.builtInZoomControls = false
        settings.displayZoomControls = false

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        ThemeBridge.configureWebSettings(webView, forceDarkChrome)

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: return false
                if (scheme != "http" && scheme != "https") {
                    callbacks.onOpenExternalUrl(uri)
                    return true
                }
                val origin = extractOrigin(uri)
                if (origin != null && allowedOrigins.contains(origin)) {
                    return false
                }
                val currentOrigin = webView.url?.let { extractOrigin(Uri.parse(it)) }
                if (origin != null && currentOrigin != null && origin == currentOrigin) {
                    return false
                }
                callbacks.onOpenExternalUrl(uri)
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                downloads.cancelAll()
                pageServerId = ""
                callbacks.onWebCountsReset()
                callbacks.onMainFrameStarted()
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (view != null) {
                    ThemeBridge.applyIfNeeded(view, forceDarkChrome)
                    if (pageOrigin() in downloadOrigins) view.evaluateJavascript(downloadScript, null)
                }
                callbacks.onProgressChanged(100)
                callbacks.onMainFrameLoaded(url ?: webView.url.orEmpty())
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val desc = error?.description?.toString()?.takeIf { it.isNotBlank() }
                        ?: "页面加载失败"
                    callbacks.onMainFrameError("页面加载失败：$desc")
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                val status = errorResponse?.statusCode ?: return
                if (request?.isForMainFrame == true && status >= 500) {
                    callbacks.onMainFrameError("服务响应异常 (HTTP $status)")
                }
            }

            override fun onRenderProcessGone(
                view: WebView?,
                detail: RenderProcessGoneDetail?
            ): Boolean {
                downloads.close()
                callbacks.onRenderProcessCrashed()
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                callbacks.onProgressChanged(newProgress)
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                if (filePathCallback == null) return false
                val intent = try {
                    createFileChooserIntent(fileChooserParams)
                } catch (_: RuntimeException) {
                    filePathCallback.onReceiveValue(null)
                    return true
                }
                callbacks.onOpenFileChooser(intent, filePathCallback)
                return true
            }
        }

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            val uri = Uri.parse(url)
            when (uri.scheme?.lowercase()) {
                "blob", "data" -> {
                    if (pageOrigin() in downloadOrigins) {
                        val name = contentDisposition?.let(URLUtilCompat::getFilenameFromContentDisposition)
                        val arguments = listOf(url, name.orEmpty(), mimeType.orEmpty())
                            .joinToString(",") { JSONObject.quote(it) }
                        webView.evaluateJavascript("$downloadScript\nwindow.__paseoWatchDownload($arguments);", null)
                    } else {
                        downloads.showFailure()
                    }
                }
                "http", "https" -> {
                    val origin = extractOrigin(uri)
                    val bearer = downloadPassword.takeIf { origin == pageOrigin() && origin in directOrigins }
                    downloads.downloadHttp(url, userAgent, contentDisposition, mimeType, bearer)
                }
                else -> downloads.showFailure()
            }
        }
    }

    private fun pageOrigin(): String? = webView.url?.let { extractOrigin(Uri.parse(it)) }

    private fun updateControlBridge(origins: Set<String>) {
        if (controlOrigins == origins || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        if (controlOrigins.isNotEmpty()) WebViewCompat.removeWebMessageListener(webView, "PaseoWatchControl")
        controlOrigins = origins
        if (origins.isEmpty()) return

        WebViewCompat.addWebMessageListener(webView, "PaseoWatchControl", origins) { _, message, source, mainFrame, _ ->
            val origin = extractOrigin(source)
            if (mainFrame && origin != null && origin == pageOrigin() && origin in controlOrigins &&
                message.type == WebMessageCompat.TYPE_STRING
            ) {
                handleControlMessage(message.data.orEmpty())
            }
        }
    }

    private fun reinstallDocumentStartScript() {
        documentStartScript?.remove()
        documentStartScript = null
        relayDocumentStartScript?.remove()
        relayDocumentStartScript = null
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
        val syncedSettings = syncPrefs.getString("paseo_app_settings", "") ?: ""
        if (directOrigins.isNotEmpty()) {
            val script = buildDocumentStartScript(downloadPassword, syncedSettings)
            documentStartScript = WebViewCompat.addDocumentStartJavaScript(webView, script, directOrigins)
        }
        val relayOnlyOrigins = allowedOrigins - directOrigins
        if (relayOnlyOrigins.isNotEmpty()) {
            val relayScript = buildDocumentStartScript("", syncedSettings)
            relayDocumentStartScript = WebViewCompat.addDocumentStartJavaScript(webView, relayScript, relayOnlyOrigins)
        }
    }

    private fun updateDownloadBridge(origins: Set<String>) {
        if (downloadOrigins == origins || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return
        downloads.cancelBlob()
        if (downloadOrigins.isNotEmpty()) WebViewCompat.removeWebMessageListener(webView, "PaseoWatchDownloads")
        downloadOrigins = origins
        if (origins.isEmpty()) return

        WebViewCompat.addWebMessageListener(webView, "PaseoWatchDownloads", origins) { _, message, source, mainFrame, reply ->
            val origin = extractOrigin(source)
            if (mainFrame && origin == pageOrigin() && origin in downloadOrigins &&
                message.type == WebMessageCompat.TYPE_STRING
            ) {
                downloads.onBlobMessage(message.data.orEmpty()) { accepted ->
                    runCatching { reply.postMessage(if (accepted) "ok" else "error") }
                }
            }
        }
    }

    private fun createFileChooserIntent(params: WebChromeClient.FileChooserParams?): Intent {
        val intent = try {
            params?.createIntent()
        } catch (_: RuntimeException) {
            null
        } ?: Intent(Intent.ACTION_GET_CONTENT)
        if (intent.action != Intent.ACTION_GET_CONTENT && intent.action != Intent.ACTION_OPEN_DOCUMENT) {
            return intent
        }

        val mimeTypes = params?.acceptTypes.orEmpty()
            .flatMap { it.split(',', ';') }
            .mapNotNull { acceptType ->
                val value = acceptType.trim().lowercase()
                val mimeType = if (value.startsWith('.')) {
                    MimeTypeMap.getSingleton().getMimeTypeFromExtension(value.drop(1))
                } else {
                    value
                }
                mimeType?.takeIf(ACCEPT_MIME_TYPE::matches)
            }
            .distinct()

        return intent.apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeTypes.singleOrNull() ?: "*/*"
            removeExtra(Intent.EXTRA_MIME_TYPES)
            if (mimeTypes.size > 1 && "*/*" !in mimeTypes) {
                putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes.toTypedArray())
            }
            putExtra(
                Intent.EXTRA_ALLOW_MULTIPLE,
                params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE
            )
        }
    }

    /**
     * Updates allowed Paseo origins and installs a document-start script on ONLY those origins so:
     * 1. Paseo Web UI automatically authenticates its WebSocket hello frame with the configured host password.
     * 2. Paseo appearance/theme settings (@paseo:app-settings) stay synced when switching between LAN and Public URLs.
     * Returns true if password changed while a page was already loaded (caller should reload).
     */
    fun updateAuthAndOrigins(
        password: String,
        directUrls: List<String>,
        relayUrls: List<String> = emptyList()
    ): Boolean {
        val nextDirectOrigins = mutableSetOf<String>()
        for (raw in directUrls) {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) continue
            extractOrigin(Uri.parse(trimmed))?.let { nextDirectOrigins.add(it) }
        }
        val nextAllowedOrigins = nextDirectOrigins.toMutableSet()
        for (raw in relayUrls) {
            val trimmed = raw.trim()
            if (trimmed.isEmpty()) continue
            extractOrigin(Uri.parse(trimmed))?.let { nextAllowedOrigins.add(it) }
        }
        directOrigins = nextDirectOrigins
        allowedOrigins = nextAllowedOrigins
        downloadPassword = password
        updateControlBridge(nextAllowedOrigins)
        updateDownloadBridge(nextAllowedOrigins)

        val signature = "${nextDirectOrigins.sorted().joinToString("|")}::${nextAllowedOrigins.sorted().joinToString("|")}::$password"
        val passwordChanged = lastAuthSignature.isNotEmpty() && lastAuthSignature != signature
        if (signature == lastAuthSignature) return false
        lastAuthSignature = signature

        reinstallDocumentStartScript()
        return passwordChanged
    }

    fun setForceDarkChrome(enabled: Boolean) {
        if (forceDarkChrome == enabled) return
        forceDarkChrome = enabled
        ThemeBridge.applyIfNeeded(webView, enabled)
    }

    fun loadRouteIfChanged(targetBaseUrl: String, forceReload: Boolean = false, restoredFromUrl: String? = null) {
        val normalized = normalizeBaseUrl(targetBaseUrl)
        if (normalized.isEmpty()) return

        if (!forceReload && normalized == lastLoadedBaseUrl) {
            return
        }

        val previousUrl = if (lastLoadedBaseUrl != null) webView.url else {
            restoredFromUrl?.takeIf { extractOrigin(Uri.parse(it)) in allowedOrigins }
        }
        val destination = if (!forceReload && previousUrl != null) {
            preservePathOnSwitch(previousUrl, normalized)
        } else {
            normalized
        }

        lastLoadedBaseUrl = normalized
        webView.loadUrl(destination)
    }

    fun navigateToPath(baseUrl: String, relativePath: String) {
        val origin = runCatching { extractOrigin(Uri.parse(baseUrl.trim())) }.getOrNull()
        val normalized = origin ?: normalizeBaseUrl(baseUrl.substringBefore('#').substringBefore('?'))
        if (normalized.isEmpty()) return
        val cleanPath = if (relativePath.startsWith("/")) relativePath else "/$relativePath"
        val target = "$normalized$cleanPath"
        lastLoadedBaseUrl = normalizeBaseUrl(baseUrl)
        if (webView.url == target) return
        webView.loadUrl(target)
    }

    fun currentUrl(): String = webView.url.orEmpty()

    fun reload() {
        val current = webView.url
        if (current.isNullOrBlank() && !lastLoadedBaseUrl.isNullOrBlank()) {
            webView.loadUrl(lastLoadedBaseUrl!!)
        } else {
            webView.reload()
        }
    }

    fun canGoBack(): Boolean = webView.canGoBack()

    fun goBack() {
        if (webView.canGoBack()) {
            webView.goBack()
        }
    }

    fun destroy() {
        downloads.close()
        updateControlBridge(emptySet())
        updateDownloadBridge(emptySet())
        documentStartScript?.remove()
        documentStartScript = null
        webView.stopLoading()
        webView.webChromeClient = null
        webView.destroy()
    }

    private fun buildDocumentStartScript(password: String, syncedAppSettings: String): String {
        val quotedPassword = JSONObject.quote(password)
        val quotedSyncedSettings = JSONObject.quote(syncedAppSettings)
        val bootstrapScript = """
            (function() {
              if (window !== window.top) return;
              if (window.__paseoWatchBootstrapped) return;
              window.__paseoWatchBootstrapped = true;
              var pw = $quotedPassword;
              var syncedSettingsCache = $quotedSyncedSettings;

              function postControl(type, payload) {
                try {
                  if (!window.PaseoWatchControl || typeof window.PaseoWatchControl.postMessage !== 'function') return;
                  var msg = Object.assign({ type: type }, payload || {});
                  window.PaseoWatchControl.postMessage(JSON.stringify(msg));
                } catch (_) {}
              }

              // Expose origin-scoped, main-frame-only shim backed by WebMessageListener (no addJavascriptInterface).
              window.PaseoWatchNative = {
                onAuthRejected: function(reason) {
                  postControl('authRejected', { reason: String(reason || 'password_required') });
                },
                onUrlChanged: function(url) {
                  postControl('urlChanged', { url: String(url || '') });
                },
                onWatchRouteInfo: function(serverId, workspaceId, unreadCount) {
                  postControl('watchRouteInfo', {
                    serverId: String(serverId || ''),
                    workspaceId: String(workspaceId || ''),
                    unreadCount: Number(unreadCount) || 0
                  });
                },
                onWatchCounts: function(running, question, permission, failed) {
                  postControl('watchCounts', {
                    running: Number(running) || 0,
                    question: Number(question) || 0,
                    permission: Number(permission) || 0,
                    failed: Number(failed) || 0
                  });
                },
                onWatchHostCounts: function(reporterKey, hostsJson) {
                  postControl('watchHostCounts', {
                    reporterKey: String(reporterKey || ''),
                    hostsJson: String(hostsJson || '')
                  });
                },
                onWatchHostRemoved: function(reporterKey) {
                  postControl('watchHostRemoved', {
                    reporterKey: String(reporterKey || '')
                  });
                },
                onActiveWatchEvents: function(eventsJson) {
                  postControl('activeWatchEvents', {
                    eventsJson: String(eventsJson || '[]')
                  });
                },
                readSyncedAppSettings: function() {
                  return typeof syncedSettingsCache === 'string' ? syncedSettingsCache : '';
                },
                writeSyncedAppSettings: function(rawJson) {
                  if (typeof rawJson === 'string') {
                    syncedSettingsCache = rawJson;
                    postControl('writeSyncedAppSettings', { rawJson: rawJson });
                  }
                }
              };

              // 0. Report SPA route transitions back to Android top tabs.
              function reportUrl() {
                try {
                  if (window.PaseoWatchNative && window.PaseoWatchNative.onUrlChanged) {
                    window.PaseoWatchNative.onUrlChanged(window.location.href);
                  }
                } catch (_) {}
              }
              try {
                var origPush = history.pushState;
                history.pushState = function() {
                  var res = origPush.apply(this, arguments);
                  reportUrl();
                  return res;
                };
                var origReplace = history.replaceState;
                history.replaceState = function() {
                  var res = origReplace.apply(this, arguments);
                  reportUrl();
                  return res;
                };
                window.addEventListener('popstate', reportUrl);
                setTimeout(reportUrl, 0);
              } catch (_) {}

              // 1. Sync @paseo:app-settings (including FanFrame theme choice) across LAN & Public origins.
              try {
                if (window.PaseoWatchNative && window.localStorage) {
                  var synced = window.PaseoWatchNative.readSyncedAppSettings();
                  var localVal = window.localStorage.getItem('@paseo:app-settings');
                  if (!localVal && synced) {
                    window.localStorage.setItem('@paseo:app-settings', synced);
                  } else if (localVal && !synced) {
                    window.PaseoWatchNative.writeSyncedAppSettings(localVal);
                  }
                  var origSetItem = Storage.prototype.setItem;
                  Storage.prototype.setItem = function(k, v) {
                    origSetItem.apply(this, arguments);
                    if (k === '@paseo:app-settings' && typeof v === 'string') {
                      try { window.PaseoWatchNative.writeSyncedAppSettings(v); } catch (_) {}
                    }
                  };
                }
              } catch (_) {}

              // 2. Wrap same-origin WebSocket to inject user-configured daemon password into hello frame.
              var NativeWS = window.WebSocket;
              if (!NativeWS) return;
              function isSameOriginWs(rawUrl) {
                try {
                  var parsed = new URL(String(rawUrl), window.location.href);
                  return parsed.host === window.location.host && parsed.pathname.indexOf('/ws') === 0;
                } catch (_) {
                  return false;
                }
              }
              function WrappedWebSocket(url, protocols) {
                var ws = protocols !== undefined ? new NativeWS(url, protocols) : new NativeWS(url);
                if (!isSameOriginWs(url)) return ws;
                var origSend = ws.send.bind(ws);
                ws.send = function(data) {
                  if (pw && typeof data === 'string' && data.indexOf('"hello"') !== -1) {
                    try {
                      var parsed = JSON.parse(data);
                      if (parsed && parsed.type === 'hello' && !parsed.auth) {
                        parsed.auth = { kind: 'password', password: pw };
                        data = JSON.stringify(parsed);
                      }
                    } catch (_) {}
                  }
                  return origSend(data);
                };
                ws.addEventListener('message', function(ev) {
                  if (typeof ev.data !== 'string' || ev.data.indexOf('hello.rejected') === -1) return;
                  try {
                    var parsed = JSON.parse(ev.data);
                    if (parsed && parsed.type === 'hello.rejected' && window.PaseoWatchNative) {
                      window.PaseoWatchNative.onAuthRejected(String(parsed.reason || 'password_required'));
                    }
                  } catch (_) {}
                });
                return ws;
              }
              WrappedWebSocket.prototype = NativeWS.prototype;
              WrappedWebSocket.CONNECTING = NativeWS.CONNECTING;
              WrappedWebSocket.OPEN = NativeWS.OPEN;
              WrappedWebSocket.CLOSING = NativeWS.CLOSING;
              WrappedWebSocket.CLOSED = NativeWS.CLOSED;
              window.WebSocket = WrappedWebSocket;
            })();
        """.trimIndent()
        return "$downloadScript\n$bootstrapScript"
    }

    companion object {
        private val ACCEPT_MIME_TYPE = Regex("(?:[a-z0-9][a-z0-9!#$&^_.+-]*/(?:[a-z0-9][a-z0-9!#$&^_.+-]*|\\*)|\\*/\\*)")

        private fun parseHostCountsJson(reporterKey: String, hostsJson: String): List<HostLiveCounts> {
            return try {
                val arr = JSONArray(hostsJson)
                val out = mutableListOf<HostLiveCounts>()
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    val sid = item.optString("serverId").trim()
                    if (sid.isEmpty()) continue
                    val authoritative = item.optBoolean("authoritative", sid == reporterKey)
                    val label = item.optString("hostLabel").trim().ifBlank { sid }
                    out.add(
                        HostLiveCounts(
                            serverId = sid,
                            hostLabel = label,
                            running = item.optInt("running", 0).coerceAtLeast(0),
                            question = item.optInt("question", 0).coerceAtLeast(0),
                            permission = item.optInt("permission", 0).coerceAtLeast(0),
                            failed = item.optInt("failed", 0).coerceAtLeast(0),
                            completed = item.optInt("completed", 0).coerceAtLeast(0),
                            totalActive = item.optInt("totalActive", 0).coerceAtLeast(0),
                            authoritative = authoritative,
                            reporterServerId = if (authoritative) sid else reporterKey
                        )
                    )
                }
                out
            } catch (_: Throwable) {
                emptyList()
            }
        }

        private fun parseActiveWatchEventsJson(eventsJson: String, serverId: String): List<ActiveWatchAlertRef>? {
            return try {
                val arr = JSONArray(eventsJson)
                val out = ArrayList<ActiveWatchAlertRef>(arr.length())
                for (i in 0 until arr.length()) {
                    val item = arr.optJSONObject(i) ?: continue
                    val id = item.optString("id").trim()
                    val agentId = item.optString("agentId").trim()
                    val category = item.optString("category").trim()
                    if (id.isEmpty() || agentId.isEmpty() || category.isEmpty()) continue
                    out.add(
                        ActiveWatchAlertRef(
                            id = id,
                            agentId = agentId,
                            category = category,
                            requestId = item.optString("requestId").trim(),
                            serverId = item.optString("serverId").trim().ifBlank { serverId }
                        )
                    )
                }
                out
            } catch (_: Throwable) {
                null
            }
        }

        private fun normalizeBaseUrl(raw: String): String {
            return raw.trim().trimEnd('/')
        }

        private fun extractOrigin(uri: Uri): String? {
            val scheme = uri.scheme?.lowercase() ?: return null
            val host = uri.host?.lowercase() ?: return null
            if (scheme != "http" && scheme != "https") return null
            val port = uri.port
            val isDefaultPort = (scheme == "http" && (port == -1 || port == 80)) ||
                (scheme == "https" && (port == -1 || port == 443))
            return if (isDefaultPort) "$scheme://$host" else "$scheme://$host:$port"
        }

        private fun preservePathOnSwitch(currentUrl: String, nextBaseUrl: String): String {
            return try {
                val currentUri = Uri.parse(currentUrl)
                val path = currentUri.encodedPath.orEmpty()
                if (path.isBlank() || path == "/" || path == "/welcome") {
                    return nextBaseUrl
                }
                val hashIndex = nextBaseUrl.indexOf('#')
                val nextBaseNoHash = if (hashIndex >= 0) nextBaseUrl.substring(0, hashIndex).trimEnd('/') else nextBaseUrl
                val nextHash = if (hashIndex >= 0) nextBaseUrl.substring(hashIndex) else ""
                val sb = StringBuilder(nextBaseNoHash)
                sb.append(path)
                val query = currentUri.encodedQuery
                if (!query.isNullOrEmpty()) {
                    sb.append('?').append(query)
                }
                val fragment = currentUri.encodedFragment
                if (nextHash.isNotEmpty()) {
                    sb.append(nextHash)
                } else if (!fragment.isNullOrEmpty()) {
                    sb.append('#').append(fragment)
                }
                sb.toString()
            } catch (_: Throwable) {
                nextBaseUrl
            }
        }
    }
}
