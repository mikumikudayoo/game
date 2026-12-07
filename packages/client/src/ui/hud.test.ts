import { expect, test } from 'bun:test';
import { createGame, LINK_BASE } from '@entropy/engine';
import { firstCall, replicationLesson } from '@entropy/content';
import { objectiveRefs } from './hud.ts';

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
