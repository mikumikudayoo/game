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
| `bun run validate:campaign` | Checks levels with `tools campaign`: structure, quiet run, introduction order, an expert win and an idle loss. The validator also records a casual run. Options `--from N --to M --jobs J` (defaults 1, 1000, 4). Exits 1 if any level fails. |
| `bun run bench -- --quick` | Simulation, snapshot, hash, generation and load timings. See below. |
| `bun run e2e` | Builds the client and drives it in Chromium. See below. |
| `bun run android:sync` | Builds, then runs `cap sync android`. |
| `bun run android:apk` | Runs `android:sync`, then `gradlew assembleDebug` in `android/`. |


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

See [Android build and device test](ANDROID-BUILD.md) for SDK packages, APK signing and emulator commands. The APK includes the entire web client. The reproducible Gradle wrapper targets Android API 37 and supports devices from API 26.

## Release qualification and recordings

A commit on the development branch with `[validate campaign]` in its message starts ten interleaved qualification jobs. Each runs structure, quiet simulation, introduction order, expert, casual and idle checks. Download every JSONL report before updating recorded pars. See [Campaign qualification](CAMPAIGN-QUALIFICATION.md).

Tags matching `v*-preview.*` run the playable development release workflow. It builds the production web ZIP, builds and tests the signed debug APK on an emulator, and records eight actual game-client runs. Once those jobs succeed, it uploads the builds, individual MP4 files, screenshots, replay data and checksums to a GitHub prerelease. Each job uses the source tree at the tag. See [Spectator and recording](SPECTATOR.md).
