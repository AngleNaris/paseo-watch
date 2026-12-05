package com.paseowatch.ui

import android.content.res.Configuration
import android.os.Build
import android.webkit.WebView
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature

/**
 * Applies minimal dark scrollbar and KFL zero-focus-outline styling inside WebView
 * when enabled, without overriding Paseo or FanFrame theme color variables.
 */
object ThemeBridge {

    private const val STYLE_ELEMENT_ID = "paseo-watch-chrome-bridge"

    private const val INJECT_JS = """
        (function() {
            var id = '$STYLE_ELEMENT_ID';
            var existing = document.getElementById(id);
            if (existing) return;
            var style = document.createElement('style');
            style.id = id;
            style.textContent = [
                '*:focus, *:focus-visible { outline: none !important; }',
                '::-webkit-scrollbar { width: 6px; height: 6px; }',
                '::-webkit-scrollbar-track { background: transparent; }',
                '::-webkit-scrollbar-thumb { background: rgba(148, 158, 174, 0.28); border-radius: 2px; }'
            ].join('\n');
            (document.head || document.documentElement).appendChild(style);
        })();
    """

    private const val REMOVE_JS = """
        (function() {
            var existing = document.getElementById('$STYLE_ELEMENT_ID');
            if (existing && existing.parentNode) {
                existing.parentNode.removeChild(existing);
            }
        })();
    """

    fun configureWebSettings(webView: WebView, enableDarkChrome: Boolean) {
        val settings = webView.settings
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            settings.isAlgorithmicDarkeningAllowed = false
        } else if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
        }
        applyIfNeeded(webView, enableDarkChrome)
    }

    fun applyIfNeeded(webView: WebView, enableDarkChrome: Boolean) {
        val nightMode = webView.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
        val script = if (enableDarkChrome && nightMode == Configuration.UI_MODE_NIGHT_YES) INJECT_JS else REMOVE_JS
        webView.evaluateJavascript(script, null)
    }
}
