#!/usr/bin/env bash
# Run against a dedicated Android test device. Invoke from the repository root.
set -euo pipefail

app=android/app/build/outputs/apk/debug/app-debug.apk
tests=android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
report=android/device-test-results
package=app.entropy.game
method=app.entropy.game.LaunchTest#startCampaignShift
mkdir -p "$report"
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT

adb shell svc wifi disable
adb shell svc data disable
adb install -r -t "$app"
adb install -r -t "$tests"
adb shell am instrument -w -r -e class "$method" \
  "$package.test/androidx.test.runner.AndroidJUnitRunner" | tr -d '\r' | tee "$report/instrumentation.txt"

# ADB can return success even when AndroidJUnitRunner reports a failed or empty run.
grep -Fxq 'INSTRUMENTATION_STATUS: class=app.entropy.game.LaunchTest' "$report/instrumentation.txt"
grep -Fxq 'INSTRUMENTATION_STATUS: test=startCampaignShift' "$report/instrumentation.txt"
grep -Fxq 'OK (1 test)' "$report/instrumentation.txt"
grep -Fxq 'INSTRUMENTATION_CODE: -1' "$report/instrumentation.txt"

installed=$(adb shell pm path "$package" | tr -d '\r')
if [[ "$installed" != package:/*/base.apk || "$installed" == *$'\n'* ]]; then
  echo "Unexpected installed APK path: $installed" >&2
  exit 1
fi
if ! adb pull "${installed#package:}" "$scratch/ENTROPY-development.apk"; then
  adb exec-out run-as "$package" cat "${installed#package:}" > "$scratch/ENTROPY-development.apk"
fi
cmp "$scratch/ENTROPY-development.apk" "$app"
(cd "$scratch" && sha256sum ENTROPY-development.apk) | tee "$report/installed-apk-sha256.txt"
