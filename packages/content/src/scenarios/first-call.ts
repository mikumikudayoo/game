/**
 * Level 1. Understandable in seconds: one exchange, three districts, a line
 * goes down, you send the crew.
 *
 * There is no text tutorial. Eastgate goes dark at 7 s with nothing else on
 * the board, so the broken line is the only thing that looks wrong. If the
 * player does nothing, the client's nudges (nudge.ts) trace from Eastgate to
 * the line, then show a tap ring on it, then pulse the repair action. The
 * second cut, at 31 s, checks that the idea stuck: same fault, other side.
 */
import { ScenarioBuilder } from '../builder.ts';

export function firstCall() {
  const b = new ScenarioBuilder('main:0001', 'First Call', {
    brief: 'Three districts, one telephone exchange. Keep the phones working.',
    seed: 1001, world: { w: 1400, h: 800 }, crews: 1, budget: 100, duration: 55, startHour: 10,
    hints: 'full', chapter: 1, level: 1, difficulty: 0, pressure: 0.45,
  });
  b.region(0, 'Old Town', 0, 0, 1400, 800);
  b.node('ex', 'exchange', 700, 400, { name: 'Central Exchange' });
  b.node('north', 'district', 420, 210, { name: 'Northside', scale: 1 });
  b.node('east', 'district', 1010, 260, { name: 'Eastgate', scale: 1 });
  b.node('river', 'district', 470, 610, { name: 'Riverside', scale: 1 });
  b.node('depot', 'depot', 1040, 600, { name: 'Depot' });
  b.link('ex', 'north', 'copper', { id: 'line-north' });
  b.link('ex', 'east', 'copper', { id: 'line-east' });
  b.link('ex', 'river', 'copper', { id: 'line-river' });
  b.event({ t: 7, kind: 'cut', link: 'line-east' });
  b.event({ t: 31, kind: 'cut', link: 'line-river' });
  b.objective({ kind: 'uptime', target: 0.75, label: 'Keep phone service above 75%' });
  return b.build();
}
