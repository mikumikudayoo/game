/**
 * Late-game showcase: a city served from a datacenter whose every layer
 * depends on another. Power feeds chillers feed hosts; hosts run the app,
 * cache, database cluster and auth; certificates come from an issuing CA
 * signed by an offline root; clocks follow a GPS-disciplined time server.
 */
import { ScenarioBuilder } from '../builder.ts';

export function datacenter() {
  const b = new ScenarioBuilder('showcase:datacenter', 'Cold Aisle', {
    brief: 'A storm is coming, a deploy went out at noon, and the certificates are older than anyone remembers.',
    seed: 8810, world: { w: 2400, h: 1400 }, crews: 3, budget: 400, duration: 240, startHour: 11,
    hints: 'partial', chapter: 9, level: 850, difficulty: 0.85,
  });
  b.mechanics('routing', 'web', 'dns', 'power', 'storage', 'shedding', 'backup', 'flow', 'cooling', 'compute', 'queues',
    'memory', 'virtualization', 'cache', 'lb', 'certs', 'auth', 'keys', 'chain', 'time', 'satellite', 'consensus',
    'replication', 'deadlock', 'cells', 'priority', 'monitoring', 'wear', 'srlg');
  b.automation('ufls');
  b.region(0, 'Datacenter Campus', 0, 0, 1100, 1400);
  b.region(1, 'Metro', 1100, 0, 1300, 1400);
  // ---- power
  b.node('plant', 'plant', 140, 200, { name: 'North Plant', scale: 1.2 });
  b.node('wind', 'wind', 140, 620, { name: 'Ridge Wind' });
  b.node('batt', 'battery', 160, 1000, { name: 'Campus Battery', soc: 0.9 });
  b.node('subA', 'substation', 470, 380, { name: 'Campus Sub A', scale: 1.4 });
  b.node('subB', 'substation', 470, 880, { name: 'Campus Sub B', scale: 1.2 });
  b.node('subM', 'substation', 1500, 600, { name: 'Metro Sub', scale: 1.6 });
  b.link('plant', 'subA', 'hv');
  b.link('wind', 'subA', 'power');
  b.link('batt', 'subB', 'power');
  b.link('subA', 'subB', 'power', { id: 'tie-ab' });
  b.link('subA', 'subM', 'hv', { id: 'hv-metro-n' });
  b.link('subB', 'subM', 'hv', { id: 'hv-metro-s' });
  // ---- cooling + hosts
  b.node('chill1', 'chiller', 760, 300, { name: 'Chiller 1' });
  b.node('chill2', 'chiller', 760, 1080, { name: 'Chiller 2' });
  b.link('subA', 'chill1', 'power');
  b.link('subB', 'chill2', 'power');
  const hosts: [string, string, number, number, string, { svc: string; cluster?: string }[]][] = [
    ['h1', 'Rack 1', 640, 520, 'subA', [{ svc: 'app' }, { svc: 'db', cluster: 'users' }]],
    ['h2', 'Rack 2', 880, 520, 'subA', [{ svc: 'app' }, { svc: 'cache' }]],
    ['h3', 'Rack 3', 640, 780, 'subB', [{ svc: 'db', cluster: 'users' }, { svc: 'auth' }]],
    ['h4', 'Rack 4', 880, 780, 'subB', [{ svc: 'db', cluster: 'users' }, { svc: 'auth' }]],
  ];
  for (const [id, name, x, y, sub, units] of hosts) {
    b.node(id, 'server', x, y, { name, units, certExp: id === 'h3' ? 95 : 400, issuer: 'ca', drift: id === 'h4' ? 0.03 : undefined });
    b.link(sub, id, 'power');
    b.link(y < 650 ? 'chill1' : 'chill2', id, 'coolant');
  }
  b.node('gen1', 'genset', 980, 650, { name: 'Rack Diesel' });
  b.link('gen1', 'h2', 'power');
  b.link('gen1', 'h4', 'power');
  b.node('sto', 'storage', 420, 650, { name: 'Storage Array' });
  b.link('subB', 'sto', 'power');
  // ---- network
  b.node('core', 'router', 760, 650, { name: 'DC Core', scale: 1.6 });
  b.link('subA', 'core', 'power');
  for (const [id] of hosts) b.link('core', id, 'fiber');
  b.link('core', 'sto', 'fiber');
  b.node('lb', 'lb', 1030, 420, { name: 'Edge LB' });
  b.link('subA', 'lb', 'power');
  b.link('core', 'lb', 'fiber');
  b.node('dns', 'dns', 1180, 300, { name: 'Resolver' });
  b.link('subM', 'dns', 'power');
  b.node('root', 'rootdns', 1900, 140, { name: 'Root Servers' });
  b.link('subM', 'root', 'power');
  b.node('metro', 'router', 1460, 380, { name: 'Metro Router', scale: 1.4 });
  b.link('subM', 'metro', 'power');
  b.link('lb', 'metro', 'fiber', { id: 'fiber-dc-north', srlg: 'river-crossing' });
  b.link('core', 'metro', 'fiber', { id: 'fiber-dc-south', srlg: 'river-crossing' });
  b.link('metro', 'dns', 'fiber');
  b.link('metro', 'root', 'fiber');
  // ---- trust and time
  b.node('ca', 'ica', 420, 140, { name: 'Issuing CA', certExp: 600 });
  b.link('subA', 'ca', 'power');
  b.link('core', 'ca', 'fiber');
  b.node('rootca', 'rootca', 140, 1300, { name: 'Vault Root CA' });
  b.node('ntp', 'timesrv', 1020, 900, { name: 'Time Server' });
  b.link('subB', 'ntp', 'power');
  b.link('core', 'ntp', 'fiber');
  b.node('sat', 'satgs', 1040, 1220, { name: 'Ground Station' });
  b.link('subB', 'sat', 'power');
  b.link('core', 'sat', 'fiber');
  b.node('sat2', 'satgs', 2260, 1250, { name: 'Metro Uplink' });
  b.link('subM', 'sat2', 'power');
  b.node('noc', 'noc', 300, 1180, { name: 'NOC' });
  b.link('subB', 'noc', 'power');
  b.link('core', 'noc', 'fiber');
  // ---- metro consumers
  b.node('ex', 'exchange', 1700, 900, { name: 'Metro Exchange', scale: 1.5 });
  b.link('subM', 'ex', 'power');
  b.link('metro', 'ex', 'fiber');
  b.link('ex', 'sat2', 'fiber');
  b.node('tw1', 'tower', 1700, 420, { name: 'Tower North' });
  b.node('tw2', 'tower', 2050, 780, { name: 'Tower East' });
  b.link('subM', 'tw1', 'power');
  b.link('subM', 'tw2', 'power');
  b.link('metro', 'tw1', 'fiber');
  b.link('ex', 'tw2', 'fiber');
  const ds: [string, string, number, number, number][] = [
    ['m1', 'Uptown', 1560, 160, 1.3], ['m2', 'Financial', 1880, 420, 1.5], ['m3', 'Lakeside', 2200, 560, 1],
    ['m4', 'Midtown', 1450, 820, 1.4], ['m5', 'Eastend', 2100, 1000, 1.1], ['m6', 'Southside', 1600, 1220, 1.2],
  ];
  for (const [id, name, x, y, scale] of ds) {
    b.node(id, 'district', x, y, { name, scale, biz: id === 'm2' ? 0.9 : 0.35 });
    b.link('subM', id, 'power');
    b.link('ex', id, 'copper');
  }
  b.node('hosp', 'hospital', 1880, 1180, { name: 'Metro General' });
  b.link('subM', 'hosp', 'power');
  b.link('ex', 'hosp', 'copper');
  b.node('dep1', 'depot', 560, 1250, { name: 'Campus Depot' });
  b.node('dep2', 'depot', 1320, 1080, { name: 'Metro Depot' });
  // ---- the shift
  b.event({ t: 8, kind: 'deploy', node: 'h2', svc: 'app' });
  b.event({ t: 40, kind: 'storm', region: 1, dur: 70, power: 0.8, warn: 15 });
  b.event({ t: 62, kind: 'damage', node: 'chill1', amount: 1 });
  b.event({ t: 120, kind: 'gpsLoss', dur: 90, warn: 10 });
  b.event({ t: 150, kind: 'srlgCut', srlg: 'river-crossing' });
  b.event({ t: 185, kind: 'surge', region: 1, dur: 40, mult: 1.5, svc: 'web' });
  b.objective({ kind: 'uptime', target: 0.82 });
  b.objective({ kind: 'protect', nodes: ['hosp'], min: 0.6, grace: 15 });
  b.objective({ kind: 'quorum', cluster: 'users', min: 25, primary: false });
  return b.build();
}
