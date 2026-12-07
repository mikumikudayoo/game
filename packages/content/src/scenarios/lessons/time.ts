/**
 * Level 362, lesson: clock sync. The app server and the login server must
 * agree on the time to talk to each other. The time server keeps them
 * agreeing. When it goes down their clocks run apart, and a few seconds
 * later the servers stop trusting each other.
 *
 * The two servers start with clocks that run fast and slow (explicit drift),
 * so the failure shows within seconds of the time server going down instead
 * of minutes. Nothing is explained; the incident chain points at the time
 * server and its repair puts the clocks back together.
 *
 * Beat 1: the time server fails alone. Beat 2: it fails again mid-shift.
 * Beat 3: it fails while a line to the exchange is also cut.
 */
import { ScenarioBuilder } from '../../builder.ts';

export function timeLesson() {
  const b = new ScenarioBuilder('main:0362', 'Out of Step', {
    brief: 'New on this map: Time Server.',
    seed: 3621, world: { w: 1300, h: 760 }, crews: 2, budget: 200, duration: 130, startHour: 18,
    hints: 'full', chapter: 5, level: 362, difficulty: 0.35, pressure: 0.4,
  });
  b.mechanics(
    'trunks', 'cells', 'routing', 'web', 'dns', 'monitoring', 'power', 'storage', 'shedding', 'priority', 'backup', 'flow', 'wear',
    'blackstart', 'compute', 'cooling', 'queues', 'memory', 'virtualization', 'cache', 'lb', 'certs', 'auth', 'keys', 'chain', 'time',
  );
  b.region(0, 'Harrow Vale', 0, 0, 1300, 760);
  // telecom
  b.node('ex', 'exchange', 480, 380, { name: 'Harrow Exchange', scale: 1.2 });
  b.node('rtr', 'router', 740, 380, { name: 'Core Router', scale: 1.4 });
  const ds: [string, string, number, number][] = [
    ['d1', 'Weaver Row', 270, 170],
    ['d2', 'Kiln Street', 560, 130],
    ['d3', 'Low Wharf', 270, 600],
    ['d4', 'Ash Cross', 560, 630],
  ];
  for (const [id, name, x, y] of ds) {
    b.node(id, 'district', x, y, { name, scale: 1.1 });
    b.link('ex', id, 'fiber', { id: `line-${id}` });
  }
  b.link('ex', 'rtr', 'fiber', { id: 'fiber-core', cap: 600 });
  // compute: the app server and the login server (opposite clock drift)
  b.node('lb', 'lb', 960, 380, { name: 'Edge LB' });
  b.node('srvA', 'server', 1130, 250, { name: 'App Server', units: [{ svc: 'app' }], drift: 0.3 });
  b.node('srvB', 'server', 1130, 520, { name: 'Login Server', units: [{ svc: 'auth' }], drift: -0.3 });
  b.node('chl', 'chiller', 1200, 380, { name: 'Chiller' });
  b.link('rtr', 'lb', 'fiber', { id: 'fiber-lb', cap: 600 });
  b.link('rtr', 'srvA', 'fiber', { id: 'fiber-app', cap: 600 });
  b.link('rtr', 'srvB', 'fiber', { id: 'fiber-login', cap: 600 });
  b.link('chl', 'srvA', 'coolant');
  b.link('chl', 'srvB', 'coolant');
  // time
  b.node('ntp', 'timesrv', 740, 160, { name: 'Time Server' });
  b.link('rtr', 'ntp', 'fiber', { id: 'fiber-ntp', cap: 600 });
  b.node('depot', 'depot', 1100, 680, { name: 'Depot' });
  // power
  b.node('plant', 'plant', 110, 380, { name: 'Harrow Plant', scale: 0.9 });
  b.node('sub', 'substation', 330, 380, { name: 'Town Substation', scale: 1.8 });
  b.link('plant', 'sub', 'hv', { id: 'hv-plant' });
  for (const id of ['d1', 'd2', 'd3', 'd4', 'ex', 'rtr', 'lb', 'srvA', 'srvB', 'chl', 'ntp']) b.link('sub', id, 'power');
  // events
  b.event({ t: 12, kind: 'damage', node: 'ntp', amount: 1 });
  b.event({ t: 62, kind: 'damage', node: 'ntp', amount: 1 });
  b.event({ t: 100, kind: 'cut', link: 'line-d3' });
  b.event({ t: 102, kind: 'damage', node: 'ntp', amount: 1 });
  b.objective({ kind: 'uptime', target: 0.8 });
  b.objective({ kind: 'recover', target: 'ntp', condition: 'online', after: 12, label: 'Bring the time server back online' });
  return b.build();
}
