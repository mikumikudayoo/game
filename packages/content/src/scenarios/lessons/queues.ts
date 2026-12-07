/**
 * Level 220, lesson: queues. One web host serves the town. When demand
 * outruns it, the queue fills with old requests and the host answers
 * requests nobody is waiting for any more. Nothing is explained; the player
 * learns that the host's queue policy and admission limit are the tools.
 *
 * Beat 1: a surge on its own. Beat 2: a second, longer surge. Beat 3: a surge
 * while a line to the exchange is also cut.
 */
import { ScenarioBuilder } from '../../builder.ts';

export function queuesLesson() {
  const b = new ScenarioBuilder('main:0220', 'Rush Hour', {
    brief: 'New on this map: Web Host queues.',
    seed: 2201, world: { w: 1300, h: 760 }, crews: 2, budget: 200, duration: 130, startHour: 18,
    hints: 'full', chapter: 4, level: 220, difficulty: 0.3, pressure: 0.4,
  });
  b.mechanics('trunks', 'cells', 'routing', 'web', 'dns', 'monitoring', 'power', 'storage', 'shedding', 'priority', 'backup', 'flow', 'wear', 'blackstart', 'compute', 'cooling', 'queues');
  b.region(0, 'Millbrook', 0, 0, 1300, 760);
  // telecom
  b.node('ex', 'exchange', 560, 380, { name: 'Millbrook Exchange', scale: 1.2 });
  b.node('rtr', 'router', 800, 380, { name: 'Core Router' });
  b.node('web', 'webhost', 1030, 380, { name: 'Town Portal', scale: 0.7 });
  const ds: [string, string, number, number][] = [
    ['d1', 'Mill Row', 330, 170],
    ['d2', 'Chapel Hill', 640, 130],
    ['d3', 'Quayside', 330, 590],
    ['d4', 'Tannery', 640, 630],
  ];
  for (const [id, name, x, y] of ds) {
    b.node(id, 'district', x, y, { name, scale: 1.1 });
    b.link('ex', id, 'fiber', { id: `line-${id}` });
  }
  b.link('ex', 'rtr', 'fiber', { id: 'fiber-core', cap: 600 });
  b.link('rtr', 'web', 'fiber', { id: 'fiber-web', cap: 600 });
  b.node('chl', 'chiller', 1030, 200, { name: 'Portal Chiller' });
  b.link('chl', 'web', 'coolant');
  b.node('depot', 'depot', 1100, 640, { name: 'Depot' });
  // power
  b.node('plant', 'plant', 110, 380, { name: 'Millbrook Plant', scale: 0.8 });
  b.node('sub', 'substation', 400, 380, { name: 'Town Substation', scale: 1.6 });
  b.link('plant', 'sub', 'hv', { id: 'hv-plant' });
  for (const id of ['d1', 'd2', 'd3', 'd4', 'ex', 'rtr', 'web', 'chl']) b.link('sub', id, 'power');
  // events
  b.event({ t: 12, kind: 'surge', region: 0, dur: 36, mult: 3, svc: 'web' });
  b.event({ t: 62, kind: 'surge', region: 0, dur: 36, mult: 3, svc: 'web' });
  b.event({ t: 104, kind: 'cut', link: 'line-d3' });
  b.event({ t: 102, kind: 'surge', region: 0, dur: 28, mult: 3, svc: 'web' });
  b.objective({ kind: 'uptime', target: 0.82 });
  b.objective({ kind: 'recover', target: 'web', condition: 'queue', after: 12, svc: 'web', label: 'Limit admission or serve fresh requests first at Town Portal' });
  return b.build();
}
