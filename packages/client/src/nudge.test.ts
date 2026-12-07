import { describe, expect, test } from 'bun:test';
import { createGame, LINK_BASE, NONE, type Sim } from '@entropy/engine';
import { firstCall } from '@entropy/content';
import { Nudger, nudgeDelay } from './nudge.ts';

/** Level 1 run to just after the first line cut (7 s). */
function afterCut(): { sim: Sim; line: number } {
  const def = firstCall();
  const sim = createGame(def);
  while (sim.time < 9) sim.step();
  sim.drain();
  const line = LINK_BASE + sim.links.findIndex((l) => l.id === 'line-east');
  return { sim, line };
}

/** Feed the nudger `seconds` of real time in 0.1 s frames. */
function idle(n: Nudger, seconds: number, selected = NONE, hints: 'full' | 'partial' | 'none' = 'full', running = true): void {
  for (let t = 0; t < seconds; t += 0.1) n.update(0.1, running, selected, hints);
}

describe('nudges', () => {
  test('level 1 nudges early', () => {
    expect(nudgeDelay(firstCall())).toBe(6);
  });

  test('trace, then tap ring on the root cause, then the action pulses', () => {
    const { sim, line } = afterCut();
    const n = new Nudger(sim, 6);
    idle(n, 5);
    expect(n.view).toBeNull();
    idle(n, 2);
    expect(n.view?.kind).toBe('trace');
    // from the silent district back to the cut line
    expect(n.view!.chain.length).toBeGreaterThan(1);
    expect(n.view!.chain[0]).toBeLessThan(LINK_BASE);
    expect(n.view!.chain[n.view!.chain.length - 1]).toBe(line);
    idle(n, 5);
    expect(n.view?.kind).toBe('tap');
    // selecting the line resets, then the repair action pulses if nothing happens
    idle(n, 1, line);
    expect(n.view).toBeNull();
    expect(n.pulse).toBe(false);
    idle(n, 3, line);
    expect(n.pulse).toBe(true);
  });

  test('acting or pausing stops the nudge from escalating', () => {
    const { sim } = afterCut();
    const n = new Nudger(sim, 6);
    idle(n, 8);
    expect(n.view?.kind).toBe('trace');
    n.touch();
    expect(n.view).toBeNull();
    idle(n, 30, NONE, 'full', false);
    expect(n.view).toBeNull();
  });

  test('no nudge once a crew is on the way', () => {
    const { sim, line } = afterCut();
    sim.queue({ t: 'dispatch', target: line, crew: 0, task: 'repair' });
    sim.step();
    const n = new Nudger(sim, 6);
    idle(n, 20);
    expect(n.view).toBeNull();
  });

  test('partial hints point at the broken thing, not its cause', () => {
    const { sim, line } = afterCut();
    const n = new Nudger(sim, 6);
    idle(n, 8, NONE, 'partial');
    expect(n.view?.kind).toBe('tap');
    expect(n.view!.chain.length).toBe(1);
    // the district that went quiet, not the line that caused it
    expect(n.view!.chain[0]).toBeLessThan(LINK_BASE);
  });

  test('hints off means no nudges', () => {
    const { sim } = afterCut();
    const n = new Nudger(sim, 6);
    idle(n, 30, NONE, 'none');
    expect(n.view).toBeNull();
  });
});
