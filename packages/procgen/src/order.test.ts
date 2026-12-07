import { describe, expect, test } from 'bun:test';
import { MAIN_LEVELS } from './chapters.ts';
import { generateLevel } from './generate.ts';
import { levelEntry, loadLevel } from './manifest.ts';
import { checkIntroOrder, checkIntroTable } from './order.ts';

describe('introduction order', () => {
  test('the chapter table introduces every mechanic after its dependencies', () => {
    expect(checkIntroTable()).toEqual([]);
  });

  test('handcrafted levels only use systems introduced by then', () => {
    for (const n of [1, 150, 220, 362, 435, 455, 850, 1000]) {
      expect({ n, issues: checkIntroOrder(loadLevel(n), n) }).toEqual({ n, issues: [] });
    }
  });

  test('generic demand surges can affect early voice service, and named services require their introduction', () => {
    const def = loadLevel(1);
    const surge = { kind: 'surge' as const, t: 3, region: -1, dur: 15, mult: 1.2 };
    expect(checkIntroOrder({ ...def, events: [surge, { ...surge, svc: 'voice' }] }, 1)).toEqual([]);
    expect(checkIntroOrder({ ...def, events: [{ ...surge, svc: 'web' }] }, 1)).toHaveLength(1);
    expect(checkIntroOrder({ ...def, events: [{ ...surge, svc: 'unknown' }] }, 1)).toHaveLength(1);
  });

  test('generated levels only use systems introduced by then (every 9th level)', () => {
    for (let n = 2; n < MAIN_LEVELS; n += 9) {
      const e = levelEntry(n);
      if (e.source.type === 'handcrafted') continue;
      // preview skips calibration; the layout and schedule are the campaign's
      const def = generateLevel(n, { attempt: e.source.attempt, intensity: e.source.intensity, preview: true });
      expect({ n, issues: checkIntroOrder(def, n) }).toEqual({ n, issues: [] });
    }
  });
});
