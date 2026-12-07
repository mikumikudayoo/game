# ENTROPY · Everything Is Down

A 2D, real-time strategy game about keeping a city connected when its phones, power grid and datacenters start failing together. The campaign starts with one telephone exchange and spans 1,000 shifts. Everything on the map is part of the same fictional simulation.

## Play

- **Android.** Download the development APK from [Releases](https://github.com/mikumikudayoo/game/releases) and open it on Android 8 or later. The game and its assets are bundled in the APK. Android will ask you to allow installation from the app that opened the file.
- **Browser.** Serve the contents of the web build ZIP from an HTTPS static host. Open the site, select **Campaign**, then **Continue · 1** to start the first shift. After the first complete load, single-player works offline.
- **iPhone and iPad.** Open the HTTPS site in Safari, tap **Share → Add to Home Screen**, then launch from the new icon. Landscape gives the map more room.
- **Multiplayer.** Connect to the same ENTROPY server in **Settings → Server address** and share a room code. The server and its deployment instructions are in [Multiplayer](docs/MULTIPLAYER.md).

Tap a broken line, or tap its incident in the feed. The radial menu shows the repairs that component supports. You can pan across the map and pinch to zoom. The question mark in the component panel explains the selected site. Campaign shifts introduce the systems through play.

## Run from source

Use Bun 1.4.5. Building the Android wrapper also requires Node 24, JDK 21 and the Android SDK.

```sh
bun install --frozen-lockfile
bun run build
bun run preview
```

Open the URL printed by the preview server. For development with live reload, use `bun run dev`.

[Development and checks](docs/DEVELOPING.md) · [Android build](docs/ANDROID-BUILD.md) · [Adding campaigns and levels](docs/CAMPAIGNS.md) · [Release readiness](docs/RELEASE.md)
