/**
 * Mid-game showcase (chapter 3): a small grid where the plant trips during a
 * heatwave. The battery buys about a minute. Restart the plant, shed what you
 * must, and don't let the parallel lines cascade.
 */
import { ScenarioBuilder } from '../builder.ts';

export function brownout() {
  const b = new ScenarioBuilder('showcase:brownout', 'Brownout', {
    brief: 'Heatwave. The plant is running hot and the hospital is on your grid.',
    seed: 2150, world: { w: 1800, h: 1000 }, crews: 2, budget: 300, duration: 160, startHour: 13,
    hints: 'full', chapter: 3, level: 150, difficulty: 0.25,
  });
  b.mechanics('routing', 'web', 'power', 'storage', 'shedding', 'flow', 'priority', 'backup');
  b.automation('ufls');
  b.region(0, 'Harbor City', 0, 0, 1800, 1000);
  // generation
  b.node('plant', 'plant', 180, 300, { name: 'Ridge Plant', scale: 0.85 });
  b.node('solar', 'solar', 230, 760, { name: 'Flats Solar', scale: 1.1 });
  b.node('batt', 'battery', 520, 840, { name: 'Harbor Battery', soc: 0.85 });
  // grid
  b.node('subw', 'substation', 560, 380, { name: 'West Sub', scale: 1.5 });
  b.node('sube', 'substation', 1150, 420, { name: 'East Sub', scale: 1.4 });
  b.link('plant', 'subw', 'hv', { id: 'hv-plant' });
  b.link('solar', 'subw', 'power', { id: 'pw-solar' });
  b.link('batt', 'subw', 'power', { id: 'pw-batt' });
  b.link('subw', 'sube', 'power', { id: 'tie-north', cap: 45 });
  b.link('subw', 'sube', 'power', { id: 'tie-south', cap: 45 });
  // consumers
  const districts: [string, string, number, number, string, number][] = [
    ['d1', 'Docklands', 420, 140, 'subw', 1.2],
    ['d2', 'Old Quarter', 760, 170, 'subw', 1],
    ['d3', 'Hillcrest', 980, 160, 'sube', 1.1],
    ['d4', 'Market', 1450, 220, 'sube', 1.3],
    ['d5', 'Riverbank', 1500, 640, 'sube', 1],
    ['d6', 'Southgate', 880, 760, 'subw', 0.9],
  ];
  for (const [id, name, x, y, sub, scale] of districts) {
    b.node(id, 'district', x, y, { name, scale, biz: id === 'd4' ? 0.8 : 0.3 });
    b.link(sub, id, 'power');
  }
  b.node('hosp', 'hospital', 1300, 820, { name: 'St. Brigid Hospital', scale: 1 });
  b.link('sube', 'hosp', 'power');
  b.node('hgen', 'genset', 1440, 900, { name: 'Hospital Diesel' });
  b.link('hgen', 'hosp', 'power');
  // telecom / data
  b.node('ex', 'exchange', 860, 470, { name: 'Harbor Exchange', scale: 1.4 });
  b.link('subw', 'ex', 'power');
  for (const [id] of districts) b.link('ex', id, 'copper');
  b.link('ex', 'hosp', 'copper');
  b.node('rtr', 'router', 1060, 600, { name: 'Core Router' });
  b.link('sube', 'rtr', 'power');
  b.link('ex', 'rtr', 'fiber');
  b.node('web', 'webhost', 1240, 560, { name: 'City Portal', scale: 1.6 });
  b.link('rtr', 'web', 'fiber');
  b.link('sube', 'web', 'power');
  b.node('depot', 'depot', 700, 640, { name: 'Depot' });
  // events
  b.event({ t: 14, kind: 'heatwave', region: 0, dur: 120, power: 0.9, warn: 10 });
  b.event({ t: 32, kind: 'trip', node: 'plant' });
  b.event({ t: 84, kind: 'cut', link: 'tie-north' });
  b.event({ t: 112, kind: 'damage', node: 'rtr', amount: 0.7 });
  b.objective({ kind: 'recover', condition: 'generating', target: 'plant', after: 32, label: 'Return Ridge Plant to service while the hospital runs on backup' });
  b.objective({ kind: 'uptime', target: 0.8 });
  b.objective({ kind: 'protect', nodes: ['hosp'], min: 0.7, grace: 10 });
  return b.build();
}
