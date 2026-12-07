/** Shared helpers for the server tests: a real WebSocket client that also runs the lockstep simulation. */
import { createGame, recordReplay, restoreInto, stateHash, type Action, type ReplayData, type Sim } from '@entropy/engine';
import { loadLevel, resolveScenario } from '@entropy/procgen';
import { NET_VERSION, randomId, type ClientMsg, type ServerMsg } from '@entropy/protocol';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export class TestClient {
  ws!: WebSocket;
  inbox: ServerMsg[] = [];
  session = '';
  you = -1;
  sim: Sim | null = null;
  /** our state hash at each tick where a `step` or `sync` left the sim */
  hashes = new Map<number, number>();
  syncs = 0;
  closed = false;
  private waiters: { pred: (m: ServerMsg) => boolean; resolve: (m: ServerMsg) => void }[] = [];

  static async open(base: string, name: string, playerId = randomId()): Promise<TestClient> {
    const c = new TestClient();
    c.ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws');
    c.ws.onmessage = (e) => c.onMessage(JSON.parse(String(e.data)) as ServerMsg);
    c.ws.onclose = () => (c.closed = true);
    await new Promise<void>((res, rej) => {
      c.ws.onopen = () => res();
      c.ws.onerror = () => rej(new Error('ws error'));
    });
    c.send({ t: 'hello', v: NET_VERSION, playerId, name });
    const w = (await c.wait((m) => m.t === 'welcome')) as Extract<ServerMsg, { t: 'welcome' }>;
    c.session = w.session;
    return c;
  }

  send(m: ClientMsg): void {
    this.ws.send(JSON.stringify(m));
  }

  close(): void {
    this.ws.close();
  }

  /** Wait for a message matching `pred`, consuming it (earlier unmatched messages stay queued). */
  wait<T extends ServerMsg = ServerMsg>(pred: (m: ServerMsg) => boolean, ms = 5000): Promise<T> {
    const i = this.inbox.findIndex(pred);
    if (i >= 0) return Promise.resolve(this.inbox.splice(i, 1)[0] as T);
    return new Promise<T>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('timed out waiting for message')), ms);
      this.waiters.push({
        pred,
        resolve: (m) => {
          clearTimeout(t);
          resolve(m as T);
        },
      });
    });
  }

  waitType<K extends ServerMsg['t']>(t: K, ms = 5000): Promise<Extract<ServerMsg, { t: K }>> {
    return this.wait((m) => m.t === t, ms) as Promise<Extract<ServerMsg, { t: K }>>;
  }

  private onMessage(m: ServerMsg): void {
    if (m.t === 'room') this.you = m.you;
    if (m.t === 'start') {
      const lvl = resolveScenario(m.scenarioId)!;
      this.sim = m.mode === 'coop' ? createGame(lvl.def, m.mods, {}, m.players) : null;
      this.hashes.clear();
    } else if (m.t === 'step' && this.sim) {
      const sim = this.sim;
      for (const a of m.acts) sim.pending.push({ tick: a.tick, action: a.action });
      while (sim.tick < m.upTo && sim.status === 'running') {
        sim.step();
        if (sim.tick % 100 === 0) this.send({ t: 'hash', tick: sim.tick, h: stateHash(sim) });
      }
      this.hashes.set(sim.tick, stateHash(sim));
    } else if (m.t === 'sync' && this.sim) {
      restoreInto(this.sim, m.snap);
      this.syncs++;
      this.hashes.set(this.sim.tick, stateHash(this.sim));
    }
    const i = this.waiters.findIndex((w) => w.pred(m));
    if (i >= 0) this.waiters.splice(i, 1)[0]!.resolve(m);
    else this.inbox.push(m);
  }
}

/** Create a coop room, with the creator ready; returns the code. */
export async function createRoom(c: TestClient, mode: 'coop' | 'race' = 'coop', scenarioId = 'main:0003'): Promise<string> {
  c.send({ t: 'create', mode, scenarioId, mods: [], maxPlayers: 4, public: false });
  const r = await c.waitType('room');
  return r.room.code;
}

/** Play main:0003 to the end. With `play`, dispatch to open incidents; without, do nothing. */
export function makeReplay(play: boolean, level = 3, mods: string[] = []): ReplayData {
  const sim = createGame(loadLevel(level), mods, {}, 1);
  while (sim.status === 'running') {
    if (play && sim.tick % 60 === 0) {
      const inc = [...sim.incidents.values()][0];
      if (inc) sim.queue({ t: 'dispatch', target: inc.root } as Action);
    }
    sim.step();
  }
  return recordReplay(sim, mods);
}
