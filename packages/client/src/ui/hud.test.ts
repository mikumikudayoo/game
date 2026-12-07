import { expect, test } from 'bun:test';
import { createGame, LINK_BASE, type ObjectiveState } from '@entropy/engine';
import { firstCall, replicationLesson } from '@entropy/content';
import { goalReading, objectiveRefs } from './hud.ts';

test('map target navigation resolves node, line, and cluster goals without guessing a cause', () => {
  const first = createGame(firstCall());
  const target = { kind: 'recover', after: 2 } as const;
  expect(objectiveRefs(first, { ...target, condition: 'online', target: 'ex' })).toEqual([first.nodeIndex.get('ex')!]);
  expect(objectiveRefs(first, { ...target, condition: 'line', target: 'line-east' })).toEqual([LINK_BASE + first.linkIndex.get('line-east')!]);
  expect(objectiveRefs(first, { ...target, condition: 'line', target: 'missing' })).toEqual([]);
  expect(objectiveRefs(first, { kind: 'uptime', target: .8 })).toEqual([]);
  const distributed = createGame(replicationLesson());
  const [cluster, members] = [...distributed.clusters.entries()][0]!;
  const sites = [...new Set(members.map(i => distributed.units[i]!.node))];
  expect(sites.length).toBeGreaterThan(1);
  expect(objectiveRefs(distributed, { ...target, condition: 'majority', target: cluster })).toEqual(sites);
});


test('goal readings use service availability and remaining grace in seconds', () => {
  const uptime = createGame(firstCall()).objectives[0]!;
  expect(goalReading({...uptime, n: 4, acc: 3, progress: 1})).toBe('75% served');
  expect(goalReading({...uptime, n: 0})).toBe('—');
  const base: ObjectiveState = { ...uptime, def: { kind: 'protect', nodes: ['east'], min: .7, grace: 12 } };
  expect(goalReading({...base, breach: 5.25})).toBe('7s grace');
  expect(goalReading({...base, failed: true})).toBe('failed');
});
