import { describe, expect, test } from 'bun:test';
import { randomId } from '@entropy/protocol';
import { startServer } from './main.ts';
import { BusyError, VerifyPool } from './verify-pool.ts';
import { TestClient, createRoom, makeReplay, sleep } from './testkit.ts';

const slow = new URL('./verify-slow-worker.ts', import.meta.url);

describe('verify pool', () => {
  test('a full queue rejects with BusyError', async () => {
    const pool = new VerifyPool({ size: 1, maxQueue: 1, workerUrl: slow });
    const a = pool.verify({ ms: 300 });
    const b = pool.verify({ ms: 10 });
    await expect(pool.verify({ ms: 10 })).rejects.toBeInstanceOf(BusyError);
    expect((await a).verified).toBe(true);
    expect((await b).verified).toBe(true);
    // room again
    expect((await pool.verify({ ms: 10 })).verified).toBe(true);
    pool.close();
  });

  test('a timeout terminates the worker, answers unverified and replaces it', async () => {
    const pool = new VerifyPool({ size: 1, timeoutMs: 200, workerUrl: slow });
    const v = await pool.verify({ ms: 5000 });
    expect(v.verified).toBe(false);
    expect(v.error).toContain('timed out');
    expect(pool.spawned).toBe(2);
    expect((await pool.verify({ ms: 10 })).verified).toBe(true);
    pool.close();
  });

  test('the default worker verifies a real replay', async () => {
    const pool = new VerifyPool({ size: 1 });
    const good = makeReplay(true);
    const v = await pool.verify(good);
    expect(v.verified).toBe(true);
    expect((await pool.verify({ ...good, finalHash: good.finalHash + 1 })).verified).toBe(false);
    pool.close();
  });
});

describe('verification does not block the server', () => {
  test('co-op keeps stepping during a long verification; a full queue answers 503', async () => {
    const pool = new VerifyPool({ size: 1, maxQueue: 0, workerUrl: slow });
    const srv = startServer({ port: 0, dbPath: ':memory:', pool });
    try {
      const id = randomId();
      const reg = await fetch(srv.url + '/api/register', { method: 'POST', body: JSON.stringify({ playerId: id, name: 'V' }) });
      const { token } = (await reg.json()) as { token: string };
      const post = () =>
        fetch(srv.url + '/api/results', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'X-Player': id },
          body: JSON.stringify({ name: 'V', replay: makeReplay(false) }),
        });

      const a = await TestClient.open(srv.url, 'A');
      const code = await createRoom(a);
      a.send({ t: 'ready', ready: true });
      a.send({ t: 'start' });
      await a.waitType('start');
      const room = srv.hub.rooms.get(code)!;
      await sleep(200);

      const t0 = room.sim!.tick;
      const first = post(); // occupies the only worker for ~500 ms of CPU
      await sleep(100);
      const busy = await post();
      expect(busy.status).toBe(503);
      expect(busy.headers.get('retry-after')).toBeTruthy();
      await sleep(900 - 100);
      const ticks = room.sim!.tick - t0;
      expect(ticks).toBeGreaterThanOrEqual(15);
      expect((await first).status).toBe(200);
      a.close();
    } finally {
      srv.stop();
    }
  }, 15000);
});
