package com.paseowatch.ui

import android.Manifest
import android.animation.ValueAnimator
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.view.animation.AnimationUtils
import android.webkit.ValueCallback
import android.webkit.WebView
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.PopupWindow
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.TooltipCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.ImageViewCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.paseowatch.PaseoWatchApp
import com.paseowatch.R
import com.paseowatch.core.ActiveWatchAlertRef
import com.paseowatch.core.HostLiveCounts
import com.paseowatch.core.MonitorConnectionState
import com.paseowatch.core.MonitorStatus
import com.paseowatch.core.ResolvedRoute
import com.paseowatch.core.RouteKind
import com.paseowatch.core.WatchConfig
import com.paseowatch.core.WatchLiveCounts
import com.paseowatch.service.WatchIntentExtras
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    private val coordinator get() = PaseoWatchApp.coordinator
    private val navPrefs by lazy { getSharedPreferences("watch_web_sync", Context.MODE_PRIVATE) }

    private lateinit var mainRoot: LinearLayout
    private lateinit var routeStatusBadge: LinearLayout
    private lateinit var tvRouteKind: TextView
    private lateinit var tvRouteLatency: TextView
    private lateinit var statusCountersBar: LinearLayout
    private lateinit var statHostsItem: LinearLayout
    private lateinit var ivCountHosts: ImageView
    private lateinit var tvCountHosts: TextView
    private lateinit var ivCountRunning: ImageView
    private lateinit var tvCountRunning: TextView
    private lateinit var ivCountQuestion: ImageView
    private lateinit var tvCountQuestion: TextView
    private lateinit var ivCountPermission: ImageView
    private lateinit var tvCountPermission: TextView
    private lateinit var statFailedItem: LinearLayout
    private lateinit var ivCountFailed: ImageView
    private lateinit var tvCountFailed: TextView
    private lateinit var btnReload: ImageButton
    private lateinit var btnSettings: ImageButton
    private lateinit var webProgressBar: ProgressBar
    private lateinit var errorBanner: LinearLayout
    private lateinit var tvErrorMessage: TextView
    private lateinit var btnErrorRetry: TextView
    private lateinit var btnErrorSettings: TextView
    private lateinit var webView: WebView

    private lateinit var webViewHost: WebViewHost
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
    private val downloadPermissionCallbacks = mutableListOf<(Boolean) -> Unit>()
    private var currentWebError: String? = null
    private var webAuthRejectedReason: String? = null
    private var latestRoute: ResolvedRoute = ResolvedRoute()
    private var latestConfig: WatchConfig = WatchConfig()
    private var latestMonitorStatus: MonitorStatus = MonitorStatus()
    private var knownServerId: String = ""
    private var knownBotWorkspaceId: String = ""
    private var pendingOpenQueueOnRoute: Boolean = false
    private var currentUrl: String = ""
    private var restoredWebUrl: String? = null
    private var loadingPage = false
    private var targetProgress = 0
    private var progressAnimator: ValueAnimator? = null
    private var errorBannerShown = false
    private var displayedCounts: WatchLiveCounts? = null
    private var hostCountsPopup: PopupWindow? = null
    private var hostPopupTitle: TextView? = null
    private var hostPopupContainer: LinearLayout? = null
    private val chromeInterpolator by lazy {
        AnimationUtils.loadInterpolator(this, android.R.interpolator.fast_out_slow_in)
    }

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val uris = try {
                if (result.resultCode == Activity.RESULT_OK) selectedFileUris(result.data) else null
            } catch (_: RuntimeException) {
                null
            }
            finishFileChooser(uris)
        }

    private val notificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
            // Status is read directly from system state when needed.
        }

    private val downloadPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission(), ::finishDownloadPermission)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        knownServerId = navPrefs.getString(KEY_SERVER_ID, "") ?: ""
        knownBotWorkspaceId = navPrefs.getString(KEY_BOT_WORKSPACE_ID, "") ?: ""
        restoredWebUrl = savedInstanceState?.getString(STATE_WEB_URL)
        pendingOpenQueueOnRoute = savedInstanceState?.getBoolean(STATE_OPEN_QUEUE) ?: false

        bindViews()
        applyWindowInsets()
        setupWebView()
        setupActions()
        setupBackNavigation()
        observeCoordinatorState()
        renderStatusCounters()

        if (savedInstanceState == null) {
            requestNotificationPermissionIfNeeded()
            handleLaunchIntent(intent)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString(STATE_WEB_URL, currentUrl.ifBlank { restoredWebUrl ?: webViewHost.currentUrl() })
        outState.putBoolean(STATE_OPEN_QUEUE, pendingOpenQueueOnRoute)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        coordinator.clearUnreadCount()
        webView.onResume()
        // Only probe on resume when currently offline/uninitialized; never disrupt a working route on wake.
        if (latestRoute.kind == RouteKind.NONE || latestRoute.checkedAtMs == 0L) {
            lifecycleScope.launch {
                coordinator.refreshRoute(forceReprobe = true)
            }
        }
    }

    override fun onPause() {
        dismissHostCountsPopover()
        webView.onPause()
        super.onPause()
    }

    override fun onDestroy() {
        dismissHostCountsPopover()
        finishFileChooser(null)
        downloadPermissionCallbacks.clear()
        progressAnimator?.cancel()
        webProgressBar.animate().cancel()
        webViewHost.destroy()
        super.onDestroy()
    }

    private fun selectedFileUris(result: Intent?): Array<Uri>? {
        if (result == null) return null
        val uris = linkedSetOf<Uri>()
        result.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) {
                clip.getItemAt(index).uri?.let(uris::add)
            }
        }
        result.data?.let(uris::add)
        return uris.takeIf { it.isNotEmpty() }?.toTypedArray()
    }

    private fun finishFileChooser(uris: Array<Uri>?) {
        val callback = pendingFileCallback
        pendingFileCallback = null
        callback?.onReceiveValue(uris)
    }

    private fun finishDownloadPermission(granted: Boolean) {
        val callbacks = downloadPermissionCallbacks.toList()
        downloadPermissionCallbacks.clear()
        callbacks.forEach { it(granted) }
    }

    private fun bindViews() {
        mainRoot = findViewById(R.id.mainRoot)
        routeStatusBadge = findViewById(R.id.routeStatusBadge)
        tvRouteKind = findViewById(R.id.tvRouteKind)
        tvRouteLatency = findViewById(R.id.tvRouteLatency)
        statusCountersBar = findViewById(R.id.statusCountersBar)
        statHostsItem = findViewById(R.id.statHostsItem)
        ivCountHosts = findViewById(R.id.ivCountHosts)
        tvCountHosts = findViewById(R.id.tvCountHosts)
        ivCountRunning = findViewById(R.id.ivCountRunning)
        tvCountRunning = findViewById(R.id.tvCountRunning)
        ivCountQuestion = findViewById(R.id.ivCountQuestion)
        tvCountQuestion = findViewById(R.id.tvCountQuestion)
        ivCountPermission = findViewById(R.id.ivCountPermission)
        tvCountPermission = findViewById(R.id.tvCountPermission)
        statFailedItem = findViewById(R.id.statFailedItem)
        ivCountFailed = findViewById(R.id.ivCountFailed)
        tvCountFailed = findViewById(R.id.tvCountFailed)
        btnReload = findViewById(R.id.btnReload)
        btnSettings = findViewById(R.id.btnSettings)
        webProgressBar = findViewById(R.id.webProgressBar)
        errorBanner = findViewById(R.id.errorBanner)
        tvErrorMessage = findViewById(R.id.tvErrorMessage)
        btnErrorRetry = findViewById(R.id.btnErrorRetry)
        btnErrorSettings = findViewById(R.id.btnErrorSettings)
        webView = findViewById(R.id.paseoWebView)
    }

    private fun applyWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(mainRoot) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    private fun setupWebView() {
        webViewHost = WebViewHost(
            context = this,
            webView = webView,
            callbacks = object : WebViewHost.Callbacks {
                override fun onMainFrameStarted() {
                    loadingPage = false
                    renderWebProgress(12)
                }

                override fun onProgressChanged(progress: Int) {
                    renderWebProgress(progress)
                }

                override fun onMainFrameError(message: String) {
                    renderWebProgress(100)
                    currentWebError = message
                    renderErrorBanner()
                }

                override fun onMainFrameLoaded(url: String) {
                    currentWebError = null
                    updateCurrentUrl(url)
                    renderErrorBanner()
                }

                override fun onWebUrlChanged(url: String) {
                    updateCurrentUrl(url)
                }

                override fun onWatchRouteInfo(serverId: String, workspaceId: String, unreadCount: Int) {
                    var changed = false
                    if (serverId.isNotBlank() && serverId != knownServerId) {
                        knownServerId = serverId
                        changed = true
                    }
                    if (workspaceId.isNotBlank() && workspaceId != knownBotWorkspaceId) {
                        knownBotWorkspaceId = workspaceId
                        changed = true
                    }
                    if (changed) {
                        navPrefs.edit()
                            .putString(KEY_SERVER_ID, knownServerId)
                            .putString(KEY_BOT_WORKSPACE_ID, knownBotWorkspaceId)
                            .apply()
                    }
                }

                override fun onWatchCounts(running: Int, question: Int, permission: Int, failed: Int) {
                    coordinator.updateCounts(
                        WatchLiveCounts(
                            running = running,
                            question = question,
                            permission = permission,
                            failed = failed,
                            hasData = true
                        )
                    )
                }

                override fun onWatchHostCounts(reporterKey: String, hosts: List<HostLiveCounts>) {
                    coordinator.updateHostCounts("web:$reporterKey", hosts)
                }

                override fun onWatchHostRemoved(reporterKey: String) {
                    coordinator.removeCountsSource("web:$reporterKey")
                }

                override fun onActiveWatchEvents(events: List<ActiveWatchAlertRef>) {
                    coordinator.reconcileActiveNotifications(events)
                }

                override fun onWebCountsReset() {
                    coordinator.clearCountsSourcesWithPrefix("web:")
                }

                override fun onWebAuthFailure(reason: String) {
                    webAuthRejectedReason = reason
                    renderErrorBanner()
                }

                override fun onOpenFileChooser(
                    intent: Intent,
                    filePathCallback: ValueCallback<Array<Uri>>
                ) {
                    if (pendingFileCallback != null) {
                        filePathCallback.onReceiveValue(null)
                        return
                    }
                    pendingFileCallback = filePathCallback
                    try {
                        try {
                            fileChooserLauncher.launch(intent)
                        } catch (error: ActivityNotFoundException) {
                            if (intent.action != Intent.ACTION_GET_CONTENT) throw error
                            fileChooserLauncher.launch(Intent(intent).setAction(Intent.ACTION_OPEN_DOCUMENT))
                        }
                    } catch (_: RuntimeException) {
                        finishFileChooser(null)
                    }
                }

                override fun onOpenExternalUrl(uri: Uri) {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: Throwable) {
                        // Ignore unresolvable external intents.
                    }
                }

                override fun onRequestDownloadPermission(result: (Boolean) -> Unit) {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ||
                        ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.WRITE_EXTERNAL_STORAGE) ==
                        PackageManager.PERMISSION_GRANTED
                    ) {
                        result(true)
                        return
                    }
                    downloadPermissionCallbacks.add(result)
                    if (downloadPermissionCallbacks.size == 1) {
                        try {
                            downloadPermissionLauncher.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        } catch (_: RuntimeException) {
                            finishDownloadPermission(false)
                        }
                    }
                }

                override fun onRenderProcessCrashed() {
                    renderWebProgress(100)
                    currentWebError = "WebView 渲染进程已重置，请点击重试"
                    renderErrorBanner()
                }
            }
        )
        webViewHost.attach()
    }

    private fun renderWebProgress(progress: Int) {
        if (progress !in 1..100) return
        if (!loadingPage) {
            if (progress == 100) return
            loadingPage = true
            targetProgress = 0
            progressAnimator?.cancel()
            webProgressBar.progress = 0
            animateVisibility(webProgressBar, true, hidden = View.INVISIBLE)
        }
        if (progress <= targetProgress) return
        targetProgress = progress
        progressAnimator?.cancel()
        if (ValueAnimator.areAnimatorsEnabled()) {
            progressAnimator = ValueAnimator.ofInt(webProgressBar.progress, progress).apply {
                duration = PROGRESS_MILLIS
                interpolator = chromeInterpolator
                addUpdateListener { webProgressBar.progress = it.animatedValue as Int }
                start()
            }
        } else {
            webProgressBar.progress = progress
        }
        if (progress == 100) {
            loadingPage = false
            animateVisibility(webProgressBar, false, hidden = View.INVISIBLE, delay = 40L)
        }
    }

    private fun animateVisibility(
        view: View,
        visible: Boolean,
        hidden: Int = View.GONE,
        offset: Float = 0f,
        delay: Long = 0
    ) {
        val animation = view.animate()
        animation.cancel()
        if (!ValueAnimator.areAnimatorsEnabled()) {
            view.visibility = if (visible) View.VISIBLE else hidden
            view.alpha = 1f
            view.translationY = 0f
            return
        }
        if (visible && view.visibility != View.VISIBLE) {
            view.alpha = 0f
            view.translationY = offset
            view.visibility = View.VISIBLE
        }
        animation.alpha(if (visible) 1f else 0f)
            .translationY(if (visible) 0f else offset)
            .setInterpolator(chromeInterpolator)
            .setDuration(CHROME_MILLIS)
            .setStartDelay(delay)
            .withEndAction { if (!visible) view.visibility = hidden }
            .start()
    }

    private fun setupActions() {
        routeStatusBadge.setOnClickListener {
            tvRouteKind.setText(R.string.route_checking)
            lifecycleScope.launch {
                coordinator.refreshRoute(forceReprobe = true)
            }
        }

        statusCountersBar.setOnClickListener {
            val hosts = latestMonitorStatus.counts.hosts
            if (hosts.size > 1) {
                if (hostCountsPopup?.isShowing == true) {
                    dismissHostCountsPopover()
                } else {
                    showHostCountsPopover(hosts)
                }
            } else {
                openWatchQueueTab()
            }
        }
        TooltipCompat.setTooltipText(btnReload, getString(R.string.action_reload))
        TooltipCompat.setTooltipText(btnSettings, getString(R.string.action_settings))

        btnReload.setOnClickListener {
            currentWebError = null
            webAuthRejectedReason = null
            renderErrorBanner()
            lifecycleScope.launch {
                val resolved = coordinator.refreshRoute(forceReprobe = true)
                if (resolved.activeUrl.isNotBlank()) {
                    webViewHost.loadRouteIfChanged(resolved.activeUrl, forceReload = true)
                }
            }
        }

        btnSettings.setOnClickListener {
            openSettings(focusPassword = false)
        }

        btnErrorSettings.setOnClickListener {
            val needsPw = webAuthRejectedReason != null ||
                latestMonitorStatus.state == MonitorConnectionState.AUTH_FAILED
            openSettings(focusPassword = needsPw)
        }

        btnErrorRetry.setOnClickListener {
            currentWebError = null
            webAuthRejectedReason = null
            renderErrorBanner()
            lifecycleScope.launch {
                val resolved = coordinator.refreshRoute(forceReprobe = true)
                if (resolved.activeUrl.isNotBlank()) {
                    webViewHost.loadRouteIfChanged(resolved.activeUrl, forceReload = true)
                }
            }
        }
    }

    private fun openWatchQueueTab(targetServerId: String? = null) {
        val baseUrl = latestRoute.activeUrl
        if (baseUrl.isBlank() || latestRoute.kind == RouteKind.NONE) {
            pendingOpenQueueOnRoute = true
            lifecycleScope.launch { coordinator.refreshRoute(forceReprobe = true) }
            return
        }
        val sid = targetServerId?.takeIf { it.isNotBlank() }
            ?: latestMonitorStatus.counts.hosts.firstOrNull()?.let { it.reporterServerId.ifBlank { it.serverId } }
            ?: knownServerId
        val path = if (sid.isNotBlank()) {
            "/h/$sid/plugin/paseo-watch/surface/watch-queue"
        } else {
            "/plugin/paseo-watch/surface/watch-queue"
        }
        webViewHost.navigateToPath(baseUrl, path)
    }

    private fun currentServerIdFromUrl(): String {
        val match = SERVER_ID_REGEX.find(currentUrl)
        return match?.groupValues?.getOrNull(1).orEmpty()
    }

    private fun dismissHostCountsPopover() {
        hostCountsPopup?.dismiss()
        hostCountsPopup = null
        hostPopupTitle = null
        hostPopupContainer = null
    }

    private fun showHostCountsPopover(hosts: List<HostLiveCounts>) {
        dismissHostCountsPopover()
        if (hosts.isEmpty() || isFinishing || isDestroyed) return
        val content = LayoutInflater.from(this).inflate(R.layout.popup_host_counts, null)
        hostPopupTitle = content.findViewById(R.id.tvHostPopupTitle)
        hostPopupContainer = content.findViewById(R.id.hostRowsContainer)
        bindHostPopupRows(hosts)

        val density = resources.displayMetrics.density
        val maxWidth = (resources.displayMetrics.widthPixels - (24 * density).toInt()).coerceAtLeast((220 * density).toInt())
        val popupWidth = minOf(maxOf((264 * density).toInt(), statusCountersBar.width), maxWidth)

        val popup = PopupWindow(content, popupWidth, ViewGroup.LayoutParams.WRAP_CONTENT, true).apply {
            isOutsideTouchable = true
            setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
            elevation = 8f * density
            setOnDismissListener {
                hostCountsPopup = null
                hostPopupTitle = null
                hostPopupContainer = null
            }
        }
        hostCountsPopup = popup
        val xOff = (statusCountersBar.width - popupWidth) / 2
        val yOff = (4 * density).toInt()
        popup.showAsDropDown(statusCountersBar, xOff, yOff)
    }

    private fun bindHostPopupRows(hosts: List<HostLiveCounts>) {
        val container = hostPopupContainer ?: return
        hostPopupTitle?.text = getString(R.string.host_popup_title, hosts.size)
        container.removeAllViews()

        val activeServerId = currentServerIdFromUrl()
        val mutedColor = ContextCompat.getColor(this, R.color.ink_muted)
        val primaryColor = ContextCompat.getColor(this, R.color.ink_primary)
        val secondaryColor = ContextCompat.getColor(this, R.color.ink_secondary)
        val runningColor = ContextCompat.getColor(this, R.color.accent_lan)
        val questionColor = ContextCompat.getColor(this, R.color.accent_public)
        val permissionColor = ContextCompat.getColor(this, R.color.accent_lan)
        val dangerColor = ContextCompat.getColor(this, R.color.status_danger)
        val hairlineColor = ContextCompat.getColor(this, R.color.border_hairline)
        val inflater = LayoutInflater.from(this)

        fun applyMiniCounter(icon: ImageView, label: TextView, value: Int, activeColor: Int) {
            label.text = if (value > 99) "99+" else value.toString()
            val tint = if (value > 0) activeColor else mutedColor
            label.setTextColor(tint)
            ImageViewCompat.setImageTintList(icon, ColorStateList.valueOf(tint))
        }

        hosts.forEachIndexed { index, host ->
            if (index > 0) {
                val divider = View(this).apply {
                    layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 1)
                    setBackgroundColor(hairlineColor)
                }
                container.addView(divider)
            }
            val row = inflater.inflate(R.layout.item_host_count_row, container, false)
            val tvLabel = row.findViewById<TextView>(R.id.tvHostRowLabel)
            val isCurrent = activeServerId.isNotEmpty() && host.serverId == activeServerId
            tvLabel.text = host.hostLabel.ifBlank { host.serverId }
            tvLabel.setTextColor(if (isCurrent) primaryColor else secondaryColor)
            tvLabel.setTypeface(null, if (isCurrent) Typeface.BOLD else Typeface.NORMAL)
            val healthText = getString(when (host.health) {
                com.paseowatch.core.HostMonitorHealth.ONLINE -> R.string.host_health_online
                com.paseowatch.core.HostMonitorHealth.DEGRADED -> R.string.host_health_degraded
                com.paseowatch.core.HostMonitorHealth.OFFLINE -> R.string.host_health_offline
                com.paseowatch.core.HostMonitorHealth.UNREACHABLE -> R.string.host_health_unreachable
                com.paseowatch.core.HostMonitorHealth.UNKNOWN -> R.string.host_health_unknown
                com.paseowatch.core.HostMonitorHealth.DISABLED -> R.string.host_health_disabled
            })
            row.findViewById<TextView>(R.id.tvHostRowStatus).text = healthText
            row.contentDescription = "${tvLabel.text}，$healthText"

            applyMiniCounter(
                row.findViewById(R.id.ivHostRunning),
                row.findViewById(R.id.tvHostRunning),
                host.running,
                runningColor
            )
            applyMiniCounter(
                row.findViewById(R.id.ivHostQuestion),
                row.findViewById(R.id.tvHostQuestion),
                host.question,
                questionColor
            )
            applyMiniCounter(
                row.findViewById(R.id.ivHostPermission),
                row.findViewById(R.id.tvHostPermission),
                host.permission,
                permissionColor
            )

            val failedGroup = row.findViewById<LinearLayout>(R.id.hostFailedGroup)
            if (host.failed > 0) {
                failedGroup.visibility = View.VISIBLE
                applyMiniCounter(
                    row.findViewById(R.id.ivHostFailed),
                    row.findViewById(R.id.tvHostFailed),
                    host.failed,
                    dangerColor
                )
            } else {
                failedGroup.visibility = View.GONE
            }

            row.setOnClickListener {
                dismissHostCountsPopover()
                openWatchQueueTab(targetServerId = host.reporterServerId.ifBlank { host.serverId })
            }
            container.addView(row)
        }
    }

    private fun updateCurrentUrl(url: String) {
        if (url.isBlank()) return
        currentUrl = url
        val match = SERVER_ID_REGEX.find(url)
        val parsedServerId = match?.groupValues?.getOrNull(1)
        if (!parsedServerId.isNullOrBlank() && knownServerId.isBlank()) {
            knownServerId = parsedServerId
            navPrefs.edit().putString(KEY_SERVER_ID, knownServerId).apply()
        }
    }

    private fun renderStatusCounters() {
        val counts = latestMonitorStatus.counts
        val previous = displayedCounts
        if (counts == previous) return
        displayedCounts = counts
        val mutedColor = ContextCompat.getColor(this, R.color.ink_muted)
        val secondaryColor = ContextCompat.getColor(this, R.color.ink_secondary)
        val runningColor = ContextCompat.getColor(this, R.color.accent_lan)
        val questionColor = ContextCompat.getColor(this, R.color.accent_public)
        val permissionColor = ContextCompat.getColor(this, R.color.accent_lan)
        val dangerColor = ContextCompat.getColor(this, R.color.status_danger)

        val showMultiHost = counts.hasData && counts.hosts.size > 1
        if (showMultiHost) {
            tvCountHosts.text = counts.hosts.size.toString()
            tvCountHosts.setTextColor(secondaryColor)
            ImageViewCompat.setImageTintList(ivCountHosts, ColorStateList.valueOf(secondaryColor))
        }
        if (showMultiHost != (previous?.hasData == true && previous.hosts.size > 1)) {
            animateVisibility(statHostsItem, showMultiHost)
        }

        fun applyCounter(
            icon: ImageView,
            label: TextView,
            value: Int,
            activeColor: Int
        ) {
            val text = if (!counts.hasData) "—" else if (value > 99) "99+" else value.toString()
            val tintColor = if (counts.hasData && value > 0) activeColor else mutedColor
            val changed = label.text.toString() != text || label.currentTextColor != tintColor
            label.text = text
            label.setTextColor(tintColor)
            ImageViewCompat.setImageTintList(icon, ColorStateList.valueOf(tintColor))
            if (changed && previous != null && label.isShown && ValueAnimator.areAnimatorsEnabled()) {
                label.animate().cancel()
                label.alpha = 0.74f
                label.translationY = resources.displayMetrics.density * 2f
                label.animate().alpha(1f).translationY(0f)
                    .setInterpolator(chromeInterpolator).setDuration(CHROME_MILLIS).start()
            }
        }

        applyCounter(ivCountRunning, tvCountRunning, counts.running, runningColor)
        applyCounter(ivCountQuestion, tvCountQuestion, counts.question, questionColor)
        applyCounter(ivCountPermission, tvCountPermission, counts.permission, permissionColor)

        val showFailed = counts.hasData && counts.failed > 0
        if (showFailed) {
            applyCounter(ivCountFailed, tvCountFailed, counts.failed, dangerColor)
        }
        if (showFailed != (previous?.hasData == true && previous.failed > 0)) {
            animateVisibility(statFailedItem, showFailed)
        }

        val summaryText = if (counts.hasData) {
            val hostPrefix = if (counts.hosts.size > 1) "${counts.hosts.size} 台主机 · " else ""
            "${hostPrefix}运行中 ${counts.running} · 询问 ${counts.question} · 待审批 ${counts.permission}" +
                if (counts.failed > 0) " · 出错 ${counts.failed}" else ""
        } else {
            getString(R.string.status_counters_desc)
        }
        statusCountersBar.contentDescription = summaryText
        TooltipCompat.setTooltipText(statusCountersBar, summaryText)

        if (hostCountsPopup?.isShowing == true) {
            if (counts.hosts.size <= 1) {
                dismissHostCountsPopover()
            } else {
                bindHostPopupRows(counts.hosts)
            }
        }
    }

    private fun setupBackNavigation() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webViewHost.canGoBack()) {
                    webViewHost.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })
    }

    private fun observeCoordinatorState() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch {
                    coordinator.config.collect { config ->
                        latestConfig = config
                        renderConfig(config)
                    }
                }
                launch {
                    coordinator.activeRoute.collect { route ->
                        latestRoute = route
                        renderRoute(route)
                    }
                }
                launch {
                    coordinator.monitorStatus.collect { status ->
                        latestMonitorStatus = status
                        renderMonitorStatus(status)
                    }
                }
            }
        }
    }

    private fun renderConfig(config: WatchConfig) {
        val activeDirect = latestRoute.activeUrl.takeIf { latestRoute.kind != RouteKind.RELAY }.orEmpty()
        val activeRelay = latestRoute.activeUrl.takeIf { latestRoute.kind == RouteKind.RELAY }.orEmpty()
        val authChanged = webViewHost.updateAuthAndOrigins(
            password = config.daemonPassword,
            directUrls = listOf(config.lanUrl, config.publicUrl, activeDirect),
            relayUrls = listOf(config.relayWebAppUrl, activeRelay)
        )
        webViewHost.setForceDarkChrome(config.forceDarkWebChrome)
        if (authChanged) {
            webAuthRejectedReason = null
            val url = latestRoute.activeUrl
            if (url.isNotBlank() && latestRoute.kind != RouteKind.NONE) {
                webViewHost.loadRouteIfChanged(url, forceReload = true)
            }
            renderErrorBanner()
        }
    }

    private fun renderRoute(route: ResolvedRoute) {
        when (route.kind) {
            RouteKind.LAN -> {
                tvRouteKind.setText(R.string.route_lan)
                tvRouteKind.setTextColor(ContextCompat.getColor(this, R.color.accent_lan))
            }
            RouteKind.RELAY -> {
                tvRouteKind.setText(R.string.route_relay)
                tvRouteKind.setTextColor(ContextCompat.getColor(this, R.color.accent_public))
            }
            RouteKind.PUBLIC -> {
                tvRouteKind.setText(R.string.route_public)
                tvRouteKind.setTextColor(ContextCompat.getColor(this, R.color.accent_public))
            }
            RouteKind.NONE -> {
                tvRouteKind.setText(
                    if (route.checkedAtMs == 0L) R.string.route_checking else R.string.route_offline
                )
                tvRouteKind.setTextColor(
                    ContextCompat.getColor(
                        this,
                        if (route.checkedAtMs == 0L) R.color.ink_secondary else R.color.status_danger
                    )
                )
            }
        }

        val latency = route.latencyMs
        if (latency != null && route.kind != RouteKind.NONE) {
            tvRouteLatency.text = "${latency}ms"
            tvRouteLatency.visibility = View.VISIBLE
        } else {
            tvRouteLatency.visibility = View.GONE
        }

        if (route.activeUrl.isNotBlank() && route.kind != RouteKind.NONE) {
            val activeDirect = route.activeUrl.takeIf { route.kind != RouteKind.RELAY }.orEmpty()
            val activeRelay = route.activeUrl.takeIf { route.kind == RouteKind.RELAY }.orEmpty()
            webViewHost.updateAuthAndOrigins(
                password = latestConfig.daemonPassword,
                directUrls = listOf(latestConfig.lanUrl, latestConfig.publicUrl, activeDirect),
                relayUrls = listOf(latestConfig.relayWebAppUrl, activeRelay)
            )
            if (pendingOpenQueueOnRoute) {
                pendingOpenQueueOnRoute = false
                openWatchQueueTab()
            } else {
                webViewHost.loadRouteIfChanged(route.activeUrl, restoredFromUrl = restoredWebUrl)
            }
            restoredWebUrl = null
        }

        renderErrorBanner()
    }

    private fun renderMonitorStatus(status: MonitorStatus) {
        if (status.state == MonitorConnectionState.CONNECTED) {
            webAuthRejectedReason = null
        }
        renderStatusCounters()
        renderErrorBanner()
    }

    private fun renderErrorBanner() {
        val authFailed = webAuthRejectedReason != null ||
            latestMonitorStatus.state == MonitorConnectionState.AUTH_FAILED
        val routeOffline = latestRoute.kind == RouteKind.NONE && latestRoute.checkedAtMs > 0L

        val message = when {
            authFailed -> {
                if (latestConfig.daemonPassword.isBlank()) {
                    getString(R.string.msg_password_required)
                } else {
                    getString(R.string.msg_password_incorrect)
                }
            }
            !currentWebError.isNullOrBlank() -> currentWebError
            routeOffline -> latestRoute.reason.ifBlank { getString(R.string.msg_offline_default) }
            else -> null
        }

        if (message != null) {
            tvErrorMessage.text = message
            btnErrorSettings.setText(
                if (authFailed) R.string.action_fill_password else R.string.action_open_settings
            )
        }
        val showBanner = message != null
        if (showBanner != errorBannerShown) {
            errorBannerShown = showBanner
            animateVisibility(errorBanner, showBanner, offset = -resources.displayMetrics.density * 3f)
        }
    }

    private fun handleLaunchIntent(intent: Intent?) {
        if (intent == null) return
        val fromWatchNotification = intent.getBooleanExtra(WatchIntentExtras.EXTRA_OPEN_WATCH, false)
        if (fromWatchNotification) {
            coordinator.clearUnreadCount()
            openWatchQueueTab()
        }
    }

    private fun requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val granted = ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS
        ) == PackageManager.PERMISSION_GRANTED
        if (!granted) {
            notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    @Suppress("DEPRECATION")
    private fun openSettings(focusPassword: Boolean) {
        val intent = Intent(this, SettingsActivity::class.java)
        if (focusPassword) {
            intent.putExtra(SettingsActivity.EXTRA_FOCUS_PASSWORD, true)
        }
        startActivity(intent)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            overridePendingTransition(R.anim.settings_enter, R.anim.main_exit_for_settings)
        }
    }

    companion object {
        private const val KEY_SERVER_ID = "paseo_server_id"
        private const val KEY_BOT_WORKSPACE_ID = "paseo_bot_workspace_id"
        private const val STATE_WEB_URL = "web_url"
        private const val STATE_OPEN_QUEUE = "open_watch_queue"
        private const val CHROME_MILLIS = 180L
        private const val PROGRESS_MILLIS = 160L
        private val SERVER_ID_REGEX = Regex("/h/([^/?#]+)")
    }
}
