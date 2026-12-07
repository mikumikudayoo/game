/**
 * Level 435, lesson: replication. Three database replicas, one on each of
 * three servers. Two of three is a majority. When two servers go down the
 * survivor can still answer, but its copy falls further behind every second
 * and it has no leader to write to. After repair the copy catches up
 * slowly, and answers stay stale until it does.
 *
 * Servers have fixed clocks (no drift): this map has no time server, and
 * the lesson is about the replicas, not the clocks.
 *
 * Beat 1: two servers fail together. Beat 2: a different pair fails.
 * Beat 3: a third pair fails while a line to the exchange is also cut.
 */
import { ScenarioBuilder } from '../../builder.ts';

export function replicationLesson() {
  const b = new ScenarioBuilder('main:0435', 'Falling Behind', {
    brief: 'New on this map: Database replicas.',
    seed: 4351, world: { w: 1300, h: 760 }, crews: 2, budget: 200, duration: 130, startHour: 18,
    hints: 'full', chapter: 6, level: 435, difficulty: 0.4, pressure: 0.4,
  });
  b.mechanics(
    'trunks', 'cells', 'routing', 'web', 'dns', 'monitoring', 'power', 'storage', 'shedding', 'priority', 'backup', 'flow', 'wear',
    'blackstart', 'compute', 'cooling', 'queues', 'memory', 'virtualization', 'cache', 'lb', 'certs', 'auth', 'keys', 'chain', 'time',
    'satellite', 'broadcast', 'consensus', 'replication',
  );
  b.region(0, 'Saltmarsh', 0, 0, 1300, 760);
  // telecom
  b.node('ex', 'exchange', 440, 380, { name: 'Saltmarsh Exchange', scale: 1.2 });
  b.node('rtr', 'router', 700, 380, { name: 'Core Router', scale: 1.4 });
  const ds: [string, string, number, number][] = [
    ['d1', 'Reed Lane', 250, 170],
    ['d2', 'Pier Road', 520, 130],
    ['d3', 'Salt Works', 250, 600],
    ['d4', 'Marsh End', 520, 630],
  ];
  for (const [id, name, x, y] of ds) {
    b.node(id, 'district', x, y, { name, scale: 1.1 });
    b.link('ex', id, 'fiber', { id: `line-${id}` });
  }
  b.link('ex', 'rtr', 'fiber', { id: 'fiber-core', cap: 600 });
  // compute: three servers, each runs the app and one database replica
  b.node('lb', 'lb', 900, 380, { name: 'Edge LB' });
  b.link('rtr', 'lb', 'fiber', { id: 'fiber-lb', cap: 600 });
  b.node('chl', 'chiller', 1240, 380, { name: 'Chiller' });
  const sv: [string, string, number, number][] = [
    ['s1', 'Rack 1', 1080, 170],
    ['s2', 'Rack 2', 1130, 380],
    ['s3', 'Rack 3', 1080, 590],
  ];
  for (const [id, name, x, y] of sv) {
    b.node(id, 'server', x, y, { name, units: [{ svc: 'app' }, { svc: 'db', cluster: 'records' }], drift: 0 });
    b.link('rtr', id, 'fiber', { id: `fiber-${id}`, cap: 600 });
    b.link('chl', id, 'coolant');
  }
  b.node('depot', 'depot', 900, 640, { name: 'Depot' });
  // power
  b.node('plant', 'plant', 100, 380, { name: 'Saltmarsh Plant', scale: 0.9 });
  b.node('sub', 'substation', 310, 380, { name: 'Town Substation', scale: 1.8 });
  b.link('plant', 'sub', 'hv', { id: 'hv-plant' });
  for (const id of ['d1', 'd2', 'd3', 'd4', 'ex', 'rtr', 'lb', 's1', 's2', 's3', 'chl']) b.link('sub', id, 'power');
  // events
  b.event({ t: 12, kind: 'damage', node: 's2', amount: 1 });
  b.event({ t: 12, kind: 'damage', node: 's3', amount: 1 });
  b.event({ t: 60, kind: 'damage', node: 's1', amount: 1 });
  b.event({ t: 60, kind: 'damage', node: 's3', amount: 1 });
  b.event({ t: 100, kind: 'cut', link: 'line-d3' });
  b.event({ t: 102, kind: 'damage', node: 's1', amount: 1 });
  b.event({ t: 102, kind: 'damage', node: 's2', amount: 1 });
  b.objective({ kind: 'uptime', target: 0.8 });
  b.objective({ kind: 'recover', target: 'records', condition: 'majority', after: 12, label: 'Reconnect a majority of the database replicas' });
  return b.build();
}
