import { describe, expect, test } from 'bun:test';
import { firstCall } from '../../content/src/index.ts';
import { loadLevel } from '../../procgen/src/index.ts';
import { createGame, playReplay, recordReplay } from './replay.ts';
import { restoreInto, snapshot, stateHash } from './snapshot.ts';
import type { Action } from './actions.ts';
import type { Sim, TimedAction } from './sim.ts';
import type { ScenarioDef } from './types.ts';

/** Deterministic scripted player: every 3 s, dispatch to the worst open incident. */
function script(sim: Sim): void {
  if (sim.tick % 60 !== 0) return;
  const list = [...sim.incidents.values()].sort((a, b) => b.sev - a.sev || a.start - b.start);
  const inc = list[0];
  if (!inc) return;
  const a: Action = { t: 'dispatch', target: inc.root };
  sim.queue(a);
}

function run(sim: Sim, to: number, drive: (s: Sim) => void): void {
  while (sim.tick < to && sim.status === 'running') {
    drive(sim);
    sim.step();
  }
}

/** Re-apply recorded actions on their ticks. */
function feeder(actions: TimedAction[]): (s: Sim) => void {
  return (s) => {
    for (const a of actions) if (a.tick === s.tick) s.pending.push({ tick: s.tick, action: a.action });
  };
}

function check(def: ScenarioDef, t1: number, t2: number): void {
  const straight = createGame(def);
  run(straight, t1, script);
  const snap = snapshot(straight);
  run(straight, t2, script);
  expect(straight.log.length).toBeGreaterThan(0);
  const want = stateHash(straight);
  const end = straight.tick;
  expect(end).toBeGreaterThan(t1);
  const wantActions = straight.log.length;

  const later = straight.log.filter((a) => a.tick >= t1).map((a) => ({ tick: a.tick, action: a.action }));
  const ref = straight;
  restoreInto(straight, snap);
  expect(straight).toBe(ref);
  expect(straight.tick).toBe(t1);
  expect(straight.pending.length).toBe(0);
  expect(straight.log.every((a) => a.tick < t1)).toBe(true);
  run(straight, end, feeder(later));
  expect(straight.tick).toBe(end);
  expect(stateHash(straight)).toBe(want);
  expect(straight.log.length).toBe(wantActions);

  // a replay recorded after a rewind plays back from scratch to the same hash
  const rep = recordReplay(straight, []);
  const back = playReplay(def, rep);
  expect(stateHash(back)).toBe(rep.finalHash);
}

describe('rewind', () => {
  test('handcrafted level: rewind then redo equals straight run', () => {
    check(firstCall(), 400, 1400);
  });

  test('generated level: rewind then redo equals straight run', () => {
    check(loadLevel(12), 400, 1600);
  });

  test('replay after a different timeline replays that timeline only', () => {
    const def = firstCall();
    const sim = createGame(def);
    run(sim, 300, script);
    const snap = snapshot(sim);
    run(sim, 900, script); // timeline A
    restoreInto(sim, snap);
    run(sim, 1200, () => {}); // timeline B: no actions
    expect(sim.log.every((a) => a.tick < 300)).toBe(true);
    const rep = recordReplay(sim, []);
    const back = playReplay(def, rep);
    expect(stateHash(back)).toBe(rep.finalHash);
    expect(back.tick).toBe(sim.tick);
  });

  test('params and lost status survive a rewind', () => {
    const sim = createGame(firstCall(), []);
    const params = sim.params;
    const before = { ...params };
    run(sim, 200, () => {});
    const snap = snapshot(sim);
    sim.status = 'lost';
    sim.trust = 0;
    restoreInto(sim, snap);
    expect(sim.status as string).toBe('running');
    expect(sim.params).toBe(params);
    expect({ ...sim.params }).toEqual(before);
  });
});
