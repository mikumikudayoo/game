import { expect, test } from 'bun:test';
import { ScenarioBuilder } from '../../content/src/builder.ts';
import { datacenter } from '../../content/src/scenarios/datacenter.ts';
import { createGame, nodePowerDemand, nodeStatus, remoteReason, snapshot, restore, stateHash,
  LINK_BASE, Reason, suggestedActions, traceChain, verifyReplay, recordReplay } from './index.ts';
import type { Action, Sim } from './index.ts';

function map(...mechanics: string[]): ScenarioBuilder {
  return new ScenarioBuilder('test:recovery', 'Recovery', { duration: 0, tags: ['sandbox'] }).mechanics(...mechanics);
}
function issue(s: Sim, a: Action): void {
  expect(s.queue(a)).toBeNull();
  s.step();
}

test('losing the monitoring line disables remote commands and points to the failed cable', () => {
  const b = map('monitoring', 'routing').node('noc', 'noc', 0, 0).node('ex', 'exchange', 20, 0);
  b.link('noc', 'ex', 'fiber');
  const s = createGame(b.build());
  issue(s, { t: 'breaker', link: 0, closed: false });
  s.run(44);
  expect(s.nodes[1]!.alive).toBe(true);
  expect(nodeStatus(s, 1).kind).toBe(Reason.Unmonitored);
  expect(traceChain(s, 1).root).toBe(LINK_BASE);
  expect(remoteReason(s, 1)).toContain('crew');
  issue(s, { t: 'breaker', link: 0, closed: true });
  s.run(25);
  expect(remoteReason(s, 1)).toBeNull();
  expect(nodeStatus(s, 1).sev).toBe(0);
});

test('a grid switch loses SCADA but stays live, and an on-site crew remains available', () => {
  const b = map('scada', 'routing').node('ctrl', 'scada', 0, 0).node('sub', 'substation', 30, 0);
  b.link('ctrl', 'sub', 'fiber');
  const s = createGame(b.build());
  issue(s, { t: 'breaker', link: 0, closed: false });
  expect(nodeStatus(s, 1).kind).toBe(Reason.NoControl);
  expect(traceChain(s, 1).root).toBe(LINK_BASE);
  expect(s.queue({ t: 'power', node: 1, on: false })).toContain('SCADA');
  expect(s.queue({ t: 'dispatch', target: 1, task: 'reboot' })).toBeNull();
  issue(s, { t: 'breaker', link: 0, closed: true });
  s.run(25);
  expect(remoteReason(s, 1)).toBeNull();
});

test('an isolated follower serves stale reads until a real reconnection catches it up', () => {
  const b = map('routing', 'consensus', 'replication', 'compute').node('r', 'router', 0, 0);
  for (let i = 0; i < 3; i++) {
    b.node('host' + i, 'server', 10 + i * 5, 0, { units: [{ svc: 'db', cluster: 'users' }] });
    b.link('r', 'host' + i, 'fiber');
  }
  const s = createGame(b.build());
  s.run(4);
  issue(s, { t: 'breaker', link: 2, closed: false });
  s.run(100);
  const u = s.units[s.nodes[3]!.units[0]!]!;
  expect(u.lag).toBeGreaterThan(3);
  expect(u.wq).toBe(0);
  expect(u.reason).toBe(Reason.Stale);
  expect(nodeStatus(s, 3).kind).toBe(Reason.Stale);
  expect(s.units.filter((x) => x.role === 1)).toHaveLength(1);
  issue(s, { t: 'breaker', link: 2, closed: true });
  s.run(180);
  expect(u.wq).toBeGreaterThan(0.9);
  expect(u.lag).toBeLessThan(1);
  expect(nodeStatus(s, 3).sev).toBe(0);
});

test('reconnected equipment draws a temporary cold-load surge after a prolonged disconnection', () => {
  const b = map('power', 'blackstart').node('hydro', 'hydro', 0, 0).node('ex', 'exchange', 30, 0);
  b.link('hydro', 'ex', 'power');
  const s = createGame(b.build());
  const demand = nodePowerDemand(s, 1);
  issue(s, { t: 'breaker', link: 0, closed: false });
  s.run(140);
  issue(s, { t: 'breaker', link: 0, closed: true });
  s.run(10);
  expect(nodeStatus(s, 1).kind).toBe(Reason.ColdStart);
  expect(nodePowerDemand(s, 1)).toBeGreaterThan(demand * 1.8);
  s.run(180);
  expect(nodePowerDemand(s, 1)).toBe(demand);
  expect(nodeStatus(s, 1).sev).toBe(0);
});

test('underpowered live grid reports a brownout and recovers after a spare starts', () => {
  const b = map('power').node('main', 'hydro', 0, 0, { scale: 0.04 })
    .node('spare', 'hydro', 0, 30, { off: true }).node('exchange', 'exchange', 60, 0);
  b.link('main', 'spare', 'power');
  b.link('main', 'exchange', 'power');
  const s = createGame(b.build());
  s.run(160);
  expect(nodeStatus(s, 0).kind).toBe(Reason.Brownout);
  expect(s.nodes[2]!.pwr).toBeCloseTo(0.8);
  expect(s.nodes[2]!.reason).toBe(Reason.Brownout);
  issue(s, { t: 'power', node: 1, on: true });
  issue(s, { t: 'start', node: 1 });
  s.run(240);
  expect(s.nodes[2]!.pwr).toBe(1);
  expect(nodeStatus(s, 0).sev).toBe(0);
});

test('traffic fills a nearly full array; a scrub reclaims space and restores writes', () => {
  const def = datacenter();
  def.mechanics.push('integrity');
  const s = createGame(def);
  const n = s.nodes[s.nodeIndex.get('sto')!]!;
  const u = s.units[n.units[0]!]!;
  s.run(10);
  expect(n.journalFill).toBeGreaterThan(0);
  n.journalFill = 0.999999999;
  s.run(10);
  expect(n.journalFill).toBe(1);
  expect(u.q).toBeGreaterThan(0);
  expect(u.q).toBeLessThan(0.7);
  expect(nodeStatus(s, n.i).kind).toBe(Reason.StorageFull);
  const scrub = suggestedActions(s, n.i).find((a) => a.id === 'scrub')!;
  expect(scrub.hot).toBe(true);
  issue(s, scrub.action!);
  s.run(125);
  expect(n.journalFill).toBeLessThan(0.1);
  expect(u.q).toBeGreaterThan(0.9);
});

test('restores can fork independently, and replay verification checks identity, outcome, ticks and accepted commands', () => {
  const b = map().node('ex', 'exchange', 0, 0).node('d', 'district', 60, 0);
  b.link('ex', 'd', 'copper');
  const def = b.build();
  const s = createGame(def);
  s.run(10);
  const snap = snapshot(s);
  const a = restore(def, snap);
  const c = restore(def, snap);
  const serialized = JSON.stringify(snap);
  issue(a, { t: 'reboot', node: 0 });
  a.run(10);
  expect(JSON.stringify(snap)).toBe(serialized);
  expect(stateHash(c)).toBe(stateHash(s));
  const rep = recordReplay(a, []);
  expect(verifyReplay(def, rep).ok).toBe(true);
  for (const patch of [{ seed: rep.seed + 1 }, { contentVersion: 0 }, { scenarioId: 'elsewhere' }, { status: 'won' }, { ticks: rep.ticks + 1 },
    { actions: [...rep.actions, { tick: rep.ticks - 1, action: { t: 'reboot' as const, node: -99 } }] }]) {
    expect(verifyReplay(def, { ...rep, ...patch }).ok).toBe(false);
  }
});

test('automatic transfer picks a live diesel island when the intact primary feeder is dark', () => {
  const b = map('power', 'backup').node('utility', 'hydro', 0, 0).node('diesel', 'genset', 0, 40)
    .node('sub', 'substation', 40, 0).node('ex', 'exchange', 60, 40);
  b.link('utility', 'sub', 'power', {id:'upstream'});
  b.link('sub', 'ex', 'power', {id:'primary'});
  b.link('diesel', 'ex', 'power', {id:'backup'});
  b.event({t:1,kind:'cut',link:'upstream'});
  const s = createGame(b.build());
  s.run(400);
  expect(s.link('primary').closed).toBe(true);
  expect(s.node('ex').pwr).toBe(1);
  expect(s.node('diesel').gOut).toBeCloseTo(3);
  issue(s,{t:'dispatch',target:LINK_BASE,task:'repair'});
  s.run(500);
  expect(s.link('upstream').alive).toBe(true);
  expect(s.node('ex').pwr).toBe(1);
  expect(s.node('utility').gOut).toBeCloseTo(3);
  expect(s.node('diesel').gOut).toBe(0);
});
