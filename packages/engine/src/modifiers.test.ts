import { expect, test } from 'bun:test';
import { ScenarioBuilder } from '../../content/src/builder.ts';
import { datacenter } from '../../content/src/scenarios/datacenter.ts';
import { LocalDriver } from '../../client/src/driver.ts';
import { StatusDelay } from '../../client/src/delay.ts';
import {
  checkModifiers, createGame, jobDuration, LINK_BASE, MODIFIERS, MODIFIER_PRESETS,
  nodePowerDemand, NF, Reason, recordReplay, stateHash, verifyReplay, type ScenarioDef, type Sim,
} from './index.ts';
import { fireEvent } from './systems/hazards.ts';

function city(scale = 1): ScenarioDef {
  const b = new ScenarioBuilder('test:mods', 'Telephone shift', {
    budget: 80, crews: 3, duration: 80, tags: ['sandbox'],
  }).region(0, 'City', 0, 0, 1000, 1000)
    .node('depot', 'depot', 30, 30).node('ex', 'exchange', 300, 30).node('d', 'district', 400, 30, { scale });
  b.link('ex', 'd', 'copper', { id: 'line' });
  return b.build();
}

function compare(id: string, def: ScenarioDef, run: (s: Sim) => number): [number, number] {
  return [run(createGame(def)), run(createGame(def, [id]))];
}

for (const [id, factor] of [['overclock', 1.5], ['hyperdrive', 2.5], ['calm', 0.6]] as const) {
  test(id + ' changes real-time pacing without changing simulation tick duration', () => {
    const s = createGame(city(), [id]);
    const driver = new LocalDriver(s);
    for (let f = 0; f < 120; f++) driver.advance(1 / 60, checkModifiers([id]).speed);
    expect(Math.abs(s.tick - 40 * factor)).toBeLessThanOrEqual(1);
    expect(s.dt).toBe(1 / 20);
  });
}

test('Information Decay hides the latest board report for three simulation seconds', () => {
  const s = createGame(city(), ['decay']);
  const d = new StatusDelay(s, s.params.telemetryDelay);
  d.record();
  fireEvent(s, { t: 0, kind: 'cut', link: 'line' });
  s.step();
  d.record();
  expect(d.link(0).sev).toBe(0);
  s.run(60);
  d.record();
  expect(d.link(0).kind).toBe(Reason.LinkDown);
});

test('Budget Cuts, Open Checkbook and Austerity change resources available during play', () => {
  const def = city();
  const standard = createGame(def);
  const cuts = createGame(def, ['budget']);
  expect(cuts.crews.length).toBe(standard.crews.length - 1);
  expect(cuts.budget).toBe(standard.budget / 2);
  expect(createGame(def, ['unlimited']).budget).toBe(standard.budget * 100);
  const [normal, austere] = compare('austerity', def, s => { s.run(30); return s.budget; });
  expect(austere).toBe(standard.budget);
  expect(normal).toBeGreaterThan(austere);
});

test('Old Trucks slows travel while Bureaucracy extends the on-site repair', () => {
  const def = city();
  const distance = (s: Sim) => {
    fireEvent(s, { t: 0, kind: 'cut', link: 'line' });
    const origin = s.crews[0]!.x;
    expect(s.queue({ t: 'dispatch', crew: 0, target: LINK_BASE })).toBeNull();
    s.run(10);
    return s.crews[0]!.x - origin;
  };
  const [normal, slow] = compare('trucks', def, distance);
  expect(slow).toBeCloseTo(normal * 0.6);
  const [fast, permits] = compare('bureaucracy', def, s => jobDuration(s, LINK_BASE, 'repair'));
  expect(permits).toBeGreaterThan(fast + 4);
});

test('Obsolete Hardware introduces wear and Permanent Damage changes repair eligibility', () => {
  const base = city();
  const old = createGame(base, ['obsolete']);
  expect(old.has('wear')).toBe(true);
  old.run(20);
  expect(old.node('ex').wear).toBeGreaterThan(0.35);
  let destroyed = 0;
  let repairable = 0;
  for (let seed = 0; seed < 20; seed++) {
    const s = createGame({ ...base, seed }, ['permanent']);
    fireEvent(s, { t: 0, kind: 'damage', node: 'ex', amount: 1 });
    const response = s.queue({ t: 'dispatch', target: s.node('ex').i });
    if (s.node('ex').faults & NF.DESTROYED) {
      expect(response).toContain('destroyed');
      destroyed++;
    } else {
      expect(response).toBeNull();
      repairable++;
    }
  }
  expect(Math.min(destroyed, repairable)).toBeGreaterThan(0);
});

test('Domino Effect amplifies pickup demand and No Redundancy removes reserves', () => {
  const def = datacenter();
  const [normal, surge] = compare('domino', def, s => {
    s.node('h1').cold = 8;
    return nodePowerDemand(s, s.node('h1').i);
  });
  expect(surge).toBeGreaterThan(normal);
  const noBackup = createGame(def, ['noredundancy']);
  expect(noBackup.nodeIndex.has('batt')).toBe(false);
  expect(noBackup.nodeIndex.has('gen1')).toBe(false);
  expect(noBackup.node('h1').ups).toBe(0);
});

test('Murphy pairs scheduled incidents with a real secondary line cut', () => {
  const def = city();
  def.events = [{ t: 1, kind: 'damage', node: 'ex', amount: 0.2 }];
  const [regular, paired] = compare('murphy', def, s => { s.run(170); return s.link('line').hp; });
  expect(regular).toBe(1);
  expect(paired).toBe(0);
  expect(def.events).toHaveLength(1);
});

test('Thin Margins lowers delivered power under load', () => {
  const b = new ScenarioBuilder('test:capacity', 'Capacity').mechanics('power')
    .node('hydro', 'hydro', 10, 10, { scale: 0.05 }).node('ex', 'exchange', 40, 10);
  b.link('hydro', 'ex', 'power');
  const [normal, thin] = compare('margins', b.build(), s => { s.run(10); return s.node('ex').pwr; });
  expect(normal).toBe(1);
  expect(thin).toBeCloseTo(0.85);
});

test('Heat Dome reduces cooling and Storm Season creates active regional weather', () => {
  const def = datacenter();
  const [normal, dome] = compare('heatdome', def, s => {
    s.run(2);
    return s.node('chill1').load;
  });
  expect(dome).toBeGreaterThan(normal);
  const season = createGame(city(), ['stormseason']);
  const e = season.events.find(e => e.kind === 'storm')!;
  season.run(Math.ceil(e.t / season.dt) + 1);
  expect(season.eventActive('storm', 0)).toBeTruthy();
});

test('Trust Nobody rejects expired certificates on ordinary application hops', () => {
  const b = new ScenarioBuilder('test:strict', 'Strict').mechanics('routing','web','compute','certs','lb')
    .node('lb','lb',0,0).node('app','server',60,0,{units:[{svc:'app'}],certExp:0}).node('d','district',30,20);
  b.link('lb','app','fiber');
  b.link('lb','d','fiber');
  const [normal, strict] = compare('trustnobody', b.build(), s => { s.run(10); return s.units[s.node('lb').units[0]!]!.q; });
  expect(normal).toBeGreaterThan(0.9);
  expect(strict).toBeLessThan(0.1);
});

test('Short-Lived Certs halves renewal terms and Key Burn ages busy keys faster', () => {
  const def = datacenter();
  const [normal, short] = compare('shortcerts', def, s => {
    expect(s.queue({ t:'renew', node:s.node('h3').i })).toBeNull();
    s.run(62);
    return s.node('h3').certExp;
  });
  expect(normal - short).toBeCloseTo(120);
  const [base, burn] = compare('keyburn', def, s => {
    s.run(30);
    return s.units.filter(u => u.svc === 'db').reduce((sum,u) => sum + u.keyAge, 0);
  });
  expect(burn).toBeCloseTo(2 * base, 7);
  expect(base).toBeGreaterThan(0);
});

test('Drifting Clocks and Memory Pressure alter drift and live memory use', () => {
  const b = new ScenarioBuilder('test:clock', 'Clock').mechanics('time','memory','compute')
    .node('rack','server',0,0,{drift:0.02,units:[{svc:'app'}]});
  b.event({t:0,kind:'leak',node:'rack',rate:0.01});
  const def = b.build();
  const [normal, drift] = compare('drift', def, s => { s.run(20); return s.node('rack').skew; });
  expect(drift).toBeCloseTo(normal * 2.5, 7);
  expect(normal).toBeGreaterThan(0);
  const [mem, pressure] = compare('mempressure', def, s => { s.run(20); return s.units[0]!.mem; });
  expect(pressure).toBeGreaterThan(mem);
});

test('Retry Storms amplifies failed demand and Rush Hour raises initial demand', () => {
  const [retry, storm] = compare('retrystorm', city(24), s => { s.run(20); return s.units[0]!.demand; });
  expect(storm).toBeGreaterThan(retry);
  const [normal, rush] = compare('rushhour', city(), s => { s.run(10); return s.units[0]!.demand; });
  expect(rush).toBeCloseTo(normal * 1.35, 5);
});

test('Lazy Health Checks delays removal of a stopped backend', () => {
  const [normal, slow] = compare('slowhealth', datacenter(), s => {
    s.step();
    const unit = s.node('h1').units[0]!;
    expect(s.queue({t:'stop',unit})).toBeNull();
    s.run(70);
    return s.routing.healthy[unit]!;
  });
  expect(normal).toBe(0);
  expect(slow).toBe(1);
});

test('Split Votes keeps a majority waiting longer for a new leader', () => {
  const [normal, split] = compare('splitvote', datacenter(), s => {
    s.run(3);
    const leader = s.units.find(u => u.svc === 'db' && u.role === 1)!;
    expect(s.queue({t:'stop',unit:leader.i})).toBeNull();
    s.run(100);
    return s.units.filter(u => u.role === 1).length;
  });
  expect(normal).toBe(1);
  expect(split).toBe(0);
});

test('Gone Viral raises actual demand on a basic telephone map', () => {
  const def = city();
  const viral = createGame(def, ['viral']);
  const e = viral.events.find(e => e.kind === 'surge')!;
  const ticks = Math.ceil(e.t / viral.dt) + 2;
  viral.run(ticks);
  const normal = createGame(def);
  normal.run(ticks);
  expect(viral.units[0]!.demand).toBeGreaterThan(1.5 * normal.units[0]!.demand);
});

test('Iron Operator disables pausing and Entropy Incarnate dispatches crises during a quiet shift', () => {
  const iron = createGame(city(), ['iron']);
  expect(new LocalDriver(iron, {iron: iron.params.iron}).canPause).toBe(false);
  const [normal, entropy] = compare('entropy', city(), s => { s.run(650); return s.director.count; });
  expect(normal).toBe(0);
  expect(entropy).toBe(1);
});

test('Gentle Shift retains more trust after the same interrupted service', () => {
  const [normal, gentle] = compare('gentle', city(), s => {
    fireEvent(s, { t:0, kind:'cut',link:'line' });
    s.run(120);
    return s.trust;
  });
  expect(gentle).toBeGreaterThan(normal);
});

test('presets have deterministic combined effects, distinct categories and honest score multipliers', () => {
  for (const preset of MODIFIER_PRESETS) {
    const def = datacenter();
    const mods = preset.ids;
    const chk = checkModifiers(mods, def.mechanics);
    expect(chk.ok).toBe(true);
    expect(chk.key).toBe([...mods].sort().join('+'));
    const s = createGame(def, mods);
    s.run(10);
    const replay = recordReplay(s, mods);
    const again = verifyReplay(def, replay);
    expect(again.ok).toBe(true);
    expect(stateHash(again.sim)).toBe(stateHash(s));
  }
  expect(checkModifiers(['shortcerts'], ['basics']).mult).toBe(1);
  expect(checkModifiers(['overclock','hyperdrive']).ok).toBe(false);
  expect(checkModifiers(['unlimited','budget']).ok).toBe(false);
  expect(checkModifiers(['iron','gentle']).ok).toBe(false);
  expect(checkModifiers(['calm']).ranked).toBe(false);
  expect(checkModifiers(['does-not-exist']).ok).toBe(false);
  for (const m of MODIFIERS) {
    expect(checkModifiers([m.id, m.id]).mult).toBe(checkModifiers([m.id]).mult);
  }
});

test('No Redundancy cannot delete a required recovery target, including a feeder', () => {
  const b = new ScenarioBuilder('test:reserves', 'Reserve shift').mechanics('power')
    .node('diesel','genset',0,0,{name:'Hospital diesel'}).node('ex','exchange',80,0);
  b.link('diesel','ex','power',{id:'feed'});
  for (const target of ['diesel','feed']) {
    const condition = target === 'feed' ? 'line' : 'online';
    b.def.objectives = [{kind:'recover',target,condition,after:10}];
    expect(checkModifiers(['noredundancy'], b.def).ok).toBe(false);
    expect(() => createGame(b.def, ['noredundancy'])).toThrow(/objective needs/);
    b.def.objectives[0]!.primary = false;
    const optional = checkModifiers(['noredundancy'], b.def);
    expect(optional.ok).toBe(true);
    expect(optional.warnings).toContainEqual(expect.stringContaining('objective needs'));
  }
  b.def.objectives = [];
  expect(checkModifiers(['noredundancy'], b.def).ok).toBe(true);
});
