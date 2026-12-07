import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { NET_VERSION, type RaceStanding } from '@entropy/protocol';
import { startServer, type RunningServer } from './main.ts';
import { TestClient, createRoom, makeReplay, sleep } from './testkit.ts';

let srv: RunningServer;
beforeAll(() => {
  srv = startServer({ port: 0, dbPath: ':memory:', debugHashes: true, matchWaitMs: 300, countdownMs: 300 });
});
afterAll(() => srv.stop());

/** Two players in a coop room, both ready, host started; returns clients and the room code. */
async function startCoop(): Promise<{ a: TestClient; b: TestClient; code: string }> {
  const a = await TestClient.open(srv.url, 'Alice');
  const code = await createRoom(a);
  const b = await TestClient.open(srv.url, 'Bob');
  b.send({ t: 'join', code });
  await b.waitType('room');
  a.send({ t: 'ready', ready: true });
  // the host cannot start until everyone is ready
  a.send({ t: 'start' });
  const err = await a.waitType('error');
  expect(err.code).toBe('not-ready');
  b.send({ t: 'ready', ready: true });
  await b.wait((m) => m.t === 'room' && m.room.players.every((p) => p.ready));
  // only the host may start
  b.send({ t: 'start' });
  expect((await b.waitType('error')).code).toBe('not-host');
  a.send({ t: 'start' });
  await a.waitType('start');
  await b.waitType('start');
  return { a, b, code };
}

/** Hash comparisons against the server's record, for ticks both sides have. */
function compareHashes(c: TestClient, code: string): number {
  const room = srv.hub.rooms.get(code)!;
  let compared = 0;
  for (const [tick, h] of c.hashes) {
    const mine = room.hashes.get(tick);
    if (mine === undefined) continue;
    expect({ tick, h }).toEqual({ tick, h: mine });
    compared++;
  }
  return compared;
}

describe('connection', () => {
  test('hello is required and the version is checked', async () => {
    const c = new TestClient();
    c.ws = new WebSocket(srv.url.replace(/^http/, 'ws') + '/ws');
    c.ws.onmessage = (e) => c.inbox.push(JSON.parse(String(e.data)));
    await new Promise<void>((r) => (c.ws.onopen = () => r()));
    c.ws.send('not json');
    await sleep(100);
    c.ws.send(JSON.stringify({ t: 'ready', ready: true }));
    await sleep(100);
    expect(c.inbox.filter((m) => m.t === 'error').map((m) => (m as { code: string }).code)).toEqual(['bad-message', 'bad-message']);
    c.ws.send(JSON.stringify({ t: 'hello', v: NET_VERSION + 1, playerId: 'abcdef012345', name: 'x' }));
    await sleep(150);
    expect(c.inbox.some((m) => m.t === 'error' && (m as { code: string }).code === 'version')).toBe(true);
  });

  test('a flood of messages gets a rate error and a close', async () => {
    const c = await TestClient.open(srv.url, 'Spammer');
    for (let i = 0; i < 200; i++) c.send({ t: 'cursor', x: 1, y: 1 });
    expect((await c.waitType('error')).code).toBe('rate');
    await sleep(100);
    expect(c.closed).toBe(true);
  });
});

describe('coop', () => {
  test('eight seats share the custom seed and quick match honors listed lobbies', async () => {
    const clients = await Promise.all(Array.from({ length: 9 }, (_, index) => TestClient.open(srv.url, `Member ${index}`)));
    try {
      const host = clients[0]!;
      host.send({ t: 'create', mode: 'coop', scenarioId: 'custom:0020:relay', mods: [], maxPlayers: 8, public: true });
      const { room } = await host.waitType('room');
      for (const client of clients.slice(1, 8)) {
        client.send({ t: 'quick', mode: 'coop', band: 1 });
        expect((await client.waitType('room')).room.code).toBe(room.code);
      }
      const extra = clients[8]!;
      extra.send({ t: 'join', code: room.code });
      expect((await extra.waitType('error')).code).toBe('full');
      for (const client of clients.slice(0, 8)) client.send({ t: 'ready', ready: true });
      await host.wait(msg => msg.t === 'room' && msg.room.players.length === 8 && msg.room.players.every(p => p.ready));
      host.send({ t: 'start' });
      const starts = await Promise.all(clients.slice(0, 8).map(client => client.waitType('start')));
      expect(starts.map(m => m.you)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
      expect(starts.every(m => m.players === 8 && m.scenarioId === 'custom:0020:relay')).toBe(true);
      const info = srv.hub.rooms.get(room.code)!.info();
      expect(info.players.map(p => p.name)).toEqual(Array.from({ length: 8 }, (_, i) => `Operator ${i + 1}`));
      host.send({ t: 'ping', x: 3, y: 5, kind: 'help', label: 'custom text' });
      const presence = await clients[1]!.wait(msg => msg.t === 'presence' && msg.pings.length > 0);
      expect(presence.t === 'presence' && presence.pings[0]).toMatchObject({ kind: 'help', x: 3, y: 5 });
      expect(presence.t === 'presence' && presence.pings[0]!.label).toBeUndefined();
    } finally {
      clients.forEach(client => client.close());
    }
  }, 15000);

  test('two clients stay in lockstep with the server', async () => {
    const { a, b, code } = await startCoop();
    expect(a.you).toBe(0);
    expect(b.you).toBe(1);

    // a valid action from A, and one that cannot be valid
    a.send({ t: 'act', seq: 1, action: { t: 'reboot', node: 0, p: 1 } });
    a.send({ t: 'act', seq: 2, action: { t: 'dispatch', target: 0 } });
    const rej = await a.waitType('reject');
    expect(rej.seq).toBe(2);
    await sleep(3000);

    const room = srv.hub.rooms.get(code)!;
    // the action runs on both clients and carries A's slot, whatever the client claimed
    for (const c of [a, b]) {
      const logged = c.sim!.log.find((l) => l.action.t === 'reboot');
      expect(logged).toBeDefined();
      expect(logged!.action.p).toBe(0);
      expect(logged!.tick).toBe(room.sim!.log.find((l) => l.action.t === 'reboot')!.tick);
    }
    for (const c of [a, b]) {
      expect(c.sim!.tick).toBeGreaterThan(30);
      expect(compareHashes(c, code)).toBeGreaterThan(10);
    }
    expect(a.syncs + b.syncs).toBe(0);
    a.close();
    b.close();
  }, 15000);

  test('a spectator joining mid-game gets sync and matches', async () => {
    const { a, b, code } = await startCoop();
    await sleep(1500);
    const s = await TestClient.open(srv.url, 'Watcher');
    s.send({ t: 'join', code, spectate: true });
    const start = await s.waitType('start');
    expect(start.you).toBe(-1);
    const sync = await s.waitType('sync');
    expect(sync.upTo).toBeGreaterThan(20);
    s.send({ t: 'act', seq: 9, action: { t: 'reboot', node: 0 } });
    expect((await s.waitType('reject')).seq).toBe(9);
    await sleep(1200);
    expect(s.sim!.tick).toBeGreaterThan(sync.upTo);
    expect(compareHashes(s, code)).toBeGreaterThan(5);
    expect(srv.hub.rooms.get(code)!.info().spectators).toBe(1);
    for (const c of [a, b, s]) c.close();
  }, 15000);

  test('a dropped client resumes with its session and keeps its slot', async () => {
    const { a, b, code } = await startCoop();
    await sleep(800);
    const session = b.session;
    b.close();
    const gone = await a.wait((m) => m.t === 'room' && m.room.players.some((p) => p.slot === 1 && !p.connected));
    expect(gone.t).toBe('room');
    await sleep(500);

    const b2 = await TestClient.open(srv.url, 'Bob');
    b2.send({ t: 'resume', session });
    const room = await b2.waitType('room');
    expect(room.you).toBe(1);
    await b2.waitType('start');
    const sync = await b2.waitType('sync');
    expect(sync.upTo).toBeGreaterThan(20);
    // the resumed player can act and is still slot 1
    b2.send({ t: 'act', seq: 1, action: { t: 'reboot', node: 0 } });
    await sleep(1200);
    expect(srv.hub.rooms.get(code)!.sim!.log.find((l) => l.action.t === 'reboot')!.action.p).toBe(1);
    expect(compareHashes(b2, code)).toBeGreaterThan(5);
    expect(compareHashes(a, code)).toBeGreaterThan(5);

    // an unknown session is refused
    const x = await TestClient.open(srv.url, 'Eve');
    x.send({ t: 'resume', session: 'nope' });
    expect((await x.waitType('error')).code).toBe('resume-failed');
    for (const c of [a, b2, x]) c.close();
  }, 15000);

  test('a hash mismatch triggers a sync', async () => {
    const { a, b, code } = await startCoop();
    await sleep(600);
    const room = srv.hub.rooms.get(code)!;
    const tick = [...room.hashes.keys()].pop()!;
    const before = b.syncs;
    b.send({ t: 'hash', tick, h: (room.hashes.get(tick)! + 1) | 0 });
    const sync = await b.waitType('sync');
    expect(sync.upTo).toBeGreaterThanOrEqual(tick);
    expect(b.syncs).toBe(before + 1);
    // a matching hash does not
    a.send({ t: 'hash', tick, h: room.hashes.get(tick)! });
    await sleep(200);
    expect(a.syncs).toBe(0);
    await sleep(600);
    expect(compareHashes(b, code)).toBeGreaterThan(5);
    a.close();
    b.close();
  }, 15000);

  test('host handover and empty rooms', async () => {
    const a = await TestClient.open(srv.url, 'Host');
    const code = await createRoom(a);
    const b = await TestClient.open(srv.url, 'Next');
    b.send({ t: 'join', code });
    await b.waitType('room');
    a.send({ t: 'leave' });
    const r = await b.wait((m) => m.t === 'room' && m.room.players.length === 1);
    expect(r.t === 'room' && r.room.host).toBe(0);
    expect(r.t === 'room' && r.you).toBe(0);
    b.send({ t: 'setup', scenarioId: 'main:0005', mods: [] });
    expect((await b.wait((m) => m.t === 'room' && m.room.scenarioId === 'main:0005')).t).toBe('room');
    b.send({ t: 'setup', scenarioId: 'bogus', mods: [] });
    expect((await b.waitType('error')).code).toBe('bad-scenario');
    b.send({ t: 'leave' });
    await b.waitType('left');
    expect(srv.hub.rooms.has(code)).toBe(false);
    b.send({ t: 'join', code });
    expect((await b.waitType('error')).code).toBe('no-room');
    a.close();
    b.close();
  });

  test('presence relays cursors and pings', async () => {
    const { a, b } = await startCoop();
    a.send({ t: 'cursor', x: 3, y: 4 });
    a.send({ t: 'ping', x: 5, y: 6, kind: 'help', label: 'here' });
    const p = await b.wait((m) => m.t === 'presence' && m.cursors.length > 0 && m.pings.length > 0);
    expect(p.t === 'presence' && p.cursors[0]).toEqual({ slot: 0, x: 3, y: 4 });
    expect(p.t === 'presence' && p.pings[0]).toMatchObject({ slot: 0, x: 5, y: 6, kind: 'help', label: 'here' });
    a.close();
    b.close();
  });
});

describe('race', () => {
  test('standings list verified results in score order', async () => {
    const good = makeReplay(true);
    const idle = makeReplay(false);
    const a = await TestClient.open(srv.url, 'Fast');
    const code = await createRoom(a, 'race');
    const b = await TestClient.open(srv.url, 'Slow');
    b.send({ t: 'join', code });
    await b.waitType('room');
    a.send({ t: 'ready', ready: true });
    b.send({ t: 'ready', ready: true });
    await b.wait((m) => m.t === 'room' && m.room.players.every((p) => p.ready));
    a.send({ t: 'start' });
    expect((await a.waitType('start')).mode).toBe('race');
    await b.waitType('start');

    b.send({ t: 'result', replay: idle });
    const first = await a.wait((m) => m.t === 'race' && m.standings.some((s) => s.status !== 'running'));
    const s1 = (first as { standings: RaceStanding[] }).standings;
    expect(s1[0]).toMatchObject({ name: 'Slow', verified: true });
    expect(s1[1]!.status).toBe('running');

    a.send({ t: 'result', replay: good });
    const last = (await a.wait((m) => m.t === 'race' && m.standings.every((s) => s.status !== 'running'))) as { standings: RaceStanding[] };
    expect(last.standings.every((s) => s.verified)).toBe(true);
    expect(last.standings[0]!.score).toBeGreaterThanOrEqual(last.standings[1]!.score);
    expect(last.standings.map((s) => s.name).sort()).toEqual(['Fast', 'Slow']);
    await a.waitType('end');
    await b.waitType('end');
    a.close();
    b.close();
  }, 15000);

  test('a tampered result is listed but not verified, and ranks below verified ones', async () => {
    const good = makeReplay(true);
    const a = await TestClient.open(srv.url, 'Honest');
    const code = await createRoom(a, 'race');
    const b = await TestClient.open(srv.url, 'Cheat');
    b.send({ t: 'join', code });
    await b.waitType('room');
    a.send({ t: 'ready', ready: true });
    b.send({ t: 'ready', ready: true });
    await b.wait((m) => m.t === 'room' && m.room.players.every((p) => p.ready));
    a.send({ t: 'start' });
    await a.waitType('start');
    b.send({ t: 'result', replay: { ...good, finalHash: good.finalHash + 1 } });
    a.send({ t: 'result', replay: good });
    const last = (await a.wait((m) => m.t === 'race' && m.standings.every((s) => s.status !== 'running'))) as { standings: RaceStanding[] };
    expect(last.standings[0]).toMatchObject({ name: 'Honest', verified: true });
    expect(last.standings[1]).toMatchObject({ name: 'Cheat', verified: false, score: 0 });
    a.close();
    b.close();
  }, 15000);
});

describe('quick match', () => {
  test('a player can cancel readiness during the countdown', async () => {
    const a = await TestClient.open(srv.url, 'Q1');
    const b = await TestClient.open(srv.url, 'Q2');
    try {
      a.send({ t: 'quick', mode: 'coop', band: 2 });
      b.send({ t: 'quick', mode: 'coop', band: 2 });
      const info = await b.waitType('room');
      expect(info.room.players.every(member => member.ready)).toBe(true);
      b.send({ t: 'ready', ready: false });
      await a.wait(msg => msg.t === 'room' && msg.room.players.some(member => !member.ready));
      await sleep(450);
      expect(srv.hub.rooms.get(info.room.code)!.state).toBe('lobby');
      b.send({ t: 'ready', ready: true });
      await a.wait(msg => msg.t === 'room' && msg.room.players.length === 2 && msg.room.players.every(member => member.ready));
      a.send({ t: 'start' });
      await a.waitType('start');
    } finally {
      a.close();
      b.close();
    }
  });
  test('two waiting players get a public room that starts after the countdown', async () => {
    const a = await TestClient.open(srv.url, 'Q1');
    const b = await TestClient.open(srv.url, 'Q2');
    a.send({ t: 'quick', mode: 'coop', band: 1 });
    expect((await a.waitType('queued')).waiting).toBe(1);
    b.send({ t: 'quick', mode: 'coop', band: 1 });
    const room = await a.waitType('room');
    expect(room.room.public).toBe(true);
    expect(room.room.scenarioId).toMatch(/^custom:\d{4}:[a-z0-9]{1,8}$/);
    await a.waitType('start', 4000);
    await b.waitType('start', 4000);
    a.close();
    b.close();
  }, 15000);
});
