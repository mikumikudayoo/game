# ENTROPY release readiness

## Baseline

The remote head of `ccr-b4efe1b5-vzhqqa` was verified as `173a3150ec1e0c7c4bd8a6a8d72a454650d4dca3`. Development continues on `codex/entropy-release`. The baseline GitHub Actions [run 47835543544](https://github.com/mikumikudayoo/game/actions/runs/47835543544) passed its check and browser jobs and retained zero build artifacts.

A fresh Bun 1.4.5 frozen install completed on Linux. The production client produced eight precache assets totaling 675 KiB, plus its service worker and source maps. The baseline download is named `entropy-173a315-development.zip`.

## Verification checklist

- [x] Resolve upstream SHA and create an independent branch.
- [x] Install frozen dependencies, typecheck the baseline, build and serve the baseline web client.
- [ ] Build and inspect Android APK, install and launch where a device is available.
- [ ] Verify cached single-player in a browser with network disconnected.
- [ ] Validate campaign structure, quiet health, introduction order, expert, casual and idle outcomes.
- [ ] Verify finale feasibility, daily and weekly tuning.
- [ ] Verify meaningful failure states, modifiers and deterministic replays.
- [ ] Test concurrent multiplayer clients, conflict handling and reconnect.
- [ ] Test save migrations, campaign expansion and level pack import.
- [ ] Inspect mobile UI, contextual help and equipped cosmetics.
- [ ] Record eight real spectator runs and capture their outcomes.
- [ ] Verify final typecheck, unit/integration tests, benchmark, production builds and CI.
- [ ] Deliver the branch, build artifacts and qualification results.

## Campaign qualification

The incumbent controller lost the original finale around 262 seconds. The updated finale connects SCADA plants to the control network and arms the dawn restoration objective after the final trip. Qualification records the result of all three reference controllers on every shipped level. Each CI shard retains its per-level JSONL so an individual loss can be examined and reproduced.

The first distributed run at `35b7679` checked 1,000 unique levels. It found 968 passing, 11 idle wins and 21 expert losses. Casual won 911. After retuning those 32 levels, the level 933 contract now requires restoring a named line. Qualification runs again on the updated definitions. [First per-level results](https://github.com/mikumikudayoo/game/actions/runs/47857627289)
