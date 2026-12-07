# Multiplayer server

ENTROPY runs a shared 20 Hz simulation in each co-op room. Every connected player can operate the whole board. The server applies simultaneous actions in arrival order at a tick boundary, broadcasts accepted actions, and returns a reason when a teammate has already taken the job. Extra players add crews and hazards. The final score belongs to the team.

## Run with two browsers

Use the same source revision on the server and every client. Install Bun at the version pinned in the root package or CI.

```sh
bun install --frozen-lockfile
bun run build
PORT=8787 ENTROPY_DB=./data/entropy.sqlite bun run server
```

In another terminal, run `PORT=4173 bun run preview`. Open the web client, go to Settings → Multiplayer and sync, and enter the server's origin. For two browsers on the same computer use `http://localhost:8787`. A phone needs a network-reachable HTTPS address.

1. In Multiplayer, select a campaign level, or enter 1–8 letters or digits to generate a custom map at that level. Select Shared co-op or Seeded race, modifiers, and 2–8 seats.
2. Choose Create room and give the five-character invitation code to your friends. They enter it under Join by code. Watch reserves a spectator place.
3. Each player chooses Ready. The host chooses Start. Hold a component on the board to ping it, or open Team ping in its inspector to request help or claim the job. Teammates see each other's cursor, operated components and active crews.
4. The server keeps a disconnected player's place for 60 seconds. Keep the tab open during a brief connection loss and the client reconnects automatically. A co-op resume receives the current simulation state. A race resume keeps the local run and re-submits a finished replay if needed.

Public matchmaking uses a chosen chapter and mode, fills listed lobbies or groups waiting players for a new seeded map. Public rooms use numbered operator names and structured pings. A private room displays the players' chosen names. Seated players who have the campaign level open receive campaign wins, stars and capsule rewards. The team score has its own player-count and modifier category. From the result card choose Back to the room. The host can choose the next open campaign level or replay the shift. Every round starts with a new ready check. Races use the same layout and modifier stack for each entrant. The server replays submissions to verify individual scores. Shared challenge and daily/weekly results are ranked against runs with the same modifier set.

## Hosting

Use a host that supports long-lived WebSockets, Bun workers and a persistent SQLite volume. Start one server process with `PORT` and `ENTROPY_DB` as shown above. Room membership, resume secrets and running simulations live in that process. Restarting it closes active rooms. Completed HTTP scores and opted-in cloud saves live in SQLite. Back up the database using SQLite's backup facilities. Set `ENTROPY_VERIFY_WORKERS` to control CPU use. The default is up to four workers.

One deployment can serve the static web build and multiplayer on a single HTTPS origin. For example, put this Caddy configuration on a host with DNS pointed to it, substitute your own domain, and copy the **contents** of `packages/client/dist` into the configured web root.

```caddyfile
game.example.com {
    @backend path /ws /api/* /healthz
    handle @backend {
        reverse_proxy 127.0.0.1:8787
    }
    handle {
        root * /srv/entropy/web
        file_server
    }
}
```

Enter the HTTPS origin in the web or Android client's server setting. Set the host firewall to expose the TLS proxy and restrict direct access to the backend port. Check `curl -fsS https://game.example.com/healthz` for `ok`, then create and join a private room on two clients. Single-player and local saves work with the server setting empty.

## Verification

```sh
bun test packages/server packages/testkit/src/coop.test.ts packages/client/src/net.test.ts
bun run build
bunx playwright install chromium webkit
bun packages/testkit/src/multiplayer-e2e.ts --webkit
```

The last command runs two separate production browser clients (including an 844×390 touch viewport) and a third observer against an in-memory server on ephemeral ports. It checks conflicting repairs, teammate cursors and pings, a dropped socket, snapshot recovery, state hashes, the shared final score, party progression, and two independent seeded race results. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` if using an existing Chromium installation. Use `GET /api/board?scenario=main:0003&mods=rushhour` for a specific modifier category. Omit `mods` for the standard category of that shift.

With `--webkit`, the guest uses Playwright's WebKit engine and iPhone landscape viewport. Chromium hosts the room. After the multiplayer checks, the guest verifies the Apple icon, launch metadata and manifest, shuts down the web origin, and repairs an incident offline. This tests the web engine and cached app. Use an iPhone or iPad to verify Safari's Share → Add to Home Screen action. Linux CI uses Playwright's system dependencies and a virtual display for WebKit frame scheduling. Set `PLAYWRIGHT_WEBKIT_HEADED=1` to use a display, or `PLAYWRIGHT_WEBKIT_EXECUTABLE` to select an installed binary.
