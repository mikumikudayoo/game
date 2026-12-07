# How ENTROPY teaches

This document is for developers and designers. It describes how the player learns the game, which code does what, and what to change when a new mechanic is added.

## Principle

The first shift opens on one telephone exchange, three districts and a crew. When one line breaks, phones at that end go quiet. Selecting the line opens its inspector and places the repair command beside it. The crew moves across the board, restores the connection and returns service to the district. The second cut tests the same decision on a different line.

Where several connections join the same endpoints, tap the shared map segment. The link inspector shows the connection number and a **Next** button. Each tap brings up the next connection's readings and actions. Pressing **]** cycles the connections from the keyboard.

Later introductions give players a familiar grid and one new system to understand. Faults can propagate through earlier systems. Recovering from those consequences is part of the lesson. The campaign selection card contains the brief. **Start shift** puts the board into play immediately. Players can inspect goals or open component help while the simulation runs.

## Introduction order

### The intro map

Each chapter in `packages/procgen/src/chapters.ts` has an `intro` map from mechanic id to the level that introduces it. A mechanic is active at level `n` if its intro level is at or before `n`. `mechanicsAt(n)` returns the active set, and `introducedAt(n)` returns the mechanics introduced exactly at `n`. A level whose `introducedAt` list is not empty has kind `intro`.

Current table, from the `intro` maps:

| Chapter | Mechanic: level |
|---|---|
| 1 Party Lines | basics 1, trunks 18, cells 34 |
| 2 Packets | routing 51, web 55, dns 68, monitoring 84 |
| 3 Live Wires | power 101, storage 110, shedding 120, priority 128, backup 136, flow 146, wear 165, blackstart 178 |
| 4 Hot Aisle | compute 201, cooling 208, queues 220, memory 234, virtualization 248, cache 262, lb 276 |
| 5 Chain of Trust | certs 301, auth 314, keys 328, chain 345, time 362, satellite 380 |
| 6 Quorum | broadcast 401, consensus 415, replication 435, deadlock 455, integrity 475 |
| 7 Domino | scada 501, srlg 520 |
| 8 Regional Grid | water 620 |
| 9 Undersea | international 701 |

Chapters 10 to 12 introduce nothing. They reuse the mechanics of the chapters before them.

### Order checks

`packages/procgen/src/order.ts` has two checks. Both are exported from `@entropy/procgen`.

`checkIntroOrder(def, level, allowed = mechanicsAt(level))` returns `OrderIssue` records (`what`, `needs`) for anything in a built level that uses a system outside `allowed`. It covers the level's mechanics, node types, unit services, link kinds, events (`EVENT_MECHANICS`) and primary objectives (`OBJECTIVE_MECHANICS`). Each must belong to a mechanic listed in `def.mechanics`. A violation usually means a component that does nothing, or an incident with no explanation.

`checkIntroTable()` returns error strings. It checks that every registry mechanic has an intro level, that each `after` dependency is introduced strictly earlier, and that every chapter map names a known mechanic. It does not catch a mechanic listed in two chapters. `packages/procgen/src/order.test.ts` runs both: the table, every handcrafted level, and every ninth generated level.

## Lesson levels

### Generated intro levels

`generateLevel` in `packages/procgen/src/generate.ts` builds an intro level as a lesson. It uses the chapter’s low end for map size and difficulty, a reduced pressure setting, at least 110 seconds and full diagnosis hints by default. Previously introduced systems still operate. Players must keep service up and meet the lesson’s named objective.

Most generated lessons schedule the first fault at 10–13 seconds and repeat it near 42 percent of shift time. Near 70 percent, a familiar line can fail first, followed four seconds later by the new fault. Some mechanics need a different setup. The consensus lesson removes two members together. The certificate and key lessons start with an expiring credential or a worn key. The next three ordinary levels can draw supported events from the recently introduced mechanic.

The goal checks the resulting equipment or service state. For example:

| Level | What the shift tests |
|---|---|
| 51 | Restore the named core router after it fails. |
| 248 | Get an application running on the named spare during the original rack’s outage. |
| 301 | Renew the named certificate before its deadline. |
| 328 | Rotate the worn login key and let the rotation complete. |
| 701 | Reconnect the named undersea link even if other paths still carry traffic. |

Eight ordinary shifts also have a named field repair. Their numbers are 11, 12, 23, 29, 52, 65, 102 and 204. Delivering enough service on another route leaves that repair outstanding.

### Handcrafted lessons

`HANDCRAFTED` in `packages/procgen/src/manifest.ts` maps a level number to a scenario in `packages/content/src/scenarios/`. These levels replace the generated level:

| Level | Scenario file |
|---|---|
| 1 | `first-call.ts` |
| 150 | `brownout.ts` |
| 220 | `lessons/queues.ts` |
| 362 | `lessons/time.ts` |
| 435 | `lessons/replication.ts` |
| 455 | `lessons/deadlock.ts` |
| 850 | `datacenter.ts` |
| 1000 | `packages/procgen/src/finale.ts` |

Level 1 is `packages/content/src/scenarios/first-call.ts`. Its header comment describes the design. The map has three districts and one exchange. Eastgate goes dark at 7 s, and nothing else is wrong, so the broken line is the only thing that looks wrong. If the player does nothing, the nudges trace from Eastgate to the line, then ring the line, then pulse the repair action. A second cut at 31 s, on the other side, checks that the idea stuck.

### The lesson checker

`bun packages/tools/src/lessons.ts [--from 2] [--to 1000] [--json out.json]` builds each intro level as the campaign does, then runs the reference controller (`EXPERT`) and an idle run with no actions. Level 1 is skipped. Each row reports:

- `fired` checks for at least one scheduled event other than a message. A timer-driven credential fault also needs evidence from the run.
- `evidence`: an incident's root cause is a reason the new mechanic explains (`REASONS`), or the controller used one of its actions (`ACTIONS`).
- `isolated`: no severity 2 or higher incident happened before the first lesson incident.
- `won` and `lost`: `expert` must be `won`, and `idle` must not be `won`.

A row marked `LOOK` failed a check. The last line counts the passing levels.

## Nudges

`packages/client/src/nudge.ts` is the wordless hint system. The `Nudger` class runs three steps. Each step starts only if the one before got no response. Any selection or action resets it.

1. Trace. A light runs along the blame chain from the symptom to the root cause.
2. Tap. After `TAP_AFTER` (5 s), a ring closes on the root cause.
3. Act. Once the root cause is selected and stays selected for `ACT_AFTER` (3 s), its suggested action pulses in the radial menu.

A problem is picked when an incident is still open and is either severity 2 or higher, or older than twice the delay. Its root cause must have no crew travelling to it or working on it.

The delay comes from `nudgeDelay(def)`:

| Level | Delay |
|---|---|
| intro tag, or levels 1 to 10 | 6 s |
| 11 to 100 | 10 s |
| 101 to 300 | 14 s |
| above 300 | 20 s |

The `hints` setting maps to these behaviours:

- `full` ("Show root causes"): all three steps.
- `partial` ("Only for the selection"): a tap ring on the broken thing itself. It never shows the cause.
- `none` ("Off"): no nudges.

Level default uses the scenario’s `hints` value. A player can change diagnosis hints in Settings. Blind Diagnosis overrides that choice during the run.

Idle time counts only while `running` is true. The game passes `running` as false while paused, in menus, on the defeat bar, or before the start card is dismissed. Pausing does not start a nudge.

Renderer side, in `packages/render/src/renderer.ts`: `nudgeDraw` draws the trace light and the closing ring. With reduced motion the ring is drawn at a fixed size and does not close.

### First-seen glints

`freshDraw` in `packages/render/src/renderer.ts` draws a small four-point glint on each node or link whose type is listed in `view.fresh`.

`markFresh` in `packages/client/src/game.ts` sets `view.fresh` at the start of a shift to the node and link kinds on the map that are not in the save's `seen` list. If `seen` is empty, which is the first map a new save plays, every kind is recorded and nothing is marked.

`meet` removes kinds from `view.fresh` when the player selects one of them, and records them in `seen`. It runs again when the shift ends, win or lose, and records every kind on the map. Watch runs record nothing.

`seen` is stored in `packages/protocol/src/save.ts`, capped at 400 entries.

## Optional help

Tap a component or physical connection to open its radial actions and inspector. Tap **?** in the inspector header for purpose, dependencies, readings, faults and recovery. The status label can explain a current failure. Underlined glossary terms open short definitions. Component help falls back to the component description or link name when there is no dedicated entry.

On a short or narrow screen, tap **Goals** to expand the objective list. Each supported objective has its own **?**. Crosshairs locate a named site or link. On a goal with multiple sites or cluster members, repeated taps cycle among them. **Incidents** expands the feed. A tap selects a reported problem, a drag pans, and a pinch zooms. Players can reopen either control while the shift runs.

A modifier’s **?** describes its rule and incompatible combinations. The picker shows the combined score multiplier and whether the run is ranked. A modifier with an unmet mechanic prerequisite earns no bonus on that map.

### Content

`packages/content/src/help.ts` defines the schema:

- `ComponentHelp`: `purpose`, an optional `thinking` line, `dependsOn`, `readings`, `faults` and `recovery`. Each list holds `HelpItem` records with a title, a text and an optional `mechanic`.
- `ReasonHelp`: `meaning`, `cause` and `fix`.
- `MechanicHelp`: `idea` and `lookFor`.
- `TermHelp`: `term`, optional `aliases`, `short`, optional `more`, and an optional `mechanic`.

`helpFor(kind, id, mechanics)` returns the resolved help for a node type or link kind, with items from inactive mechanics removed. `findTerms` filters glossary matches by active mechanics. Reason, mechanic and objective entries are looked up by their own IDs. Keep `readings` titles equal to the labels the inspector shows.

### Client

`packages/client/src/ui/help.ts` has one shared popover. It opens only from a button press and closes on an outside press, Escape, or resize. The "?" buttons are `helpMark`. Glossary terms in text are `termText`. Reason labels are `reasonButton`.

`packages/client/src/ui/inspector.ts` owns the component help panel, opened by the "About <name>" button. That button pulses until the player opens the panel for the type, or selects the type three times (`noteSelected`). Seen types are kept in `localStorage` under `entropy.helpSeen`.

`game.ts` maps `?`, `h` and `H` to `inspector.toggleHelp()`. With nothing selected, the key does nothing.

## Retry

`packages/client/src/rewind.ts` lets the player rewind a lost shift.

- Offered in levels tagged `intro` and in levels 1 to 50, in campaign and quick play only. Never in endless, sandbox, iron, replay, watch, multiplayer, or the shared daily, weekly and challenge runs.
- A snapshot is taken every 5 s of sim time. The last 12 are kept, and the oldest are dropped past 12 MB of JSON (at least 2 are always kept).
- "Rewind 15 s" restores the latest snapshot at least 15 s old, or the oldest one if none is that old.

When a rewind level is lost and the buffer has a snapshot, `game.ts` shows a defeat bar instead of the results screen. It has Rewind 15 s (key R), Restart (key Enter, which calls `onRestart`) and Results. The sim stays paused until the player chooses.

## Progression

The first level of an open chapter is playable. A win normally opens the next level. Within a chapter, the player can also skip one ordinary level after a win. A mechanic introduction must be won before this skip can take the player past it. Opening the next chapter requires winning all introductions in the preceding chapter, plus either its last level or at least three quarters of its levels.

Progress follows stable level IDs. First-time stars award cosmetic currency, and improving a score on an already won level preserves its earned stars. Cosmetic ownership is independent of which infrastructure a scenario offers.

## Mode prerequisites

Endless, sandbox, daily, weekly and challenge modes use the systems of a campaign level. `packages/procgen/src/modes.ts` decides when they open.

- `unmetIntro(n, wonLevel)` returns the highest intro level, at or before `n`, of any mechanic active at `n` that the player has not won yet, or `null`.
- `modeLock(id, wonLevel)` applies the same test to a mode id.
- Daily and weekly dates have deterministic layouts and modifier sets. A matching tuning record supplies the checked intensity and layout attempt. For an unrecorded date the game estimates the intensity from nearby campaign results, accounts for the modifiers and uses layout attempt zero. Archived shifts can be replayed.

`packages/client/src/ui/modes.ts` shows a locked mode as `Opens when you win level N in the campaign.`

## Checklist: adding a mechanic

1. Register the mechanic and its nodes, links, services or events in the engine registry. List every `after` dependency in its registry entry.
2. Add the mechanic to the `intro` map of the chapter in `packages/procgen/src/chapters.ts`. Choose a level after all of its `after` dependencies, and inside the chapter's range.
3. If the mechanic enables an event kind, add it to `EVENT_MECHANICS` in `packages/procgen/src/order.ts`. If it enables an objective kind, add it to `OBJECTIVE_MECHANICS`.
4. Write help. Add component and link text to `packages/content/src/help-components.ts`, and a mechanic entry (`idea`, `lookFor`) and any reasons, terms or events to `help-terms.ts`. Tag each line with the mechanic.
5. Add reason codes to `REASONS` and action or crew task keys to `ACTIONS` in `packages/tools/src/lessons.ts`, so the checker can recognise the lesson.
6. Give a new lesson an observable recovery condition in `addLessonGoal` or the handcrafted scenario. Preserve the level ID. Track revisions to existing definitions with the scenario content version. Changes to the layout seed series require a generator version and matching validation data.
7. If a generated layout does not expose the mechanic reliably, provide a handcrafted override at the same ID. The tuner can keep an expert-winnable candidate that also wins when idle as a fallback with `ok: false`. Inspect the objective, event and available actions before qualifying that level.

Then run the checks:

```
bunx tsc -p tsconfig.json --noEmit
bun test
bun packages/tools/src/lessons.ts --from N --to N
```

Use the new mechanic’s intro level for `N`. A `LOOK` row identifies which observation needs inspection. Follow up with `bun run validate:campaign --levels N` to run the quiet, idle, casual and expert checks on that definition. The full qualification workflow is described in [Campaign qualification](CAMPAIGN-QUALIFICATION.md).
