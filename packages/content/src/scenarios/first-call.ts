/**
 * Level 1. Understandable in seconds: one exchange, three districts, a line
 * goes down, you send the crew.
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
  b.tutorial([
    { id: 'hello', when: 'start', text: 'Each district needs a working line to the exchange. Glowing lines are healthy.', dur: 6, until: 'time' },
    { id: 'cut', when: 'incident', focus: 'line-east', text: 'A line is down and Eastgate has gone quiet. Tap the broken line.', until: 'select' },
    { id: 'send', when: 'selected', text: 'Tap the wrench to send your crew.', until: 'dispatch' },
    { id: 'drive', when: 'dispatched', text: 'The crew drives out, then repairs on site. Physical damage always needs a crew.', until: 'repair' },
    { id: 'done', when: 'repaired', text: 'Restored. Faults can come at any time, so keep an eye on the whole board.', dur: 6, until: 'time' },
  ]);
  return b.build();
}
