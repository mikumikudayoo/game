import { describe, expect, test } from 'bun:test';
import { defaultSave, linkCode, type SaveData } from '@entropy/protocol';
import { CloudSync, PUSH_EVERY_MS, type SyncDeps } from './sync.ts';

function setup(local: SaveData, server: { save: SaveData | null }, failing = false) {
  const calls: { url: string; method: string; headers: Record<string, string>; body?: string }[] = [];
  let token: string | null = null;
  let t = 1_000_000;
  const timers: { fn: () => void; ms: number }[] = [];
  let cur = local;
  const fetchFn = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    calls.push({ url, method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
    if (failing) throw new Error('offline');
    if (url.endsWith('/api/register')) return Response.json({ token: 'tok-0123456789abcdef' });
    if (url.endsWith('/api/save') && method === 'GET') return server.save ? Response.json(server.save) : new Response('', { status: 404 });
    if (url.endsWith('/api/save') && method === 'PUT') {
      server.save = JSON.parse(init.body as string);
      return Response.json(server.save);
    }
    if (url.endsWith('/api/results')) return Response.json({ verified: true, score: 900, rank: 7 });
    return new Response('', { status: 500 });
  }) as unknown as typeof fetch;
  const deps: SyncDeps = {
    fetch: fetchFn,
    getSave: () => cur,
    setSave: (s) => (cur = s),
    getToken: () => token,
    setToken: (v) => (token = v),
    now: () => t,
    schedule: (fn, ms) => {
      const h = { fn, ms };
      timers.push(h);
      return h;
    },
    cancel: () => {},
  };
  const sync = new CloudSync(deps);
  return {
    sync, calls, timers,
    get save() { return cur; },
    get token() { return token; },
    advance: (ms: number) => (t += ms),
  };
}

function saveWith(id: string, wins: number, updated: number): SaveData {
  const s = defaultSave(updated);
  s.playerId = id;
  s.settings.server = 'https://srv.example';
  s.settings.cloudSync = true;
  s.progress['main:0001'] = { best: wins * 100, stars: wins, wins, plays: wins, byMods: {} };
  s.updated = updated;
  return s;
}

describe('CloudSync', () => {
  test('registers once, pulls, merges and replaces the local save with the reply', async () => {
    const remote = saveWith('aaaaaaaaaaaaaaaa', 3, 10);
    remote.progress['main:0002'] = { best: 50, stars: 1, wins: 1, plays: 1, byMods: {} };
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 1, 20), { save: remote });
    await env.sync.pull();
    expect(env.calls.map((c) => `${c.method} ${c.url.replace('https://srv.example', '')}`)).toEqual(['POST /api/register', 'GET /api/save', 'PUT /api/save']);
    expect(env.token).toBe('tok-0123456789abcdef');
    expect(env.calls[1]!.headers.Authorization).toBe('Bearer tok-0123456789abcdef');
    expect(env.calls[1]!.headers['X-Player']).toBe('aaaaaaaaaaaaaaaa');
    expect(env.save.progress['main:0001']!.wins).toBe(3);
    expect(env.save.progress['main:0002']!.wins).toBe(1);
    expect(env.save.settings.server).toBe('https://srv.example');
    expect(env.sync.status).toMatch(/^Last synced \d\d:\d\d$/);
    await env.sync.pull();
    expect(env.calls.filter((c) => c.url.endsWith('/register')).length).toBe(1);
  });

  test('404 on pull uploads the local save', async () => {
    const server = { save: null as SaveData | null };
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 2, 5), server);
    await env.sync.pull();
    expect(server.save?.progress['main:0001']?.wins).toBe(2);
  });

  test('network failure is quiet and sets a status', async () => {
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 1, 5), { save: null }, true);
    await env.sync.pull();
    expect(env.sync.status).toBe('Could not reach the server');
  });

  test('pushes at most every 30 seconds', async () => {
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 1, 5), { save: null });
    await env.sync.push();
    env.sync.schedulePush();
    env.sync.schedulePush();
    expect(env.timers.length).toBe(1);
    expect(env.timers[0]!.ms).toBe(PUSH_EVERY_MS);
  });

  test('does nothing when sync is off or no server is set', async () => {
    const s = saveWith('aaaaaaaaaaaaaaaa', 1, 5);
    s.settings.cloudSync = false;
    const env = setup(s, { save: null });
    await env.sync.start();
    env.sync.schedulePush();
    expect(env.calls.length).toBe(0);
    expect(env.timers.length).toBe(0);
  });

  test('a link code adopts the player id and token, then pulls', async () => {
    const remote = saveWith('bbbbbbbbbbbbbbbb', 4, 50);
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 1, 5), { save: remote });
    expect(await env.sync.useLinkCode(linkCode('bbbbbbbbbbbbbbbb', 'tok-ABCDEFGHIJKLMNOP'))).toBe(true);
    expect(env.save.playerId).toBe('bbbbbbbbbbbbbbbb');
    expect(env.token).toBe('tok-ABCDEFGHIJKLMNOP');
    expect(env.calls.some((c) => c.url.endsWith('/register'))).toBe(false);
    expect(env.save.progress['main:0001']!.wins).toBe(4);
    expect(await env.sync.useLinkCode('nonsense')).toBe(false);
  });

  test('link code is built from the player id and token', async () => {
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 1, 5), { save: null });
    expect(await env.sync.linkCode()).toBe(linkCode('aaaaaaaaaaaaaaaa', 'tok-0123456789abcdef'));
  });

  test('posting a result returns the rank', async () => {
    const env = setup(saveWith('aaaaaaaaaaaaaaaa', 1, 5), { save: null });
    expect(await env.sync.postResult({ v: 1 } as never)).toEqual({ verified: true, score: 900, rank: 7 });
  });
});
