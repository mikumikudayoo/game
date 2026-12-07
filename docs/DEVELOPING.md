# Developing ENTROPY

Use Bun 1.4.5 and install dependencies with `bun install --frozen-lockfile`.

## Commands

| Command | What it does |
|---|---|
| `bun run dev` | Dev server with hot reload on http://localhost:5173 (`PORT` overrides). |
| `bun run build` | Production build into `packages/client/dist`. |
| `bun run preview` | Serves `packages/client/dist` on http://localhost:4173 (`PORT`, `HOST`). Build first. |
| `bun run server` | Starts `packages/server/src/main.ts`. |
| `bun test` | All unit tests. |
| `bun run typecheck` | `tsc -p tsconfig.json --noEmit`. |
| `bun run tools help` | Lists the level tools. `bun run tools <command> ...` runs one. |
| `bun run validate:campaign` | Checks levels with `tools campaign`: structure, quiet run, introduction order, and the reference bot must win. Options `--from N --to M --jobs J` (defaults 1, 1000, 4). Exits 1 if any level fails. |
| `bun run bench -- --quick` | Simulation, snapshot, hash, generation and load timings. See below. |
| `bun run e2e` | Builds the client and drives it in Chromium. See below. |
| `bun run android:sync` | Builds, then runs `cap sync android`. |
| `bun run android:apk` | Runs `android:sync`, then `gradlew assembleDebug` in `android/`. |

The Android scripts and `bun run server` are defined in `package.json` but were not run while writing this file.

### Tools

`bun run tools` forwards to scripts in `packages/tools/src`: `generate`, `preview`, `validate`, `bot`, `export`, `import`, `modes` (all in `levels.ts`), `tune`, `tune-modes` and `lessons`. `campaign` is the range check behind `validate:campaign`. `tune` is slow and rewrites `packages/procgen/data/main.validation.json`; run it in the background.

### Bench

`bun run bench -- [--quick] [--json out.json] [--check]`. It steps levels for a fixed amount of sim time with no actions and prints ticks per second, then snapshot, restore, `stateHash`, `generateLevel` (preview) and `loadLevel` times. Full runs use 60 s of sim time and the median of three runs; `--quick` uses fewer levels, 20 s and one run. `--check` exits 1 if level 1000 runs below 20 times real time (400 ticks per second). Numbers depend on the machine and its load.

### End-to-end

`bun run e2e [-- --no-build]` uses the Playwright version in bun.lock. Install Chromium with `bunx --no-install playwright install --with-deps chromium`, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a compatible installed Chromium executable. It serves `packages/client/dist` on a free port and checks, in order: title screen without console errors, campaign level 1 starts, the first incident shows in the feed, selecting it opens the radial menu, Repair clears the incident, Modes shows the daily card as "Not open yet" on a fresh save, a new level can be played and repaired after reloading offline, and the manual opens. Each step prints PASS or FAIL. Screenshots of failures go to a folder under the system temp directory, which the script prints.

## Where things live

- `packages/engine`: fixed-step simulation (20 Hz), registry of node types, link kinds and mechanics, actions, replays, snapshots.
- `packages/render`: canvas renderer and camera.
- `packages/content`: handcrafted scenarios, scenario builder, cosmetics, help text.
- `packages/procgen`: level generator, calibration, reference bot, campaign manifest, modes, packs.
- `packages/client`: browser, PWA and Capacitor client; screens in `src/ui`; build scripts in `scripts`.
- `packages/protocol`: save format, migrations, network messages.
- `packages/server`: multiplayer server.
- `packages/tools`: developer CLIs (`cli.ts` dispatcher, `levels.ts`, `tune.ts`, `tune-modes.ts`, `lessons.ts`).
- `packages/testkit`: `bench.ts` and `e2e.ts`.

## CI

`.github/workflows/ci.yml` runs on every push and pull request.

- `check`: `bun install --frozen-lockfile`, typecheck, `bun test`, `bun run build`, `bun run bench -- --quick --check`.
- `e2e` (after `check` passes): installs the locked dependencies and matching Chromium, then runs `bun run e2e`.

Deployment and device verification are tracked in [Release readiness](RELEASE.md).

## Android

The Android app wraps the built web client (`packages/client/dist`) in a Capacitor WebView. The project is in `android/`; the config is `capacitor.config.ts` (app id `app.entropy.game`, https scheme, no dev server URL). Orientation is not locked.

Prerequisites (versions used for the debug build):

- JDK 21.
- Node 24 or newer on `PATH`. The Capacitor 9 CLI refuses to run on older Node. Bun runs the web build; `cap` needs Node.
- Android SDK with `platform-tools`, `platforms;android-37.0` and `build-tools;37.0.0`, plus accepted licenses (`sdkmanager --licenses`). Set `ANDROID_HOME` and `ANDROID_SDK_ROOT` to the SDK directory, or write `sdk.dir=<path>` to `android/local.properties` (git-ignored).
- Capacitor 9.1.0 (`@capacitor/core`, `@capacitor/cli`, `@capacitor/android`, dev dependencies). Gradle 9.8.2 and Android Gradle Plugin 9.4.1 come from the generated wrapper. compileSdk and targetSdk are 37, minSdk 26.

Commands:

```
bun install
bun run android:apk     # builds the web client, runs cap sync, then gradlew assembleDebug
```

`bun run android:sync` only rebuilds the web client and copies it into `android/app/src/main/assets/public`.

Output: `android/app/build/outputs/apk/debug/app-debug.apk` (about 5 MB). Install it with `adb install -r <path>`.

The web assets are copied at sync time and are not committed. Run `android:sync` after any client change. The service worker is not registered inside the app (`main.ts` skips it when running natively).

Not verified: running the APK on a device or emulator. The build was done in a container with no emulator, so launch, touch input, orientation changes and save/load inside the WebView are untested. The debug APK is signed with the debug key; there is no release signing setup.
