/**
 * Level 455, lesson: deadlocks. One small database host. When a rush of
 * traffic keeps it near its limit, heavy writes can lock it up: it stops
 * answering until someone aborts the stuck transactions. Nothing is broken
 * physically, so a crew cannot help.
 *
 * Each surge pushes the database close to its limit, and the (seeded) chance
 * of a lock-up is high for as long as it stays there. The seed is chosen so
 * a lock-up lands inside every surge.
 *
 * Servers have fixed clocks (no drift): this map has no time server, and
 * the lesson is about the database, not the clocks.
 *
 * Beat 1: a surge on its own. Beat 2: another surge. Beat 3: a surge while a
 * line to the exchange is also cut.
 */
import { ScenarioBuilder } from '../../builder.ts';

export function deadlockLesson(seed = 2) {
  const b = new ScenarioBuilder('main:0455', 'Locked Up', {
    brief: 'New on this map: Database locks.',
    seed, world: { w: 1300, h: 760 }, crews: 2, budget: 200, duration: 130, startHour: 18.3, dayLength: 1920,
    hints: 'full', chapter: 6, level: 455, difficulty: 0.4, pressure: 0.4,
  });
  b.mechanics(
    'trunks', 'cells', 'routing', 'web', 'dns', 'monitoring', 'power', 'storage', 'shedding', 'priority', 'backup', 'flow', 'wear',
    'blackstart', 'compute', 'cooling', 'queues', 'memory', 'virtualization', 'cache', 'lb', 'certs', 'auth', 'keys', 'chain', 'time',
    'satellite', 'broadcast', 'consensus', 'replication', 'deadlock',
  );
  b.region(0, 'Cinder Bay', 0, 0, 1300, 760);
  // telecom
  b.node('ex', 'exchange', 440, 380, { name: 'Cinder Exchange', scale: 1.2 });
  b.node('rtr', 'router', 700, 380, { name: 'Core Router', scale: 1.4 });
  const ds: [string, string, number, number][] = [
    ['d1', 'Slag Hill', 250, 170],
    ['d2', 'Ferry Road', 520, 130],
    ['d3', 'Kelp Yard', 250, 600],
    ['d4', 'Tide End', 520, 630],
  ];
  for (const [id, name, x, y] of ds) {
    b.node(id, 'district', x, y, { name, scale: 0.55 });
    b.link('ex', id, 'fiber', { id: `line-${id}` });
  }
  b.link('ex', 'rtr', 'fiber', { id: 'fiber-core', cap: 600 });
  // compute: an app server and a small database host
  b.node('lb', 'lb', 900, 380, { name: 'Edge LB' });
  b.link('rtr', 'lb', 'fiber', { id: 'fiber-lb', cap: 600 });
  b.node('chl', 'chiller', 1240, 380, { name: 'Chiller' });
  b.node('app', 'server', 1100, 220, { name: 'App Server', units: [{ svc: 'app' }], drift: 0 });
  b.node('dbh', 'server', 1100, 540, { name: 'Database Host', scale: 0.11, units: [{ svc: 'db' }], drift: 0 });
  for (const id of ['app', 'dbh']) {
    b.link('rtr', id, 'fiber', { id: `fiber-${id}`, cap: 600 });
    b.link('chl', id, 'coolant');
  }
  b.node('depot', 'depot', 900, 640, { name: 'Depot' });
  // power
  b.node('plant', 'plant', 100, 380, { name: 'Cinder Plant', scale: 0.9 });
  b.node('sub', 'substation', 310, 380, { name: 'Town Substation', scale: 1.8 });
  b.link('plant', 'sub', 'hv', { id: 'hv-plant' });
  for (const id of ['d1', 'd2', 'd3', 'd4', 'ex', 'rtr', 'lb', 'app', 'dbh', 'chl']) b.link('sub', id, 'power');
  // events
  b.event({ t: 5, kind: 'surge', region: 0, dur: 34, mult: 1.5, svc: 'web' });
  b.event({ t: 58, kind: 'surge', region: 0, dur: 34, mult: 1.5, svc: 'web' });
  b.event({ t: 94, kind: 'surge', region: 0, dur: 34, mult: 1.5, svc: 'web' });
  b.event({ t: 96, kind: 'cut', link: 'line-d3' });
  b.objective({ kind: 'uptime', target: 0.8 });
  b.objective({ kind: 'recover', target: 'dbh', condition: 'unlocked', after: 5, svc: 'db', label: 'Release the stuck database transactions' });
  return b.build();
}
