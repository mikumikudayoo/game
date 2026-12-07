import { describe, expect, test } from 'bun:test';
import { createGame, snapshot, stateHash, validateAction, type Action, type Sim, type TimedAction } from '@entropy/engine';
import { loadLevel } from '@entropy/procgen';
import { decode, encode, MAX_FRAME_BYTES, HASH_EVERY_TICKS, NET_VERSION, type ClientMsg, type ServerMsg } from '@entropy/protocol';
import { backoff, httpBase, NetClient, NetDriver, wsUrl, type Transport } from './net.ts';

class FakeTransport implements Transport {
  sent: ClientMsg[] = [];
  closed = false;
  private m: (t: string) => void = () => {};
  private o: () => void = () => {};
  private c: () => void = () => {};
  send(t: string) {
    this.sent.push(decode<ClientMsg>(t)!);
  }
  close() {
    this.closed = true;
  }
  onMessage(fn: (t: string) => void) {
    this.m = fn;
  }
  onOpen(fn: () => void) {
    this.o = fn;
  }
  onClose(fn: () => void) {
    this.c = fn;
  }
  open() {
    this.o();
  }
  receive(m: ServerMsg) {
    this.m(encode(m));
  }
  drop() {
    this.c();
  }
  types() {
    return this.sent.map((s) => s.t);
  }
}

function harness() {
  const transports: FakeTransport[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const client = new NetClient({
    url: 'ws://x/ws',
    playerId: 'abcdef0123456789',
    name: 'Ada',
    transport: () => {
      const t = new FakeTransport();
      transports.push(t);
      return t;
    },
    schedule: (fn, ms) => {
      const h = { fn, ms };
      timers.push(h);
      return h;
    },
    cancel: () => {},
  });
  return { client, transports, timers };
}

const def = loadLevel(60);

function connected(you = 0) {
  const h = harness();
  h.client.connect();
  const t = h.transports[0]!;
  t.open();
  t.receive({ t: 'welcome', v: NET_VERSION, session: 's1', time: 0 });
  const sim = createGame(def, [], {}, 2);
  const driver = new NetDriver(sim, h.client, you);
  return { ...h, t, sim, driver };
}

/** an action that validates on a fresh sim */
function sampleAction(sim: Sim, p = 0): Action {
  for (let i = 0; i < sim.nodes.length; i++) {
    const a: Action = { t: 'reboot', node: i, p };
    if (validateAction(sim, a) === null) return a;
  }
  throw new Error('no valid action');
}

const run = (d: NetDriver, seconds: number) => {
  for (let i = 0; i < seconds * 60; i++) d.advance(1 / 60, 1);
};

const roomMsg = (players: { slot: number; name: string }[] = []): ServerMsg => ({
  t: 'room',
  you: 0,
  room: {
    id: 'r', code: 'ABCDE', mode: 'coop', scenarioId: 'main:0060', mods: [], maxPlayers: 2, public: false, state: 'lobby', round: 0, host: 0, spectators: 0,
    players: players.map((p) => ({ ...p, color: '', connected: true, ready: true })),
  },
});

describe('NetClient', () => {
  test('hello on open, pong for ping, backoff and resume while in a room', () => {
    const { client, transports, timers } = harness();
    client.connect();
    const t = transports[0]!;
    t.open();
    expect(t.sent[0]).toEqual({ t: 'hello', v: NET_VERSION, playerId: 'abcdef0123456789', name: 'Ada' });
    t.receive({ t: 'welcome', v: NET_VERSION, session: 's1', time: 0 });
    t.receive({ t: 'ping', at: 42 });
    expect(t.sent.at(-1)).toEqual({ t: 'pong', at: 42 });
    t.receive(roomMsg());
    t.drop();
    expect(client.connected).toBe(false);
    expect(timers[0]!.ms).toBe(500);
    timers[0]!.fn();
    const t2 = transports[1]!;
    t2.open();
    expect(t2.types()).toEqual(['hello', 'resume']);
    expect(t2.sent[1]).toEqual({ t: 'resume', session: 's1' });
  });

  test('no resume outside a room; backoff grows then holds', () => {
    const { client, transports, timers } = harness();
    client.connect();
    transports[0]!.open();
    transports[0]!.drop();
    timers[0]!.fn();
    transports[1]!.open();
    expect(transports[1]!.types()).toEqual(['hello']);
    expect([0, 1, 2, 3, 4, 5, 9].map(backoff)).toEqual([0.5, 1, 2, 4, 8, 8, 8]);
    client.close();
  });

  test('server address to urls', () => {
    expect(wsUrl('https://a.example/')).toBe('wss://a.example/ws');
    expect(wsUrl('http://localhost:8080')).toBe('ws://localhost:8080/ws');
    expect(wsUrl('localhost:8080')).toBe('ws://localhost:8080/ws');
    expect(httpBase('a.example')).toBe('https://a.example');
    expect(httpBase('  ')).toBeNull();
    expect(httpBase('https://')).toBeNull();
    expect(httpBase('https://a.example/#oops')).toBeNull();
  });
});

describe('NetDriver', () => {
  test('never steps past upTo', () => {
    const { t, driver, sim } = connected();
    run(driver, 2);
    expect(sim.tick).toBe(0);
    t.receive({ t: 'step', upTo: 10, acts: [] });
    run(driver, 2);
    expect(sim.tick).toBe(10);
    expect(driver.status()).toBe('Waiting for the server');
  });

  test('catches up quickly when far behind', () => {
    const { t, driver, sim } = connected();
    t.receive({ t: 'step', upTo: 100, acts: [] });
    expect(driver.advance(1 / 60, 1)).toBe(8);
    expect(sim.tick).toBe(8);
  });

  test('applies acts on their ticks and matches a plain sim', () => {
    const ref = createGame(def, [], {}, 2);
    const a0 = sampleAction(ref, 0);
    const a1 = sampleAction(ref, 1);
    const acts: TimedAction[] = [{ tick: 5, action: a0 }, { tick: 12, action: a1 }];
    const plain = createGame(def, [], {}, 2);
    while (plain.tick < 40) {
      for (const a of acts) if (a.tick === plain.tick) plain.pending.push(a);
      plain.step();
    }
    const hashes: number[] = [];
    for (let k = 0; k < 2; k++) {
      const { t, driver, sim } = connected(k);
      t.receive({ t: 'step', upTo: 8, acts: [acts[0]!] });
      run(driver, 1);
      t.receive({ t: 'step', upTo: 40, acts: [acts[1]!] });
      run(driver, 3);
      expect(sim.tick).toBe(40);
      hashes.push(stateHash(sim));
    }
    expect(hashes[0]).toBe(stateHash(plain));
    expect(hashes[1]).toBe(stateHash(plain));
  });

  test('sync puts the sim on the server state and drops older buffered acts', () => {
    const server = createGame(def, [], {}, 2);
    const act = sampleAction(server, 0);
    while (server.tick < 30) {
      if (server.tick === 20) server.pending.push({ tick: 20, action: act });
      server.step();
    }
    const { t, driver, sim } = connected();
    t.receive({ t: 'step', upTo: 3, acts: [{ tick: 2, action: act }] });
    t.receive({ t: 'sync', snap: snapshot(server), upTo: 30 });
    expect(sim.tick).toBe(30);
    expect(stateHash(sim)).toBe(stateHash(server));
    while (server.tick < 40) server.step();
    t.receive({ t: 'step', upTo: 40, acts: [] });
    run(driver, 2);
    expect(sim.tick).toBe(40);
    expect(stateHash(sim)).toBe(stateHash(server));
  });

  test('a late-game resume snapshot can exceed an incoming player message', () => {
    const h = harness();
    h.client.connect();
    const transport = h.transports[0]!;
    transport.open();
    const definition = loadLevel(1000);
    const server = createGame(definition, [], {}, 8);
    const replica = createGame(definition, [], {}, 8);
    server.step();
    const sync: ServerMsg = { t: 'sync', upTo: server.tick, snap: snapshot(server) };
    expect(encode(sync).length).toBeGreaterThan(MAX_FRAME_BYTES);
    const driver = new NetDriver(replica, h.client, 0);
    transport.receive(sync);
    expect(replica.tick).toBe(server.tick);
    expect(stateHash(replica)).toBe(stateHash(server));
    driver.dispose();
  }, 45000);

  test('issue validates, sends act, and reject reaches the callback', () => {
    const h = harness();
    h.client.connect();
    const t = h.transports[0]!;
    t.open();
    const sim = createGame(def, [], {}, 2);
    const rejected: string[] = [];
    const driver = new NetDriver(sim, h.client, 1, { onReject: (r) => rejected.push(r) });
    const a = sampleAction(sim, 1);
    expect(driver.issue(a)).toBeNull();
    expect(t.sent.find((m) => m.t === 'act')).toMatchObject({ t: 'act', seq: 1, action: { t: 'reboot', p: 1 } });
    expect(driver.issue({ t: 'reboot', node: 9999 })).not.toBeNull();
    t.receive({ t: 'reject', seq: 1, reason: 'Someone else claimed that' });
    expect(rejected).toEqual(['Someone else claimed that']);
  });

  test('spectators cannot act; status reports a dropped connection', () => {
    const { t, driver } = connected(-1);
    expect(driver.issue({ t: 'reboot', node: 0 })).toBe('Watching');
    t.drop();
    expect(driver.status()).toBe('Reconnecting…');
  });

  test('sends a hash every HASH_EVERY_TICKS', () => {
    const { t, driver, sim } = connected();
    t.receive({ t: 'step', upTo: HASH_EVERY_TICKS * 2 + 5, acts: [] });
    run(driver, 6);
    const hashes = t.sent.filter((m) => m.t === 'hash') as Extract<ClientMsg, { t: 'hash' }>[];
    expect(hashes.map((m) => m.tick)).toEqual([HASH_EVERY_TICKS, HASH_EVERY_TICKS * 2]);
    expect(sim.tick).toBe(HASH_EVERY_TICKS * 2 + 5);
  });

  test('cursors and pings come from presence with slot colors and names', () => {
    const { t, driver } = connected(0);
    t.receive(roomMsg([{ slot: 0, name: 'Ada' }, { slot: 1, name: 'Bo' }]));
    t.receive({ t: 'presence', cursors: [{ slot: 0, x: 1, y: 1 }, { slot: 1, x: 5, y: 6 }], pings: [{ slot: 1, x: 2, y: 3, kind: 'help', age: 0.5 }] });
    expect(driver.cursors()).toEqual([{ x: 5, y: 6, color: '#ff4fd8', name: 'Bo' }]);
    expect(driver.pings()[0]).toMatchObject({ x: 2, y: 3, kind: 'help', age: 0.5, color: '#ff4fd8' });
    driver.advance(0.125, 1);
    expect(driver.pings()[0]!.age).toBe(0.625);
    driver.sendPing({ x: 1, y: 2, kind: 'look' });
    expect(t.sent.at(-1)).toEqual({ t: 'ping', x: 1, y: 2, kind: 'look' });
  });

  test('cursor sends are limited to 10 per second', () => {
    const { t, driver } = connected(0);
    for (let i = 0; i < 60; i++) {
      driver.advance(1 / 60, 1);
      driver.sendCursor(i, i);
    }
    const n = t.sent.filter((m) => m.t === 'cursor').length;
    expect(n).toBeGreaterThanOrEqual(9);
    expect(n).toBeLessThanOrEqual(11);
  });
});
