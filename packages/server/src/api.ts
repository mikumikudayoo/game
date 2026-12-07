/** HTTP API: accounts, cloud saves, verified results and boards. See packages/protocol/src/net.ts. */
import { checkModifiers } from '@entropy/engine';
import { dailyPlan, weeklyPlan } from '@entropy/procgen';
import type { Database } from 'bun:sqlite';
import { loadSave, mergeSaves, type BoardReply, type RegisterReply, type ResultReply, type SaveData } from '@entropy/protocol';
import { checkToken, hashToken, newToken } from './db.ts';
import { BusyError, type VerifyPool } from './verify-pool.ts';
import { parseReplay } from './verify.ts';

export const MAX_SAVE_BYTES = 1024 * 1024;
export const MAX_RESULT_BYTES = 4 * 1024 * 1024;

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, X-Player, Content-Type',
  'Access-Control-Max-Age': '86400',
};

export function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v);
  return res;
}

function json(body: unknown, status = 200): Response {
  return withCors(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
}
const fail = (status: number, error: string): Response => json({ error }, status);

class HttpError extends Error {
  constructor(public status: number, text: string) {
    super(text);
  }
}

async function readJson(req: Request, limit: number): Promise<unknown> {
  const len = Number(req.headers.get('content-length') ?? 0);
  if (len > limit) throw new HttpError(413, 'body too large');
  if (!req.body) throw new HttpError(400, 'body required');
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new HttpError(413, 'body too large');
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

/** The authenticated player id, or null. */
function authed(req: Request, db: Database): string | null {
  const id = req.headers.get('x-player') ?? '';
  const auth = req.headers.get('authorization') ?? '';
  const m = /^Bearer (\S+)$/.exec(auth);
  if (!m || !/^[0-9a-f]{8,64}$/.test(id)) return null;
  return checkToken(db, id, m[1]!) ? id : null;
}

const cleanName = (s: unknown): string => {
  const t = typeof s === 'string' ? s.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 24) : '';
  return t || 'Operator';
};

/** Returns a response for /api/* and /healthz, or null for other paths. */
export async function handleApi(req: Request, db: Database, pool: VerifyPool): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;
  if (path !== '/healthz' && !path.startsWith('/api/')) return null;
  if (req.method === 'OPTIONS') return withCors(new Response(null, { status: 204 }));
  try {
    if (path === '/healthz') return withCors(new Response('ok'));
    const key = `${req.method} ${path}`;
    switch (key) {
      case 'POST /api/register':
        return await register(req, db);
      case 'GET /api/save':
        return getSave(req, db);
      case 'PUT /api/save':
        return await putSave(req, db);
      case 'POST /api/results':
        return await postResult(req, db, pool);
      case 'GET /api/board':
        return board(url, db);
    }
    return fail(404, 'not found');
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    console.error('api error', e instanceof Error ? e.message : String(e));
    return fail(500, 'server error');
  }
}

async function register(req: Request, db: Database): Promise<Response> {
  const b = (await readJson(req, 4096)) as { playerId?: unknown; name?: unknown } | null;
  const id = b?.playerId;
  if (typeof id !== 'string' || !/^[0-9a-f]{8,64}$/.test(id)) return fail(400, 'bad playerId');
  const token = newToken();
  try {
    db.query('INSERT INTO players (id, name, token_hash, created) VALUES (?, ?, ?, ?)').run(id, cleanName(b?.name), hashToken(token), Date.now());
  } catch {
    return fail(409, 'playerId already registered');
  }
  const reply: RegisterReply = { token };
  return json(reply);
}

function getSave(req: Request, db: Database): Response {
  const id = authed(req, db);
  if (!id) return fail(401, 'unauthorized');
  const row = db.query('SELECT data FROM saves WHERE player_id = ?').get(id) as { data: string } | null;
  if (!row) return fail(404, 'no save');
  return new Response(row.data, { headers: { 'Content-Type': 'application/json', ...CORS } });
}

async function putSave(req: Request, db: Database): Promise<Response> {
  const id = authed(req, db);
  if (!id) return fail(401, 'unauthorized');
  const raw = await readJson(req, MAX_SAVE_BYTES);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return fail(400, 'bad save');
  let incoming: SaveData;
  try {
    incoming = loadSave(raw);
  } catch {
    return fail(400, 'bad save');
  }
  incoming.playerId = id;
  const row = db.query('SELECT data FROM saves WHERE player_id = ?').get(id) as { data: string } | null;
  let merged = incoming;
  if (row) {
    try {
      merged = mergeSaves(loadSave(JSON.parse(row.data)), incoming);
    } catch {
      merged = incoming;
    }
  }
  merged.playerId = id;
  const text = JSON.stringify(merged);
  if (text.length > MAX_SAVE_BYTES) return fail(413, 'save too large');
  db.query('INSERT INTO saves (player_id, data, updated) VALUES (?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET data = excluded.data, updated = excluded.updated').run(id, text, Date.now());
  return new Response(text, { headers: { 'Content-Type': 'application/json', ...CORS } });
}

/** 1-based place of `score` among the best verified result of every other player. */
export function rankOf(db: Database, scenarioId: string, playerId: string, score: number, mods = '[]'): number {
  const r = db
    .query(
      `SELECT COUNT(*) AS n FROM (SELECT MAX(score) AS m FROM results WHERE scenario_id = ? AND mods = ? AND verified = 1 AND player_id != ? GROUP BY player_id) WHERE m > ?`,
    )
    .get(scenarioId, mods, playerId, score) as { n: number };
  return r.n + 1;
}

async function postResult(req: Request, db: Database, pool: VerifyPool): Promise<Response> {
  const id = authed(req, db);
  if (!id) return fail(401, 'unauthorized');
  const b = (await readJson(req, MAX_RESULT_BYTES)) as { replay?: unknown; name?: unknown } | null;
  const shape = parseReplay(b?.replay);
  if (typeof shape === 'string') return fail(400, shape);
  let v;
  try {
    v = await pool.verify(b!.replay);
  } catch (e) {
    if (!(e instanceof BusyError)) throw e;
    const res = fail(503, 'verification is busy, try again shortly');
    res.headers.set('Retry-After', '10');
    return res;
  }
  if (!v.valid) return fail(400, v.error ?? 'bad replay');
  const replay = b!.replay as { scenarioId: string; mods: string[]; ticks: number };
  const name = cleanName(b?.name);
  const mods = JSON.stringify([...new Set(replay.mods)].sort());
  db.query(
    'INSERT INTO results (scenario_id, player_id, name, score, status, time, mods, ticks, replay, verified, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(replay.scenarioId, id, name, v.score, v.status, v.time, mods, replay.ticks, JSON.stringify(b!.replay), v.verified ? 1 : 0, Date.now());
  const reply: ResultReply = { verified: v.verified, score: v.score, rank: v.verified ? rankOf(db, replay.scenarioId, id, v.score, mods) : null };
  return json(reply);
}

function board(url: URL, db: Database): Response {
  const scenario = url.searchParams.get('scenario') ?? '';
  if (!scenario || scenario.length > 80) return fail(400, 'scenario required');
  const limit = Math.max(1, Math.min(100, Math.floor(Number(url.searchParams.get('limit') ?? 50)) || 50));
  const names = url.searchParams.get('mods');
  // Default to the advertised shift's own modifiers for a daily or weekly board.
  let ids: string[];
  if (names !== null) ids = names.split(',').filter(Boolean);
  else if (/^daily:\d{4}-\d{2}-\d{2}$/.test(scenario)) ids = dailyPlan(scenario.slice(6)).mods;
  else if (/^weekly:\d{4}-W\d{2}$/.test(scenario)) ids = weeklyPlan(scenario.slice(7)).mods;
  else ids = [];
  const mods = [...new Set(ids)].sort();
  const set = checkModifiers(mods);
  if (!set.ok || !set.ranked) return fail(400, 'unknown or practice modifier category');
  const rows = db
    .query(
      `SELECT r.name, r.score, r.status, r.time, r.created FROM results r
       WHERE r.scenario_id = ? AND r.mods = ? AND r.verified = 1
         AND r.id = (SELECT id FROM results x WHERE x.scenario_id = r.scenario_id AND x.mods = r.mods AND x.player_id = r.player_id AND x.verified = 1 ORDER BY x.score DESC, x.id ASC LIMIT 1)
       ORDER BY r.score DESC, r.id ASC LIMIT ?`,
    )
    .all(scenario, JSON.stringify(mods), limit) as { name: string; score: number; status: string; time: number; created: number }[];
  const reply: BoardReply = { scenario, entries: rows.map((r) => ({ name: r.name, score: r.score, status: r.status, time: r.time, date: r.created })) };
  return json(reply);
}
