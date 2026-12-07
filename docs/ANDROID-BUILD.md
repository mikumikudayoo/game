# ENTROPY on Android

## Play the development APK

Download the APK from the release-readiness report or from the Android development build workflow's `entropy-development-apk` artifact. Extract the ZIP if downloading a workflow artifact. Open the APK on Android 8.0 (API 26) or later and approve installation for the app you used to open it. Choose **Campaign → Continue · 1** to play. The game packages the single-player client and campaign locally. A multiplayer room requires a reachable server.

With a connected test device, these commands install the development build and start the game.

```sh
adb install -r app-debug.apk
adb shell am start -W -n app.entropy.game/.MainActivity
```

Development builds use a debug signing certificate. Android can update an installed copy in place when the signing certificates match. CI creates its own debug key on each clean runner. Export your save in Settings before changing to a build signed with another key.

## Build from a clean checkout

Use JDK 21, Node.js 24+, Bun 1.4.5 and Android SDK Command-line Tools. Set `JAVA_HOME` and `ANDROID_HOME` to the installed toolchains. Include the SDK's `platform-tools` and `cmdline-tools/latest/bin` on your path.

```sh
sdkmanager --licenses
sdkmanager 'platform-tools' 'platforms;android-37.0' 'build-tools;36.0.0' 'build-tools;37.0.0'
bun install --frozen-lockfile
bun run android:apk
```

The Android Gradle Plugin selects build-tools 36.0.0 by default. The checks below use 37.0.0. Gradle downloads the checksum-pinned wrapper distribution automatically. The web assets must be synchronized after a client or engine change. The `android:apk` command includes that step.

```sh
APK=android/app/build/outputs/apk/debug/app-debug.apk
"$ANDROID_HOME/build-tools/37.0.0/apksigner" verify --verbose --print-certs "$APK"
"$ANDROID_HOME/build-tools/37.0.0/aapt" dump badging "$APK"
sha256sum "$APK"
```

## Test the installed game

With a dedicated emulator running, build the instrumentation APK before starting the test. The script installs the exact app and test APKs, disables Wi-Fi and mobile data, enters a campaign shift and verifies that its clock advances. It reads back the installed application's base APK after the test and compares it to the build. The transcript and installed digest are under `android/device-test-results/`. Re-enable networking afterward if needed.

```sh
(cd android && ./gradlew :app:assembleDebugAndroidTest)
./android/test-installed-apk.sh
adb shell svc wifi enable
adb shell svc data enable
```

The Android workflow performs this test on an Android 15 x86-64 emulator after uploading the signed development artifact. The APK is suitable for sideloading. Distribution through Google Play needs a publisher-managed signing key and a separately versioned release build.

## Verified development builds

| Source | Verification |
| --- | --- |
| `173a3150` | Clean frozen Bun install, production web bundle, Capacitor sync, and Gradle build with 62 executed tasks. Verified APK v2 signature, launcher activity, minimum API 26, target API 37, and all ten bundled web files against the production directory. |
| `6f15d8e2` | Built the updated app independently in Cloud and on GitHub Actions. The hosted Android 15 x86-64 emulator installed the APK and passed `LaunchTest.startCampaignShift` with both network interfaces disabled. One device test passed in 1m29s. [Workflow and artifacts](https://github.com/mikumikudayoo/game/actions/runs/47859901689) |

The initial checkpoint's local Android 15 emulator ran in software without KVM. Its package service was still starting when installation was attempted. The hosted run verifies the updated game in the emulator. For current releases the workflow also reads the installed APK back from Android and checks its bytes against the uploaded file. Physical-device testing remains open. See the release-readiness report for the revision and checksums of the latest build.
