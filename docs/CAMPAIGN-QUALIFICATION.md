# Campaign qualification

The manifest pairs stable progress IDs with a seeded layout and a content version. This revision keeps the generator’s layout seed series at version 2 and increments scenario content to version 2. Saved progress follows the level ID. A new content release can change the equipment, objectives or incident script for that ID.

## Validate a release candidate

Install dependencies with `bun install --frozen-lockfile`. Run from the repository root.

```sh
bun run validate:campaign --jobs 4 --report /tmp/campaign.jsonl
bun run tools qualify --reports /tmp/campaign.jsonl
```

The validator rebuilds each shipped level, checks structure and introduction order, runs a healthy baseline, and plays three complete simulations. An accepted level must produce an expert win and an idle loss. The casual result measures difficulty and is recorded for every level. Each JSON line gives the outcome, score, uptime, action count and failure reason for one level.

GitHub's campaign qualification workflow distributes the same command across ten interleaved shards. Download the artifacts from **one completed run on the intended revision** into an otherwise empty directory. Pass that directory to `qualify --reports` to write the actual expert uptime into each level’s star thresholds. Incomplete, failed and duplicate results stop the import before any file is replaced.

### Targeted checks

```sh
bun run tools bot 1000
bun run validate:campaign --levels 51,248,301,328,701 --jobs 2
bun run tools tune --levels 52,701 --jobs 2
bun run tools modes --keys 2026-12-07,2026-W50 --report /tmp/dated.jsonl
bun run tools tune-modes --start 2026-12-07 --days 400 --weeks 60 --jobs 2 --all
```

The dated validator checks the published layout, introduction order, selected twists, compatibility and three controller outcomes. The archive begins on Monday 7 December 2026, ISO week 50 of that year.

The tuner searches layout and intensity with validated player actions. It writes accepted variants and flags unresolved levels. Check an unresolved level's underlying problem before recalibrating it. Mode tuning retains entries only for challenges where expert wins and idle loses. Other dates remain replayable using the deterministic fallback.

## What the lessons check

A lesson can require a specific operational outcome after its first fault even when surrounding redundancy keeps the city online. Damaged towers, routers, resolvers, control rooms and cables must actually work again. A player can repair the damaged path through the normal component menu. More specialized lessons require a queue or admission policy, priority setting, workload migration, key rotation, certificate renewal, integrity scrub, or restored database majority. No action count determines a win. Suppressing the relevant operation at levels 248, 301 or 328 produces a loss even when the reference controller fixes ordinary faults.

The finale’s 300-second shift has four regions and five overlapping incident sequences. The grid restoration objective opens after the final scripted plant trip. The SCADA controller communicates with regional substations and generators over actual links on the same map, so damage to control infrastructure can force a crew dispatch. At the takeover checkpoint, those links were absent even on a healthy grid. The expert controller lost hospital service during the last act. Giving the intended controller its data path enabled recovery without lowering the hospital or uptime targets.

The reference controller reads deterministic simulation state directly. Its action budget and reaction delay model input limits. A successful run is evidence of a feasible action sequence. Human diagnosis and touch ergonomics need separate playtests.

## Reproduce the paced finale proof

```sh
bun packages/tools/src/finale-witness.ts --out /tmp/finale
bun packages/tools/src/finale-witness.ts --replay /tmp/finale/level-1000-paced.replay.json
```

The witnessed run completed all five acts with 49 component-menu commands. It allowed at least 1.25 simulated seconds between commands, maintained 97.16% service uptime, and restored grid service at 245.7 seconds. Its canonical final state hash was 1192070749 at tick 6001. The replay check independently verifies menus, timing and the engine result.
