import { describe, expect, test } from 'bun:test';
import { loadLevel } from '../../procgen/src/index.ts';
import { createGame, playReplay, recordReplay } from './replay.ts';
import { validateAction } from './actions.ts';
import { stateHash } from './snapshot.ts';
import type { Sim } from './sim.ts';

const run = (sim: Sim, seconds: number) => {
  while (sim.time < seconds && sim.status === 'running') sim.step();
  sim.drain();
  return sim;
};

describe('co-op scaling', () => {
  const def = loadLevel(60);

  test('one player is exactly single player', () => {
    const a = run(createGame(def), 60);
    const b = run(createGame(def, [], {}, 1), 60);
    expect(stateHash(b)).toBe(stateHash(a));
    expect(b.params.coopRate).toBe(0);
  });

  test('each extra player adds a crew and more faults', () => {
    const solo = createGame(def);
    const four = createGame(def, [], {}, 4);
    expect(four.crews.length).toBe(solo.crews.length + 3);
    expect(four.params.players).toBe(4);
    // components knocked out in the first 40 s, summed over several seeds
    const broken = (players: number) => {
      let n = 0;
      for (let k = 0; k < 6; k++) {
        const s = createGame({ ...def, seed: def.seed + k }, [], {}, players);
        const up = () => s.links.filter((l) => l.hp > 0.5).length + s.nodes.filter((x) => x.hp > 0.5).length;
        let prev = up();
        while (s.time < 40 && s.status === 'running') {
          s.step();
          s.drain();
          const u = up();
          if (u < prev) n += prev - u;
          prev = u;
        }
      }
      return n;
    };
    expect(broken(4)).toBeGreaterThan(broken(1));
  });

  test('co-op runs are deterministic and replay with their player count', () => {
    const a = run(createGame(def, [], {}, 6), 80);
    const b = run(createGame(def, [], {}, 6), 80);
    expect(stateHash(a)).toBe(stateHash(b));
    const r = recordReplay(a, []);
    expect(r.players).toBe(6);
    expect(stateHash(playReplay(def, r))).toBe(r.finalHash);
  });
});

test('validated gameplay actions respect component and campaign introductions', () => {
  const phone = createGame(loadLevel(1));
  const district = phone.nodes.find(n => phone.types[n.i]!.consumes)!.i;
  expect(validateAction(phone, { t: 'priority', node: district, level: 2 })).toBeTruthy();
  expect(validateAction(phone, { t: 'throttle', unit: 0, admit: 0.6 })).toBeTruthy();
  expect(validateAction(phone, { t: 'policy', unit: 0, policy: 1 })).toBeTruthy();
  expect(validateAction(phone, { t: 'share', unit: 0, share: 2 })).toBeTruthy();
  expect(validateAction(phone, { t: 'breaker', link: 0, closed: false })).toBeTruthy();

  const grid = createGame(loadLevel(120));
  const target = grid.nodes.find(n => grid.types[n.i]!.consumes)!.i;
  expect(validateAction(grid, { t: 'priority', node: target, level: 0 })).toBeNull();
  expect(validateAction(grid, { t: 'priority', node: target, level: 2 })).toBeTruthy();
  const late = createGame(loadLevel(128));
  expect(validateAction(late, { t: 'priority', node: late.nodes.find(n => late.types[n.i]!.consumes)!.i, level: 2 })).toBeNull();
});
