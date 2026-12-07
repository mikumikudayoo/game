# ENTROPY release readiness

## Baseline

The remote head of `ccr-b4efe1b5-vzhqqa` was verified as `173a3150ec1e0c7c4bd8a6a8d72a454650d4dca3`. Development continues on `codex/entropy-release`. The baseline GitHub Actions [run 47835543544](https://github.com/mikumikudayoo/game/actions/runs/47835543544) passed its check and browser jobs and retained zero build artifacts.

A fresh Bun 1.4.5 frozen install and typecheck completed on Linux. All 80 baseline tests passed (4,528 assertions), followed by eight real browser checks including an offline repair. The production client produced eight precache assets totaling 675 KiB, plus its service worker and source maps. The baseline download is named `entropy-173a315-development.zip`.

## Verification checklist

- [x] Resolve upstream SHA and create an independent branch.
- [x] Install frozen dependencies, typecheck the baseline, build and serve the baseline web client.
- [ ] Build and inspect Android APK, install and launch where a device is available.
- [x] Verify cached single-player in a browser with network disconnected.
- [ ] Validate campaign structure, quiet health, introduction order, expert, casual and idle outcomes.
- [ ] Verify finale feasibility, daily and weekly tuning.
- [x] Verify meaningful failure states, modifiers and deterministic replays.
- [x] Test concurrent multiplayer clients, conflict handling and reconnect.
- [ ] Test save migrations, campaign expansion and level pack import.
- [x] Inspect mobile UI, contextual help and equipped cosmetics.
- [ ] Record eight real spectator runs and capture their outcomes.
- [ ] Verify final typecheck, unit/integration tests, benchmark, production builds and CI.
- [ ] Deliver the branch, build artifacts and qualification results.

## Campaign qualification

The incumbent controller lost the original finale around 262 seconds. The updated finale connects SCADA plants to the control network and arms the dawn restoration objective after the final trip. Qualification records the result of all three reference controllers on every shipped level. Each CI shard retains its per-level JSONL so an individual loss can be examined and reproduced.

The first distributed run at `35b7679` checked 1,000 unique levels. It found 968 passing, 11 idle wins and 21 expert losses. Casual won 911. After retuning those 32 levels, the level 933 contract now requires restoring a named line. Qualification runs again on the updated definitions. [First per-level results](https://github.com/mikumikudayoo/game/actions/runs/47857627289)


## Development artifacts and tests

The initial APK is `ENTROPY-173a315-development.apk`, 5,279,543 bytes, SHA-256 `86d87c3ed877b7921682925b72b1c69cab1b3c2a7412429d429f13d346c4f6be`. Signature verification passed. AAPT identified package `app.entropy.game`, launcher `.MainActivity`, minimum API 26 and target API 37. A later independently built checkpoint at `6f15d8e` packaged byte-identical web assets from its production build. [Hosted Android build](https://github.com/mikumikudayoo/game/actions/runs/47859901689)

Desktop and 844×390 Chromium clients played the same authoritative shift. A guest disconnected, rejoined the running simulation and matched its next state hash. Concurrent repair clicks dispatched one crew. A third client spectated the shared result. The multiplayer test suite also exercises eight seats, the ninth-player boundary, readiness, pings and verified seeded races. [Multiplayer](MULTIPLAYER.md)

Six new diagnostics and their recovery paths have live simulation regressions. Thirty-two built-in modifiers have behavioral coverage, including client-side visibility effects. The 844×390 touch test dispatches two crews, wins the first shift, spends earned currency, equips a cosmetic and verifies the board's pixels and replay hash. These checks measure outcomes and presentation. Human enjoyment and physical-device ergonomics require player feedback.

The second full run at `70fa813` produced 1,000 expert wins and four idle wins. Working automatic transfer kept services online in those four shifts. Their revised objectives now require recovery of the main grid after backup takes the load. The 75 maps spanning the computing and load-balancing introductions were also tested independently after gating health-checked spreading. All 75 passed and the casual controller won 67. [Second full run](https://github.com/mikumikudayoo/game/actions/runs/47860778728)
