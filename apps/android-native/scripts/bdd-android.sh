#!/usr/bin/env bash
# The Android BDD run (docs/testing/bdd.md, sections 8 and 12), called by .github/workflows/bdd.yml inside the emulator runner,
# from apps/android-native, after the app and its tests are built (the generated scenarios in app/build/generated/bdd).
#
#   1. the scenarios: connectedDebugAndroidTest for package com.notivelo.app.bdd.gen, APKs left installed so the runtime's files
#      (skips.tsv, flaky.txt, shots/ in the app's external files, bdd-out/android) can be pulled;
#   2. the JUnit XML of the instrumentation runner and those files into $BDD_OUT/android;
#   3. with UI_SUITES=true, the rest of the emulator UI tests (everything outside com.notivelo.app.bdd); a failure there is written
#      to $BDD_OUT/android/ui-suite-failed.txt (the summary counts it as a failure).
#
# Exits 0 when the scenarios ran, whatever they gave: only the summary job decides pass or fail. Non-zero only when there are no
# results at all (a build or emulator problem), so the job marks a setup failure.
set -u
cd "$(dirname "$0")/.."
OUT="${BDD_OUT:-$PWD/../../bdd-out}/android"
LOGS="ui-test-out"
mkdir -p "$OUT" "$LOGS"
VER=$(sed -n 's/^rustlsPlatformVerifierVersion=//p' ../../target/android/NotiveloCore/gradle.properties)
PKG=com.notivelo.app.native.debug
DEVICE_OUT=/sdcard/Android/data/$PKG/files/bdd-out/android

# A slow software-rendered emulator can raise 'System UI isn't responding' over the app: hide such dialogs.
adb shell settings put global hide_error_dialogs 1 || true
adb shell settings put secure anr_show_background 0 || true
adb logcat -c || true
# A cached AVD may still hold an app signed with another runner's debug key (APKs are left installed below).
adb uninstall $PKG >/dev/null 2>&1 || true
adb uninstall $PKG.test >/dev/null 2>&1 || true

start=$(date +%s)
./gradlew --no-daemon --console=plain -PrustlsPlatformVerifierVersion="$VER" \
  -Pandroid.injected.androidTest.leaveApksInstalledAfterRun=true \
  -Pandroid.testInstrumentationRunnerArguments.package=com.notivelo.app.bdd.gen \
  connectedDebugAndroidTest
bdd_status=$?
echo "BDD scenarios: gradle exit $bdd_status after $(( $(date +%s) - start )) s"

found=0
while IFS= read -r -d '' f; do
  # The runner names them after the device ("TEST-emulator-5554 - 14-_app-.xml").
  cp "$f" "$OUT/junit-$(basename "$f" | tr ' ' '_')"
  found=1
done < <(find app/build/outputs/androidTest-results/connected -name 'TEST-*.xml' -print0 2>/dev/null)
adb pull "$DEVICE_OUT/." "$OUT/" >/dev/null 2>&1 || echo "no runtime files on the device ($DEVICE_OUT)"
adb logcat -d > "$LOGS/logcat-bdd.txt" || true
ls -la "$OUT" || true
adb uninstall $PKG >/dev/null 2>&1 || true
adb uninstall $PKG.test >/dev/null 2>&1 || true

if [ "${UI_SUITES:-false}" = "true" ]; then
  adb shell mkdir -p /sdcard/Download/nv-shots || true
  ./gradlew --no-daemon --console=plain -PrustlsPlatformVerifierVersion="$VER" \
    -Pandroid.testInstrumentationRunnerArguments.notPackage=com.notivelo.app.bdd \
    connectedDebugAndroidTest \
    || echo "The emulator UI tests failed (see the android job log)" > "$OUT/ui-suite-failed.txt"
  adb pull /sdcard/Download/nv-shots "$LOGS/screenshots" || true
fi

if [ "$found" = 0 ]; then
  echo "No JUnit results from the BDD run (gradle exit $bdd_status)"
  exit 1
fi
exit 0
