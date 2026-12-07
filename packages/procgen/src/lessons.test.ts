import { describe, expect, test } from 'bun:test';
import { createGame } from '@entropy/engine';
import { firstCall } from '@entropy/content';
import { Bot, CASUAL } from './bot.ts';
import { loadLevel } from './manifest.ts';

describe('campaign recovery contracts', () => {
  for (const [level, intervention] of [[248, 'migrate'], [301, 'renew'], [328, 'rotate']] as const) {
    test(`level ${level} requires a completed ${intervention} even if ordinary faults are fixed`, () => {
      const play = (allow: boolean) => {
        const sim = createGame(loadLevel(level));
        const controller = new Bot(sim, CASUAL);
        while (sim.status === 'running') {
          if (sim.tick % 4 === 0) {
            for (const a of controller.think()) if (allow || a.t !== intervention) sim.queue(a);
          }
          sim.step();
          sim.drain();
        }
        return sim.status;
      };
      expect(play(true)).toBe('won');
      expect(play(false)).toBe('lost');
    }, 30_000);
  }

  test('the gateway gains health-checked backend spreading in the load-balancing lesson', () => {
    const early = createGame(loadLevel(248));
    expect(early.routing.spread.size).toBe(0);
    const lesson = createGame(loadLevel(276));
    expect([...lesson.routing.spread.values()].some(backends => backends.length > 1)).toBe(true);
  });

  test('an intact grid at the start cannot complete a later restoration contract', () => {
    const d = firstCall();
    d.events = [];
    d.objectives = [{ kind: 'restore', what: 'power', after: 18, by: 24 }];
    const sim = createGame(d);
    sim.run(17 * sim.params.tickRate);
    expect(sim.objectives[0]!.done).toBe(false);
    sim.run(2 * sim.params.tickRate);
    expect(sim.objectives[0]!.done).toBe(true);
  });
});
