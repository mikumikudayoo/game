/**
 * Integration: the browser's network code (client net.ts) against the real
 * game server, over real WebSockets. Two players share a co-op room; player
 * A is driven by the reference controller. Both local simulations must match
 * the server's state hash on every tick the server recorded, and the server
 * must never have needed to resynchronise anyone.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createGame, stateHash, type Sim } from '@entropy/engine';
import { Bot, EXPERT, resolveScenario } from '@entropy/procgen';
import type { ServerMsg } from '@entropy/protocol';
import { startServer, type RunningServer } from '@entropy/server/main.ts';
import { NetClient, NetDriver, wsUrl } from '../../client/src/net.ts';

let srv: RunningServer;
beforeAll(() => {
  srv = startServer({ port: 0, dbPath: ':memory:', debugHashes: true });
});
afterAll(() => srv.stop());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');

function waitFor<K extends ServerMsg['t']>(c: NetClient, t: K, ok: (m: Extract<ServerMsg, { t: K }>) => boolean = () => true, ms = 5000): Promise<Extract<ServerMsg, { t: K }>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`timed out waiting for ${t}`));
    }, ms);
    const off = c.on(t, (m) => {
      if (!ok(m as never)) return;
      clearTimeout(timer);
      off();
      resolve(m as never);
    });
  });
}

interface Player {
  client: NetClient;
  sim?: Sim;
  driver?: NetDriver;
  syncs: number;
  rejects: string[];
  hashes: Map<number, number>;
}

function player(name: string): Player {
  const client = new NetClient({ url: wsUrl(srv.url)!, playerId: hex(), name });
  const p: Player = { client, syncs: 0, rejects: [], hashes: new Map() };
  client.on('sync', () => p.syncs++);
  client.on('start', (m) => {
    const built = resolveScenario(m.scenarioId)!;
    p.sim = createGame(built.def, m.mods, {}, m.players);
    p.driver = new NetDriver(p.sim, client, m.you, { onReject: (r) => p.rejects.push(r) });
  });
  return p;
}

describe('co-op over the network', () => {
  test('two clients stay in lockstep with the server', async () => {
    const a = player('Ada');
    const b = player('Bea');
    const welcomed = Promise.all([waitFor(a.client, 'welcome'), waitFor(b.client, 'welcome')]);
    a.client.connect();
    b.client.connect();
    await welcomed;

    a.client.send({ t: 'create', mode: 'coop', scenarioId: 'main:0012', mods: [], maxPlayers: 4, public: false });
    const room = await waitFor(a.client, 'room');
    b.client.send({ t: 'join', code: room.room.code });
    await waitFor(b.client, 'room', (m) => m.you >= 0);
    a.client.send({ t: 'ready', ready: true });
    b.client.send({ t: 'ready', ready: true });
    await waitFor(a.client, 'room', (m) => m.room.players.length === 2 && m.room.players.every((x) => x.ready));
    const started = Promise.all([waitFor(a.client, 'start'), waitFor(b.client, 'start')]);
    a.client.send({ t: 'start' });
    await started;
    expect(a.sim!.params.players).toBe(2);

    // drive both clients at about 60 frames a second; A plays like the reference controller
    const bot = new Bot(a.sim!, EXPERT);
    let frames = 0;
    const record = (p: Player) => {
      const t = p.sim!.tick;
      if (!p.hashes.has(t)) p.hashes.set(t, stateHash(p.sim!));
    };
    const loop = setInterval(() => {
      frames++;
      for (const p of [a, b]) {
        p.driver!.advance(1 / 60, 1);
        record(p);
      }
      if (frames % 12 === 0) for (const act of bot.think()) a.driver!.issue(act);
    }, 1000 / 60);
    // Network throughput and bot intervention are separate assertions. A generated shift
    // may intentionally stay quiet for longer than the throughput sample.
    await sleep(7000);
    const throughputTick = a.sim!.tick;
    const until = Date.now() + 10000;
    while ((!a.sim!.score.actions || a.sim!.score.actions !== b.sim!.score.actions) && Date.now() < until) {
      await sleep(50);
    }
    clearInterval(loop);
    expect(throughputTick).toBeGreaterThan(100);

    const serverRoom = [...srv.hub.rooms.values()].find((r) => r.info().code === room.room.code)!;
    let compared = 0;
    for (const p of [a, b]) {
      for (const [tick, h] of p.hashes) {
        const s = serverRoom.hashes.get(tick);
        if (s === undefined) continue;
        expect({ who: p === a ? 'A' : 'B', tick, h }).toEqual({ who: p === a ? 'A' : 'B', tick, h: s });
        compared++;
      }
    }
    expect(compared).toBeGreaterThan(50);
    // the actions really went through the server and ran on both machines
    expect(a.sim!.score.actions).toBeGreaterThan(0);
    expect(b.sim!.score.actions).toBe(a.sim!.score.actions);
    expect(a.syncs + b.syncs).toBe(0);
    a.client.close();
    b.client.close();
  }, 20000);
});
