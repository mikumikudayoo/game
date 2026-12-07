/** Re-simulate a replay on the server and score it. Shared by the HTTP API and race rooms. */
import { checkModifiers, computeScore, verifyReplay, type ReplayData } from '@entropy/engine';
import { resolveScenario } from '@entropy/procgen';

export interface Verdict {
  /** the replay is well formed and its scenario can be built */
  valid: boolean;
  /** the re-simulation reproduced the final hash and status */
  verified: boolean;
  score: number;
  status: string;
  /** seconds survived */
  time: number;
  error?: string;
}

const MAX_TICKS = 20 * 3600 * 2;
const MAX_ACTIONS = 50_000;

const bad = (error: string): Verdict => ({ valid: false, verified: false, score: 0, status: 'lost', time: 0, error });

/** Shape check for untrusted JSON. */
export function parseReplay(r: unknown): ReplayData | string {
  if (!r || typeof r !== 'object') return 'replay missing';
  const x = r as Record<string, unknown>;
  if (x.v !== 1) return 'unsupported replay version';
  if (typeof x.scenarioId !== 'string' || x.scenarioId.length > 80) return 'bad scenarioId';
  if (!Array.isArray(x.mods) || x.mods.length > 40 || !x.mods.every((m) => typeof m === 'string' && m.length < 40)) return 'bad mods';
  for (const k of ['contentVersion', 'seed', 'players', 'ticks', 'finalHash']) {
    if (typeof x[k] !== 'number' || !Number.isFinite(x[k] as number)) return `bad ${k}`;
  }
  const ticks = x.ticks as number;
  const players = x.players as number;
  if (!Number.isInteger(ticks) || ticks < 0 || ticks > MAX_TICKS) return 'bad ticks';
  if (!Number.isInteger(players) || players < 1 || players > 8) return 'bad players';
  if (typeof x.status !== 'string') return 'bad status';
  if (!Array.isArray(x.actions) || x.actions.length > MAX_ACTIONS) return 'bad actions';
  let last = 0;
  for (const a of x.actions) {
    if (!a || typeof a !== 'object') return 'bad action';
    const t = (a as { tick?: unknown }).tick;
    const act = (a as { action?: unknown }).action;
    if (typeof t !== 'number' || !Number.isInteger(t) || t < last || t > MAX_TICKS) return 'bad action tick';
    if (!act || typeof act !== 'object' || typeof (act as { t?: unknown }).t !== 'string') return 'bad action';
    last = t;
  }
  return r as ReplayData;
}

export function verifyResult(input: unknown): Verdict {
  const parsed = parseReplay(input);
  if (typeof parsed === 'string') return bad(parsed);
  const replay = parsed;
  const lvl = resolveScenario(replay.scenarioId);
  if (!lvl) return bad('unknown scenario');
  const mods = [...new Set(replay.mods)].sort();
  const chk = checkModifiers(mods, lvl.def.mechanics);
  if (!chk.ok) return bad(chk.errors[0] ?? 'bad modifiers');
  if (replay.players !== 1 || !['won', 'lost'].includes(replay.status)) return bad('only completed individual runs can be ranked');
  if (!chk.ranked || lvl.def.tags?.includes('sandbox')) return bad('this is a practice scenario');
  // modifiers the scenario itself requires (daily, weekly) must be present
  for (const m of lvl.mods) if (!mods.includes(m)) return bad(`missing modifier ${m}`);
  const unverified: Verdict = { valid: true, verified: false, score: 0, status: replay.status, time: replay.ticks / 20 };
  if (replay.seed !== lvl.def.seed || replay.contentVersion !== lvl.def.contentVersion) return unverified;
  try {
    const res = verifyReplay(lvl.def, { ...replay, mods });
    const status = res.sim.status;
    if (!res.ok || status !== replay.status) return unverified;
    const score = computeScore(res.sim, chk.mult).total;
    return { valid: true, verified: true, score, status, time: res.sim.tick / res.sim.params.tickRate };
  } catch {
    return unverified;
  }
}
