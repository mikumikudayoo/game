# Campaigns and community maps

The built-in campaign currently spans 1,000 shifts. Scores, stars and wins use IDs such as `main:0042`. A separate campaign uses a different prefix. Never reuse an ID for an unrelated shift. The generator version identifies the deterministic recipe. The content version identifies revisions to the scenario. Replay fingerprints include the full definition.

## Extend the main campaign

Append a contiguous chapter to `CHAPTERS` in `packages/procgen/src/chapters.ts`. For example, give chapter 13 a range starting at 1001, its own title, region count, difficulty range and introduction table. The manifest takes its count from the final chapter. Use `HANDCRAFTED` in `manifest.ts` for specific maps and `ScenarioBuilder` in the content package to design them. Leave existing chapter ranges and stable IDs in place. New mechanics need a registry entry, simulation and recovery behavior, a lesson and contextual help. See [Onboarding](ONBOARDING.md).

Validate with `bun run validate:campaign --from 1001 --to 1010 --report new-chapter.jsonl` and inspect idle, casual and expert outcomes before shipping. Run the full campaign again after changes to shared mechanics. `packages/procgen/src/expansion.test.ts` exercises append-only unlocks, migration, separate campaign progress and actual level 1001 generation.

## Author a separate campaign pack

A pack can be played offline, has its own namespace and does not replace the main campaign. Use these commands at the repository root.

```sh
bun run tools generate 1 --out work
bun run tools edit work/main-0001.json --set /events/0/t 12 --out work/main-0001.json
bun run tools preview work/main-0001.json --out work/map.svg
bun run tools validate work/main-0001.json
bun run tools bot work/main-0001.json
bun run tools export work/main-0001.json --id night-shift --name "Night Shift" --version 1 --out work/night.json
bun run tools import work/night.json
```

In **Modes → Community packs**, choose the JSON file. The client checks the schema, simulation references and quiet-run health in a worker, stores the checked definitions on this device, and lists playable shifts. Increasing the pack version updates the collection while preserving progress keys. Keep each level's local ID unchanged between versions. Levels from this example use `pack-night-shift:0001`. The gallery supports multi-level packs with up to 200 entries and a 4 MiB file limit. You can export a range with `bun run tools export 1-5 --id night-shift --out work/night.json`.

Use an SVG preview to inspect topology, the bot command for full-length outcomes and the game client to assess readability, touch hit targets and pacing. Quiet validation alone cannot prove a shift is winnable.
