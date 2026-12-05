# WebView bridge methods can be called by name from Paseo.
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
