# Spectator and recording

Open the web client with `?dev=1`. Choose any campaign level, a reference controller and modifiers. Open the small level/controller tab during play for 0.5×, 1×, 2×, 4× or 8× speed, pause, the tick/incident counter and shift selection. The ordinary HUD and camera also work.

The spectator uses the same scenario definition, modifier checks, renderer, inspector, radial menu, action validation and fixed-step simulation as local play. It runs the controller once in advance so it can move the pointer toward the next component. It then plays its accepted commands on their original ticks through the local driver and checks the final state hash. Decisions made in the same tick keep their original ordering. At high speed, several interactions can land in a single rendered frame. The controller reads internal telemetry when choosing actions, including when a modifier hides telemetry from human players.

The development entry opens a local viewer. It bypasses the normal app bootstrap, room connection, progression rewards and save updates. Watching Iron Operator can be paused to inspect a frame. Its simulation and modifiers remain in effect.

## Browser automation

Wait for `window.__spectator` after navigation. For example, in the developer console:

```js
const viewer = window.__spectator;
await viewer.start({level: 250, controller: 'expert', mods: [], speed: 1});
viewer.pause();
viewer.setDiagnostics(true);
viewer.state();
viewer.setSpeed(0.5);
viewer.resume();
```

`start` resolves when playback begins. `controller` accepts `idle`, `casual` or `expert`. `state()` returns the current level, controller, modifiers, actual speed, tick, time, duration, incident and accepted action counts, selected menu count and phase. When `phase === "finished"`, `result` includes the outcome, reason, score, uptime, final hash and agreement with the reference run. `replay()` returns a copy of the completed replay. `setup()` cancels the current run. There is no network-facing spectator API.

## Record the eight campaign shifts

From the repository root:

```sh
bun install --frozen-lockfile
bunx playwright install --with-deps chromium
bun run build
bun packages/tools/src/record-gameplay.ts --out /tmp/entropy-recordings --jobs 2
```

The script serves the production build on a free loopback port. It captures real-time 844×390 Chromium video at the game's normal speed. It uses the system ffmpeg with libx264 to timestamp real frames against simulation time. A slow renderer can repeat frames, and the result screen stays visible for two seconds. Each finished shift produces an MP4, map/action/result PNGs, incident and recovery PNGs when those events occur, replay JSON and outcome JSON. The recorder checks the action log in a second simulation and checks that the browser never opened a multiplayer socket or wrote campaign progression. It keeps genuine losses.

Use `--levels 1,1000-extreme` to select cases, or `--dist PATH` for a separate production build. The standard set includes levels 1, 100, 250, 500, 750, 950, 1000 and the finale with Budget Cuts, Bureaucracy, Domino Effect, Entropy Incarnate, Obsolete Hardware and Rush Hour. Keep videos outside the source checkout. For a system Chromium set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its executable path. Install ffmpeg on the command path.

The recording and replay-verification code must use the same source revision as the built game. An individual shift takes up to five minutes at normal speed. Select a job count suitable for real-time rendering on your machine.

## Recorded shifts

The December 7 development build produced eight 844×390 H.264 clips and 40 gameplay screenshots. Each outcome below came from the live Chromium client using the expert controller. Replaying its recorded inputs independently reproduced each final hash. The videos are silent and use 20 output frames per second. Busy rendering can repeat an image across adjacent frames. Each clip includes the final result for two seconds.

| Level | Outcome | Accepted actions | Service uptime | Score | Final hash |
| --- | --- | ---: | ---: | ---: | --- |
| 1 | won | 2 | 89.3% | 11,717 | `3390745820` |
| 100 | won | 10 | 87.4% | 11,690 | `4218291367` |
| 250 | won | 6 | 98.9% | 13,587 | `2606907340` |
| 500 | won | 19 | 99.7% | 13,698 | `612616768` |
| 750 | won | 26 | 99.8% | 13,249 | `603887512` |
| 950 | won | 43 | 96.1% | 13,336 | `4263718974` |
| 1000 | won | 53 | 96.7% | 66,993 | `3782711168` |
| 1000 (extreme) | lost | 73 | 88.5% | 98,815 | `55208995` |

The modified finale lost public trust after 272.9 simulated seconds. Its score includes its modifier multiplier. The unmodified finale reached the end of the 300-second shift.
