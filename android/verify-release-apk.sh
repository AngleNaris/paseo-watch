#!/bin/sh
set -eu

apk=$1
version=$2
tools="${ANDROID_HOME:?Android SDK path is required}/build-tools/35.0.0"

test "${apk##*/}" = "paseo-watch-v${version}-android.apk"
"$tools/zipalign" -c -P 16 4 "$apk"
"$tools/apksigner" verify --verbose --print-certs "$apk"

badging=$("$tools/aapt" dump badging "$apk")
package=$(printf '%s\n' "$badging" | grep '^package:')
label=$(printf '%s\n' "$badging" | grep '^application-label:')
printf '%s\n' "$package" "$label"
case "$package" in
    "package: name='com.paseowatch' versionCode="*" versionName='$version' "*) ;;
    *) exit 1 ;;
esac
manifest=$("$tools/aapt" dump xmltree "$apk" AndroidManifest.xml)
if printf '%s\n' "$badging" | grep -Ei '^(application-debuggable|application-label[^:]*:.*debug|launchable-activity:.*label=.*debug)' ||
   printf '%s\n' "$manifest" | grep -Ei 'android:(debuggable|testOnly).*0xffffffff'; then
    exit 1
fi
