import { expect, test } from 'bun:test';
import { createGame, recordReplay } from '@entropy/engine';
import { loadLevel } from '@entropy/procgen';
import { prepareRun, SpectatorDriver } from './spectator-driver.ts';

test('spectating the same reference run at different speeds preserves every validated input and the final hash', async () => {
  const def = loadLevel(1);
  const expected = await prepareRun(def, [], 'expert');
  expect(expected.actions.length).toBeGreaterThan(0);
  for (const speed of [0.5, 1, 8]) {
    const sim = createGame(def);
    const tapped: number[] = [];
    let menus = 0;
    const driver = new SpectatorDriver(sim, expected.actions, {
      select: () => menus++, tap: () => tapped.push(sim.tick), clear() {},
    });
    expect(driver.issue()).toContain('controller');
    driver.advance(0.1, 0);
    expect(sim.tick).toBe(0);
    while (sim.status === 'running') { driver.advance(1 / 30, speed); sim.drain(); }
    expect(tapped).toEqual(expected.actions.map(({ tick }) => tick));
    expect(menus).toBe(expected.actions.length);
    expect(recordReplay(sim, [])).toEqual(expected);
  }
});

test('idle spectator leaves its infrastructure untouched', async () => {
  const run = await prepareRun(loadLevel(1), [], 'idle');
  expect(run.actions).toEqual([]);
  expect(run.status).toBe('lost');
});
