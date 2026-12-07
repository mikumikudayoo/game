import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { defaultSave, randomId, type BoardReply, type ResultReply, type SaveData } from '@entropy/protocol';
import { MIGRATIONS, migrate, openDb } from './db.ts';
import { startServer, type RunningServer } from './main.ts';
import { makeReplay } from './testkit.ts';

describe('migrations', () => {
  test('a fresh :memory: db gets every migration, and re-running is a no-op', () => {
    const db = openDb(':memory:');
    const v = () => (db.query('SELECT MAX(version) AS v FROM schema_version').get() as { v: number }).v;
    expect(v()).toBe(MIGRATIONS.length);
    const tables = db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => (r as { name: string }).name);
    for (const t of ['players', 'saves', 'results', 'schema_version']) expect(tables).toContain(t);
    expect(migrate(db)).toBe(MIGRATIONS.length);
    expect(v()).toBe(MIGRATIONS.length);
    expect((db.query('SELECT COUNT(*) AS n FROM schema_version').get() as { n: number }).n).toBe(MIGRATIONS.length);
    db.close();
  });

  test('re-opening a file db does not re-apply migrations', () => {
    const path = `${process.env.TMPDIR ?? '/tmp'}/entropy-test-${randomId()}.sqlite`;
    openDb(path).close();
    const again = openDb(path);
    expect((again.query('SELECT COUNT(*) AS n FROM schema_version').get() as { n: number }).n).toBe(MIGRATIONS.length);
    again.close();
    for (const s of ['', '-wal', '-shm']) void Bun.file(path + s).delete().catch(() => {});
  });
});

describe('http api', () => {
  let srv: RunningServer;
  beforeAll(() => {
    srv = startServer({ port: 0, dbPath: ':memory:' });
  });
  afterAll(() => srv.stop());

  const call = (path: string, init: RequestInit & { json?: unknown } = {}) =>
    fetch(srv.url + path, {
      ...init,
      body: init.json !== undefined ? JSON.stringify(init.json) : init.body,
    });
  const auth = (id: string, token: string) => ({ Authorization: `Bearer ${token}`, 'X-Player': id });
  async function register(name = 'Tester'): Promise<{ id: string; token: string }> {
    const id = randomId();
    const r = await call('/api/register', { method: 'POST', json: { playerId: id, name } });
    expect(r.status).toBe(200);
    return { id, token: ((await r.json()) as { token: string }).token };
  }

  test('healthz and CORS preflight', async () => {
    const h = await call('/healthz');
    expect(await h.text()).toBe('ok');
    const o = await call('/api/save', { method: 'OPTIONS' });
    expect(o.status).toBe(204);
    expect(o.headers.get('access-control-allow-origin')).toBe('*');
    expect(o.headers.get('access-control-allow-headers')).toContain('X-Player');
    expect(h.headers.get('access-control-allow-origin')).toBe('*');
  });

  test('register, PUT save, GET save round trip; wrong token is 401', async () => {
    const { id, token } = await register();
    expect((await call('/api/register', { method: 'POST', json: { playerId: id, name: 'Again' } })).status).toBe(409);
    expect((await call('/api/save', { headers: auth(id, token) })).status).toBe(404);

    const save = defaultSave();
    save.playerId = id;
    save.name = 'Round Trip';
    const put = await call('/api/save', { method: 'PUT', headers: auth(id, token), json: save });
    expect(put.status).toBe(200);
    const stored = (await put.json()) as SaveData;
    expect(stored.name).toBe('Round Trip');
    const got = await call('/api/save', { headers: auth(id, token) });
    expect(got.status).toBe(200);
    expect(((await got.json()) as SaveData).name).toBe('Round Trip');

    expect((await call('/api/save', { headers: auth(id, 'x'.repeat(43)) })).status).toBe(401);
    expect((await call('/api/save', { headers: { 'X-Player': id } })).status).toBe(401);
    const other = await register();
    expect((await call('/api/save', { headers: auth(id, other.token) })).status).toBe(401);
    expect((await call('/api/save', { method: 'PUT', headers: auth(id, token), body: '{nope' })).status).toBe(400);
  });

  test('merging two saves keeps the best of each level', async () => {
    const { id, token } = await register();
    const a = defaultSave(1000);
    a.playerId = id;
    a.progress['main:0001'] = { best: 900, stars: 1, wins: 1, plays: 2, byMods: {} };
    a.progress['main:0002'] = { best: 100, stars: 1, wins: 1, plays: 1, byMods: {} };
    const b = defaultSave(2000);
    b.playerId = id;
    b.progress['main:0001'] = { best: 400, stars: 3, wins: 1, plays: 5, byMods: {} };
    expect((await call('/api/save', { method: 'PUT', headers: auth(id, token), json: a })).status).toBe(200);
    const merged = (await (await call('/api/save', { method: 'PUT', headers: auth(id, token), json: b })).json()) as SaveData;
    expect(merged.progress['main:0001']).toMatchObject({ best: 900, stars: 3, plays: 5 });
    expect(merged.progress['main:0002']!.best).toBe(100);
  });

  test('results: a real replay verifies and ranks; tampered ones are stored unverified', async () => {
    const good = makeReplay(true);
    const idle = makeReplay(false);
    const scenario = good.scenarioId;
    const p1 = await register('Ana');
    const p2 = await register('Ben');
    const p3 = await register('Cat');
    const post = async (p: { id: string; token: string }, replay: unknown, name: string) => {
      const r = await call('/api/results', { method: 'POST', headers: auth(p.id, p.token), json: { replay, name } });
      return { status: r.status, body: (await r.json()) as ResultReply & { error?: string } };
    };

    const r1 = await post(p1, good, 'Ana');
    expect(r1.status).toBe(200);
    expect(r1.body.verified).toBe(true);
    expect(r1.body.score).toBeGreaterThan(0);
    expect(r1.body.rank).toBe(1);

    const r2 = await post(p2, idle, 'Ben');
    expect(r2.body.verified).toBe(true);
    expect(r2.body.rank).toBe(r2.body.score > r1.body.score ? 1 : 2);

    const badHash = await post(p3, { ...good, finalHash: good.finalHash + 1 }, 'Cat');
    expect(badHash.body).toEqual({ verified: false, score: 0, rank: null });
    const extra = { tick: 5, action: { t: 'reboot', node: 0 } };
    const badAction = await post(p3, { ...good, actions: [extra, ...good.actions] }, 'Cat');
    expect(badAction.body.verified).toBe(false);
    expect(badAction.body.rank).toBeNull();

    // stored but not ranked
    const rows = srv.db.query('SELECT verified FROM results WHERE player_id = ? ORDER BY id').all(p3.id) as { verified: number }[];
    expect(rows.map((r) => r.verified)).toEqual([0, 0]);

    const board = (await (await call(`/api/board?scenario=${scenario}&limit=10`)).json()) as BoardReply;
    expect(board.entries.map((e) => e.name).sort()).toEqual(['Ana', 'Ben']);
    expect(board.entries[0]!.score).toBeGreaterThanOrEqual(board.entries[1]!.score);

    const otherCategory = await post(p1, makeReplay(true, 3, ['rushhour']), 'Ana (rush hour)');
    expect(otherCategory.body).toMatchObject({ verified: true, rank: 1 });
    const rush = (await (await call(`/api/board?scenario=${scenario}&mods=rushhour`)).json()) as BoardReply;
    expect(rush.entries.map(e => e.name)).toEqual(['Ana (rush hour)']);
    const normal = (await (await call(`/api/board?scenario=${scenario}`)).json()) as BoardReply;
    expect(normal.entries).toEqual(board.entries);
    expect((await post(p1, makeReplay(true, 3, ['calm']), 'Ana')).status).toBe(400);
    expect((await post(p1, { ...good, players: 2 }, 'Ana')).status).toBe(400);
    expect((await post(p1, { ...good, scenarioId: 'nope:1' }, 'x')).status).toBe(400);
    expect((await call('/api/results', { method: 'POST', json: { replay: good, name: 'x' } })).status).toBe(401);
    expect((await call('/api/results', { method: 'POST', headers: auth(p1.id, p1.token), body: 'x'.repeat(4 * 1024 * 1024 + 10) })).status).toBe(413);
  });
});
