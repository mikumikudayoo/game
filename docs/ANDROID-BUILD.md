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

With a dedicated emulator running, disable Wi-Fi and mobile data on the emulator, then run the device test. The test launches the activity, checks that the WebView serves its bundled HTTPS origin, selects the campaign, starts a shift, and waits for its clock to advance. Re-enable networking afterward if needed. Android test reports are under `android/app/build/reports/androidTests/connected/`.

```sh
adb shell svc wifi disable
adb shell svc data disable
(cd android && ./gradlew :app:connectedDebugAndroidTest)
adb shell svc wifi enable
adb shell svc data enable
```

The Android workflow performs this test on an Android 15 x86-64 emulator after uploading the signed development artifact. The APK is suitable for sideloading. Distribution through Google Play needs a publisher-managed signing key and a separately versioned release build.
