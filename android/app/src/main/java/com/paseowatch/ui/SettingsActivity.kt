package com.paseowatch.ui

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.text.Editable
import android.text.InputType
import android.text.TextWatcher
import android.view.View
import android.widget.EditText
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.RadioGroup
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import com.paseowatch.PaseoWatchApp
import com.paseowatch.R
import com.paseowatch.core.AppThemeMode
import com.paseowatch.core.MonitorConnectionState
import com.paseowatch.core.MonitorStatus
import com.paseowatch.core.RemoteMode
import com.paseowatch.core.RouteKind
import com.paseowatch.core.RoutePreference
import com.paseowatch.core.RouteProbeReport
import com.paseowatch.core.WatchConfig
import com.paseowatch.network.parseRelayPairingResult
import kotlinx.coroutines.launch

class SettingsActivity : AppCompatActivity() {

    private val coordinator get() = PaseoWatchApp.coordinator

    private lateinit var settingsRoot: LinearLayout
    private lateinit var btnBack: ImageButton
    private lateinit var appThemeGroup: RadioGroup
    private lateinit var etLanUrl: EditText
    private lateinit var segRemoteRelay: TextView
    private lateinit var segRemoteCustom: TextView
    private lateinit var layoutRelayConfig: LinearLayout
    private lateinit var layoutCustomPublicConfig: LinearLayout
    private lateinit var etRelayPairingLink: EditText
    private lateinit var tvRelayParsedPreview: TextView
    private lateinit var etRelayWebAppUrl: EditText
    private lateinit var etPublicUrl: EditText
    private lateinit var etHomeWifiSsids: EditText
    private lateinit var etDaemonPassword: EditText
    private lateinit var btnTogglePassword: ImageButton
    private lateinit var segAuto: TextView
    private lateinit var segForceLan: TextView
    private lateinit var segForcePublic: TextView
    private lateinit var etLanTimeoutMs: EditText

    private lateinit var btnTestRoutes: LinearLayout
    private lateinit var ivTestRoutesIcon: ImageView
    private lateinit var pbTestRoutes: ProgressBar
    private lateinit var tvTestRoutesLabel: TextView
    private lateinit var probeReportBox: LinearLayout
    private lateinit var tvProbeLan: TextView
    private lateinit var tvProbePublic: TextView
    private lateinit var tvProbeRecommended: TextView

    private lateinit var tvMonitorState: TextView
    private lateinit var tvMonitorLastError: TextView
    private lateinit var swBackgroundMonitor: SwitchCompat
    private lateinit var swNotifyPermission: SwitchCompat
    private lateinit var swNotifyQuestion: SwitchCompat
    private lateinit var swNotifyFailed: SwitchCompat
    private lateinit var swNotifyCompleted: SwitchCompat
    private lateinit var swForceDarkChrome: SwitchCompat

    private lateinit var btnNotificationPermission: LinearLayout
    private lateinit var tvNotificationPermStatus: TextView
    private lateinit var btnBatteryOptimization: LinearLayout
    private lateinit var tvBatteryOptStatus: TextView

    private lateinit var tvSaveFeedback: TextView
    private lateinit var btnSaveConfig: LinearLayout

    private var selectedPreference: RoutePreference = RoutePreference.AUTO
    private var selectedRemoteMode: RemoteMode = RemoteMode.RELAY
    private var passwordVisible: Boolean = false
    private var testingRoutes: Boolean = false

    private val requestNotificationPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { _ ->
            refreshSystemPermissionStatuses()
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            val background = getColor(R.color.bg_surface_0)
            overrideActivityTransition(
                OVERRIDE_TRANSITION_OPEN, R.anim.settings_enter, R.anim.main_exit_for_settings, background
            )
            overrideActivityTransition(
                OVERRIDE_TRANSITION_CLOSE, R.anim.main_return_from_settings, R.anim.settings_exit, background
            )
        }
        setContentView(R.layout.activity_settings)

        bindViews()
        applyWindowInsets()
        populateFromConfig(coordinator.config.value)
        val savedPreference = savedInstanceState?.getString(STATE_ROUTE_PREFERENCE)
        selectedPreference = RoutePreference.entries.find { it.name == savedPreference } ?: selectedPreference
        val savedRemoteMode = savedInstanceState?.getString(STATE_REMOTE_MODE)
        selectedRemoteMode = RemoteMode.entries.find { it.name == savedRemoteMode } ?: selectedRemoteMode
        renderRemoteModeSegments()
        renderRelayPreview()
        renderPreferenceSegments()
        setupActions()
        observeMonitorStatus()

        if (savedInstanceState == null && intent.getBooleanExtra(EXTRA_FOCUS_PASSWORD, false)) {
            etDaemonPassword.post {
                etDaemonPassword.requestFocus()
                etDaemonPassword.setSelection(etDaemonPassword.text.length)
            }
        }
    }

    companion object {
        const val EXTRA_FOCUS_PASSWORD = "com.paseowatch.FOCUS_PASSWORD"
        private const val STATE_ROUTE_PREFERENCE = "route_preference"
        private const val STATE_REMOTE_MODE = "remote_mode"
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString(STATE_ROUTE_PREFERENCE, selectedPreference.name)
        outState.putString(STATE_REMOTE_MODE, selectedRemoteMode.name)
        super.onSaveInstanceState(outState)
    }

    @Suppress("DEPRECATION")
    override fun finish() {
        super.finish()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            overridePendingTransition(R.anim.main_return_from_settings, R.anim.settings_exit)
        }
    }

    override fun onResume() {
        super.onResume()
        refreshSystemPermissionStatuses()
    }

    private fun bindViews() {
        settingsRoot = findViewById(R.id.settingsRoot)
        btnBack = findViewById(R.id.btnBack)
        appThemeGroup = findViewById(R.id.appThemeGroup)
        etLanUrl = findViewById(R.id.etLanUrl)
        segRemoteRelay = findViewById(R.id.segRemoteRelay)
        segRemoteCustom = findViewById(R.id.segRemoteCustom)
        layoutRelayConfig = findViewById(R.id.layoutRelayConfig)
        layoutCustomPublicConfig = findViewById(R.id.layoutCustomPublicConfig)
        etRelayPairingLink = findViewById(R.id.etRelayPairingLink)
        tvRelayParsedPreview = findViewById(R.id.tvRelayParsedPreview)
        etRelayWebAppUrl = findViewById(R.id.etRelayWebAppUrl)
        etPublicUrl = findViewById(R.id.etPublicUrl)
        etHomeWifiSsids = findViewById(R.id.etHomeWifiSsids)
        etDaemonPassword = findViewById(R.id.etDaemonPassword)
        btnTogglePassword = findViewById(R.id.btnTogglePassword)
        segAuto = findViewById(R.id.segAuto)
        segForceLan = findViewById(R.id.segForceLan)
        segForcePublic = findViewById(R.id.segForcePublic)
        etLanTimeoutMs = findViewById(R.id.etLanTimeoutMs)

        btnTestRoutes = findViewById(R.id.btnTestRoutes)
        ivTestRoutesIcon = findViewById(R.id.ivTestRoutesIcon)
        pbTestRoutes = findViewById(R.id.pbTestRoutes)
        tvTestRoutesLabel = findViewById(R.id.tvTestRoutesLabel)
        probeReportBox = findViewById(R.id.probeReportBox)
        tvProbeLan = findViewById(R.id.tvProbeLan)
        tvProbePublic = findViewById(R.id.tvProbePublic)
        tvProbeRecommended = findViewById(R.id.tvProbeRecommended)

        tvMonitorState = findViewById(R.id.tvMonitorState)
        tvMonitorLastError = findViewById(R.id.tvMonitorLastError)
        swBackgroundMonitor = findViewById(R.id.swBackgroundMonitor)
        swNotifyPermission = findViewById(R.id.swNotifyPermission)
        swNotifyQuestion = findViewById(R.id.swNotifyQuestion)
        swNotifyFailed = findViewById(R.id.swNotifyFailed)
        swNotifyCompleted = findViewById(R.id.swNotifyCompleted)
        swForceDarkChrome = findViewById(R.id.swForceDarkChrome)

        btnNotificationPermission = findViewById(R.id.btnNotificationPermission)
        tvNotificationPermStatus = findViewById(R.id.tvNotificationPermStatus)
        btnBatteryOptimization = findViewById(R.id.btnBatteryOptimization)
        tvBatteryOptStatus = findViewById(R.id.tvBatteryOptStatus)

        tvSaveFeedback = findViewById(R.id.tvSaveFeedback)
        btnSaveConfig = findViewById(R.id.btnSaveConfig)
    }

    private fun applyWindowInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(settingsRoot) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }
    }

    private fun populateFromConfig(config: WatchConfig) {
        etLanUrl.setText(config.lanUrl)
        selectedRemoteMode = config.remoteMode
        etRelayPairingLink.setText(config.relayPairingLink)
        etRelayWebAppUrl.setText(config.relayWebAppUrl)
        etPublicUrl.setText(config.publicUrl)
        etHomeWifiSsids.setText(config.homeWifiSsids)
        etDaemonPassword.setText(config.daemonPassword)
        etLanTimeoutMs.setText(config.lanProbeTimeoutMs.toString())

        selectedPreference = config.routePreference
        renderRemoteModeSegments()
        renderRelayPreview()
        appThemeGroup.check(
            when (config.appThemeMode) {
                AppThemeMode.SYSTEM -> R.id.appThemeSystem
                AppThemeMode.DARK -> R.id.appThemeDark
                AppThemeMode.LIGHT -> R.id.appThemeLight
            }
        )

        swBackgroundMonitor.isChecked = config.backgroundMonitorEnabled
        swNotifyPermission.isChecked = config.notifyOnPermission
        swNotifyQuestion.isChecked = config.notifyOnQuestion
        swNotifyFailed.isChecked = config.notifyOnFailed
        swNotifyCompleted.isChecked = config.notifyOnCompleted
        swForceDarkChrome.isChecked = config.forceDarkWebChrome
    }

    private fun setupActions() {
        btnBack.setOnClickListener {
            finish()
        }

        appThemeGroup.setOnCheckedChangeListener { _, checkedId ->
            val mode = when (checkedId) {
                R.id.appThemeSystem -> AppThemeMode.SYSTEM
                R.id.appThemeDark -> AppThemeMode.DARK
                R.id.appThemeLight -> AppThemeMode.LIGHT
                else -> return@setOnCheckedChangeListener
            }
            val config = coordinator.config.value
            if (config.appThemeMode != mode) coordinator.saveConfig(config.copy(appThemeMode = mode))
        }

        btnTogglePassword.setOnClickListener {
            passwordVisible = !passwordVisible
            val cursorPos = etDaemonPassword.selectionEnd.coerceAtLeast(0)
            etDaemonPassword.inputType = if (passwordVisible) {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD
            } else {
                InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            }
            etDaemonPassword.setSelection(cursorPos.coerceAtMost(etDaemonPassword.text.length))
            btnTogglePassword.setImageResource(
                if (passwordVisible) R.drawable.ic_eye_off else R.drawable.ic_eye
            )
        }

        segRemoteRelay.setOnClickListener {
            selectedRemoteMode = RemoteMode.RELAY
            renderRemoteModeSegments()
        }
        segRemoteCustom.setOnClickListener {
            selectedRemoteMode = RemoteMode.CUSTOM_URL
            renderRemoteModeSegments()
        }
        etRelayPairingLink.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {}
            override fun afterTextChanged(s: Editable?) {
                renderRelayPreview()
            }
        })

        segAuto.setOnClickListener {
            selectedPreference = RoutePreference.AUTO
            renderPreferenceSegments()
        }
        segForceLan.setOnClickListener {
            selectedPreference = RoutePreference.FORCE_LAN
            renderPreferenceSegments()
        }
        segForcePublic.setOnClickListener {
            selectedPreference = RoutePreference.FORCE_PUBLIC
            renderPreferenceSegments()
        }

        btnTestRoutes.setOnClickListener {
            runRouteTest()
        }

        btnNotificationPermission.setOnClickListener {
            handleNotificationPermissionAction()
        }

        btnBatteryOptimization.setOnClickListener {
            openBatteryOptimizationSettings()
        }

        btnSaveConfig.setOnClickListener {
            saveConfiguration()
        }
    }

    private fun renderRemoteModeSegments() {
        val activeColor = ContextCompat.getColor(this, R.color.ink_primary)
        val inactiveColor = ContextCompat.getColor(this, R.color.ink_secondary)
        val isRelay = selectedRemoteMode == RemoteMode.RELAY

        segRemoteRelay.setBackgroundResource(if (isRelay) R.drawable.bg_segment_active else R.drawable.bg_segment_inactive)
        segRemoteRelay.setTextColor(if (isRelay) activeColor else inactiveColor)
        segRemoteCustom.setBackgroundResource(if (!isRelay) R.drawable.bg_segment_active else R.drawable.bg_segment_inactive)
        segRemoteCustom.setTextColor(if (!isRelay) activeColor else inactiveColor)

        layoutRelayConfig.visibility = if (isRelay) View.VISIBLE else View.GONE
        layoutCustomPublicConfig.visibility = if (isRelay) View.GONE else View.VISIBLE
    }

    private fun renderRelayPreview() {
        val raw = etRelayPairingLink.text.toString().trim()
        if (raw.isEmpty()) {
            tvRelayParsedPreview.visibility = View.GONE
            return
        }
        val result = parseRelayPairingResult(raw)
        tvRelayParsedPreview.visibility = View.VISIBLE
        result.onSuccess { offer ->
            val sec = if (offer.minimumSecurityMode == "protected") "E2EE protected" else "E2EE"
            tvRelayParsedPreview.text = getString(R.string.relay_preview_valid, offer.serverId, offer.relayEndpoint, sec)
            tvRelayParsedPreview.setTextColor(ContextCompat.getColor(this, R.color.status_success))
        }.onFailure { err ->
            tvRelayParsedPreview.text = getString(R.string.relay_preview_invalid, err.message ?: "格式无效")
            tvRelayParsedPreview.setTextColor(ContextCompat.getColor(this, R.color.status_danger))
        }
    }

    private fun renderPreferenceSegments() {
        val activeColor = ContextCompat.getColor(this, R.color.ink_primary)
        val inactiveColor = ContextCompat.getColor(this, R.color.ink_secondary)

        fun styleSegment(view: TextView, active: Boolean) {
            view.setBackgroundResource(
                if (active) R.drawable.bg_segment_active else R.drawable.bg_segment_inactive
            )
            view.setTextColor(if (active) activeColor else inactiveColor)
        }

        styleSegment(segAuto, selectedPreference == RoutePreference.AUTO)
        styleSegment(segForceLan, selectedPreference == RoutePreference.FORCE_LAN)
        styleSegment(segForcePublic, selectedPreference == RoutePreference.FORCE_PUBLIC)
    }

    private fun observeMonitorStatus() {
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                coordinator.monitorStatus.collect { status ->
                    renderMonitorStatus(status)
                }
            }
        }
    }

    private fun renderMonitorStatus(status: MonitorStatus) {
        val (labelRes, colorRes) = when (status.state) {
            MonitorConnectionState.CONNECTED -> R.string.state_connected to R.color.status_success
            MonitorConnectionState.CONNECTING -> R.string.state_connecting to R.color.accent_lan
            MonitorConnectionState.AUTH_FAILED -> R.string.state_auth_failed to R.color.status_danger
            MonitorConnectionState.DISCONNECTED -> R.string.state_disconnected to R.color.status_danger
            MonitorConnectionState.STOPPED -> R.string.state_stopped to R.color.ink_muted
        }
        tvMonitorState.setText(labelRes)
        tvMonitorState.setTextColor(ContextCompat.getColor(this, colorRes))

        val error = status.lastError
        if (!error.isNullOrBlank()) {
            tvMonitorLastError.text = error
            tvMonitorLastError.visibility = View.VISIBLE
        } else {
            tvMonitorLastError.visibility = View.GONE
        }
    }

    private fun buildDraftOrError(): Pair<WatchConfig?, String?> {
        val lanUrl = etLanUrl.text.toString().trim()
        val publicUrl = etPublicUrl.text.toString().trim()
        val relayPairingLink = etRelayPairingLink.text.toString().trim()
        val relayWebAppUrl = etRelayWebAppUrl.text.toString().trim().ifBlank { "https://app.paseo.sh" }

        if (lanUrl.isNotEmpty() && !isHttpUrl(lanUrl)) {
            return null to getString(R.string.error_invalid_url)
        }
        if (selectedRemoteMode == RemoteMode.RELAY) {
            if (!isHttpUrl(relayWebAppUrl)) {
                return null to getString(R.string.error_invalid_url)
            }
            if (relayPairingLink.isNotEmpty()) {
                val parsed = parseRelayPairingResult(relayPairingLink)
                if (parsed.isFailure) {
                    return null to (parsed.exceptionOrNull()?.message ?: getString(R.string.error_invalid_relay_link))
                }
            }
            if (lanUrl.isEmpty() && relayPairingLink.isEmpty()) {
                return null to getString(R.string.error_no_url)
            }
        } else {
            if (lanUrl.isEmpty() && publicUrl.isEmpty()) {
                return null to getString(R.string.error_no_url)
            }
            if (publicUrl.isNotEmpty() && !isHttpUrl(publicUrl)) {
                return null to getString(R.string.error_invalid_url)
            }
        }

        val timeoutText = etLanTimeoutMs.text.toString().trim()
        val timeout = timeoutText.toIntOrNull()
        if (timeout == null || timeout < 300 || timeout > 15_000) {
            return null to getString(R.string.error_invalid_timeout)
        }

        val draft = coordinator.config.value.copy(
            lanUrl = lanUrl,
            remoteMode = selectedRemoteMode,
            relayPairingLink = relayPairingLink,
            relayWebAppUrl = relayWebAppUrl,
            publicUrl = publicUrl,
            homeWifiSsids = etHomeWifiSsids.text.toString().trim(),
            daemonPassword = etDaemonPassword.text.toString(),
            routePreference = selectedPreference,
            lanProbeTimeoutMs = timeout,
            backgroundMonitorEnabled = swBackgroundMonitor.isChecked,
            notifyOnCompleted = swNotifyCompleted.isChecked,
            notifyOnQuestion = swNotifyQuestion.isChecked,
            notifyOnPermission = swNotifyPermission.isChecked,
            notifyOnFailed = swNotifyFailed.isChecked,
            forceDarkWebChrome = swForceDarkChrome.isChecked
        )
        return draft to null
    }

    private fun isHttpUrl(url: String): Boolean {
        val lower = url.lowercase()
        return lower.startsWith("http://") || lower.startsWith("https://")
    }

    private fun runRouteTest() {
        if (testingRoutes) return
        val (draft, error) = buildDraftOrError()
        if (draft == null) {
            showSaveFeedback(error ?: getString(R.string.error_invalid_url), isError = true)
            return
        }

        hideSaveFeedback()
        setTestingUi(true)

        lifecycleScope.launch {
            try {
                val report = coordinator.testRoutes(draft)
                renderProbeReport(report)
            } catch (t: Throwable) {
                showSaveFeedback(t.message ?: "连通性测试失败", isError = true)
            } finally {
                setTestingUi(false)
            }
        }
    }

    private fun setTestingUi(testing: Boolean) {
        testingRoutes = testing
        btnTestRoutes.isEnabled = !testing
        ivTestRoutesIcon.visibility = if (testing) View.GONE else View.VISIBLE
        pbTestRoutes.visibility = if (testing) View.VISIBLE else View.GONE
        tvTestRoutesLabel.setText(
            if (testing) R.string.action_testing_routes else R.string.action_test_routes
        )
    }

    private fun renderProbeReport(report: RouteProbeReport) {
        probeReportBox.visibility = View.VISIBLE

        if (report.lanReachable) {
            val ms = report.lanLatencyMs?.let { "${it}ms" } ?: "-"
            tvProbeLan.text = "局域网：可达 ($ms)"
            tvProbeLan.setTextColor(ContextCompat.getColor(this, R.color.status_success))
        } else {
            val err = report.lanError?.takeIf { it.isNotBlank() } ?: "不可达"
            tvProbeLan.text = "局域网：不可达（$err）"
            tvProbeLan.setTextColor(ContextCompat.getColor(this, R.color.status_danger))
        }

        val remoteLabel = if (selectedRemoteMode == RemoteMode.RELAY) "官方 Relay" else "公网"
        if (report.publicReachable) {
            val ms = report.publicLatencyMs?.let { "${it}ms" } ?: "-"
            tvProbePublic.text = "$remoteLabel：可达 ($ms)"
            tvProbePublic.setTextColor(ContextCompat.getColor(this, R.color.status_success))
        } else {
            val err = report.publicError?.takeIf { it.isNotBlank() } ?: "不可达"
            tvProbePublic.text = "$remoteLabel：不可达（$err）"
            tvProbePublic.setTextColor(ContextCompat.getColor(this, R.color.status_danger))
        }

        val recLabel = when (report.recommended.kind) {
            RouteKind.LAN -> "LAN"
            RouteKind.RELAY -> "Relay"
            RouteKind.PUBLIC -> "公网"
            RouteKind.NONE -> "无可用线路"
        }
        val reasonSuffix = report.recommended.reason.takeIf { it.isNotBlank() }?.let { " — $it" } ?: ""
        tvProbeRecommended.text = "推荐线路：$recLabel$reasonSuffix"
        tvProbeRecommended.setTextColor(
            ContextCompat.getColor(
                this,
                when (report.recommended.kind) {
                    RouteKind.LAN -> R.color.accent_lan
                    RouteKind.RELAY, RouteKind.PUBLIC -> R.color.accent_public
                    RouteKind.NONE -> R.color.status_danger
                }
            )
        )
    }

    private fun saveConfiguration() {
        val (draft, error) = buildDraftOrError()
        if (draft == null) {
            showSaveFeedback(error ?: getString(R.string.error_invalid_url), isError = true)
            return
        }

        coordinator.saveConfig(draft)
        if (draft.backgroundMonitorEnabled) {
            coordinator.startBackgroundMonitor()
        } else {
            coordinator.stopBackgroundMonitor()
        }
        lifecycleScope.launch {
            coordinator.refreshRoute(forceReprobe = true)
        }
        showSaveFeedback(getString(R.string.msg_config_saved), isError = false)
    }

    private fun showSaveFeedback(message: String, isError: Boolean) {
        tvSaveFeedback.text = message
        tvSaveFeedback.setTextColor(
            ContextCompat.getColor(
                this,
                if (isError) R.color.status_danger else R.color.status_success
            )
        )
        tvSaveFeedback.visibility = View.VISIBLE
    }

    private fun hideSaveFeedback() {
        tvSaveFeedback.visibility = View.GONE
    }

    private fun refreshSystemPermissionStatuses() {
        val notifGranted = isNotificationPermissionGranted()
        tvNotificationPermStatus.setText(
            if (notifGranted) R.string.msg_notif_granted else R.string.msg_notif_denied
        )
        tvNotificationPermStatus.setTextColor(
            ContextCompat.getColor(
                this,
                if (notifGranted) R.color.status_success else R.color.status_danger
            )
        )

        val powerManager = ContextCompat.getSystemService(this, PowerManager::class.java)
        val ignoringBattery = powerManager?.isIgnoringBatteryOptimizations(packageName) == true
        tvBatteryOptStatus.text = if (ignoringBattery) {
            getString(R.string.msg_battery_already_ignored)
        } else {
            "未豁免"
        }
        tvBatteryOptStatus.setTextColor(
            ContextCompat.getColor(
                this,
                if (ignoringBattery) R.color.status_success else R.color.ink_secondary
            )
        )
    }

    private fun isNotificationPermissionGranted(): Boolean {
        val systemEnabled = NotificationManagerCompat.from(this).areNotificationsEnabled()
        if (!systemEnabled) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            return ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
        }
        return true
    }

    private fun handleNotificationPermissionAction() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.POST_NOTIFICATIONS
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            requestNotificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        try {
            val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            }
            startActivity(intent)
        } catch (_: Throwable) {
            val fallback = Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.fromParts("package", packageName, null)
            )
            startActivity(fallback)
        }
    }

    @SuppressLint("BatteryLife")
    private fun openBatteryOptimizationSettings() {
        try {
            val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS).apply {
                data = Uri.parse("package:$packageName")
            }
            startActivity(intent)
        } catch (_: Throwable) {
            try {
                startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
            } catch (_: Throwable) {
                val fallback = Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.fromParts("package", packageName, null)
                )
                startActivity(fallback)
            }
        }
    }
}
