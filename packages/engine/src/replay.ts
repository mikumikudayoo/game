/**
 * Replays are the scenario identity plus timed actions. Re-simulating them
 * reproduces the run exactly; the final hash proves it.
 */
import { Sim, type TimedAction } from './sim.ts';
import type { ScenarioDef } from './types.ts';
import { applyCoop, defaultParams, type SimParams } from './params.ts';
import { applyModifierParams, applyModifierTransforms, checkModifiers } from './modifiers.ts';
import { stateHash } from './snapshot.ts';

export interface ReplayData {
  v: 1;
  scenarioId: string;
  contentVersion: number;
  seed: number;
  mods: string[];
  players: number;
  ticks: number;
  actions: TimedAction[];
  finalHash: number;
  status: string;
}

/**
 * Build a ready-to-run simulation for a scenario with modifiers applied.
 * `players` above 1 applies co-op scaling (see applyCoop).
 */
export function createGame(def: ScenarioDef, mods: string[] = [], extra: Partial<SimParams> = {}, players = 1): Sim {
  const chk = checkModifiers(mods, def.mechanics);
  if (!chk.ok) throw new Error(chk.errors.join('; '));
  const tdef = mods.length ? applyModifierTransforms(def, mods) : def;
  const params = applyCoop({ ...applyModifierParams(mods, defaultParams()), ...extra }, players);
  // the definition says whether it is a sandbox, so replays and joins agree without extra flags
  if (def.tags?.includes('sandbox')) params.sandbox = true;
  return new Sim(tdef, { params });
}

export function recordReplay(sim: Sim, mods: string[], players = sim.params.players): ReplayData {
  return {
    v: 1,
    scenarioId: sim.def.id,
    contentVersion: sim.def.contentVersion,
    seed: sim.def.seed,
    mods: [...mods].sort(),
    players,
    ticks: sim.tick,
    actions: sim.log.map((a) => ({ tick: a.tick, action: a.action })),
    finalHash: stateHash(sim),
    status: sim.status,
  };
}

/** Re-run a replay. Each action is injected so it executes on its recorded tick. */
export function playReplay(def: ScenarioDef, r: ReplayData, onTick?: (s: Sim) => void): Sim {
  const sim = createGame(def, r.mods, {}, r.players ?? 1);
  let k = 0;
  while (sim.tick < r.ticks && sim.status === 'running') {
    while (k < r.actions.length && r.actions[k]!.tick === sim.tick) {
      sim.pending.push({ tick: sim.tick, action: r.actions[k]!.action });
      k++;
    }
    sim.step();
    onTick?.(sim);
  }
  return sim;
}

export function verifyReplay(def: ScenarioDef, r: ReplayData): { ok: boolean; hash: number; sim: Sim } {
  const sim = playReplay(def, r);
  const hash = stateHash(sim);
  const ok = hash === r.finalHash && sim.tick === r.ticks && sim.status === r.status
    && sim.def.id === r.scenarioId && sim.def.contentVersion === r.contentVersion && sim.def.seed === r.seed
    && sim.log.length === r.actions.length;
  return { ok, hash, sim };
}
