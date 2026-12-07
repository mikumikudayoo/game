// Parse JSON before it reaches the typed simulation. Object schemas also discard extension fields.
import * as v from 'valibot';

const number = v.pipe(v.number(), v.finite());
const positive = v.pipe(number, v.gtValue(0));
const nonnegative = v.pipe(number, v.minValue(0));
const integer = v.pipe(number, v.integer());
const fraction = v.pipe(number, v.minValue(0), v.maxValue(1));
const id = v.pipe(v.string(), v.regex(/^[A-Za-z0-9_.:-]{1,64}$/));
const text = (limit: number) => v.pipe(v.string(), v.transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, limit)));
const groupName = v.pipe(v.string(), v.minLength(1), v.maxLength(80));
const optional = v.optional;
const world = v.object({ w: positive, h: positive });
const region = v.object({ id: integer, name: text(60), x: number, y: number, w: positive, h: positive });
const unit = v.object({ svc: id, cluster: optional(groupName), cap: optional(positive), keyAge: optional(nonnegative) });
const node = v.object({
  id, type: id, x: number, y: number, region: optional(integer), name: optional(text(60)),
  scale: optional(positive), perf: optional(positive), prio: optional(v.picklist([0, 1, 2])), biz: optional(fraction),
  units: optional(v.pipe(v.array(unit), v.maxLength(32))), hp: optional(fraction), wear: optional(fraction),
  certExp: optional(number), issuer: optional(id), drift: optional(number), off: optional(v.boolean()),
  fuel: optional(nonnegative), soc: optional(nonnegative),
});
const link = v.object({
  id: optional(id), a: id, b: id, kind: id, cap: optional(positive), open: optional(v.boolean()),
  hp: optional(fraction), srlg: optional(v.union([v.literal(''), groupName])),
});
const eventBase = { t: nonnegative, warn: optional(nonnegative) };
const regional = { ...eventBase, region: integer, dur: positive };
const event = v.variant('kind', [
  v.object({ ...eventBase, kind: v.literal('cut'), link: id }),
  v.object({ ...eventBase, kind: v.literal('damage'), node: id, amount: nonnegative }),
  v.object({ ...eventBase, kind: v.literal('trip'), node: id }),
  v.object({ ...regional, kind: v.literal('storm'), power: nonnegative }),
  v.object({ ...regional, kind: v.literal('heatwave'), power: nonnegative }),
  v.object({ ...regional, kind: v.literal('surge'), mult: nonnegative, svc: optional(id) }),
  v.object({ ...eventBase, kind: v.literal('deploy'), node: id, svc: optional(id) }),
  v.object({ ...eventBase, kind: v.literal('gpsLoss'), dur: positive }),
  v.object({ ...eventBase, kind: v.literal('flare'), dur: positive, power: nonnegative }),
  v.object({ ...eventBase, kind: v.literal('quake'), region: integer, power: nonnegative }),
  v.object({ ...eventBase, kind: v.literal('revoke'), node: id }),
  v.object({ ...eventBase, kind: v.literal('srlgCut'), srlg: groupName }),
  v.object({ ...eventBase, kind: v.literal('corrupt'), node: id, amount: nonnegative }),
  v.object({ ...eventBase, kind: v.literal('leak'), node: id, rate: nonnegative }),
  v.object({ ...eventBase, kind: v.literal('message'), text: text(160), dur: optional(positive) }),
]);
const objectiveBase = { primary: optional(v.boolean()), label: optional(text(100)) };
const nodes = v.pipe(v.array(id), v.minLength(1), v.maxLength(600));
const objective = v.variant('kind', [
  v.object({ ...objectiveBase, kind: v.literal('uptime'), target: v.pipe(fraction, v.gtValue(0)), svc: optional(id), region: optional(integer) }),
  v.object({ ...objectiveBase, kind: v.literal('restore'), what: v.picklist(['power', 'all']), by: nonnegative, after: optional(nonnegative) }),
  v.object({ ...objectiveBase, kind: v.literal('protect'), nodes, min: fraction, grace: nonnegative }),
  v.object({ ...objectiveBase, kind: v.literal('renew'), nodes, by: nonnegative }),
  v.object({ ...objectiveBase, kind: v.literal('budget'), max: nonnegative }),
  v.object({ ...objectiveBase, kind: v.literal('noRootLoss') }),
  v.object({ ...objectiveBase, kind: v.literal('quorum'), cluster: groupName, min: nonnegative }),
  v.object({ ...objectiveBase, kind: v.literal('recover'), target: id, after: nonnegative, svc: optional(id),
    condition: v.picklist(['online', 'line', 'generating', 'freshKey', 'cleanMemory', 'workload', 'integrity', 'issuer', 'shed', 'priority', 'queue', 'unlocked', 'majority']) }),
]);

export const levelSchema = v.object({
  format: optional(v.literal(1), 1), id: optional(v.pipe(v.string(), v.regex(/^[A-Za-z0-9_-]{1,32}$/))),
  title: optional(text(60)), brief: optional(text(400), ''), seed: optional(integer, 1),
  contentVersion: optional(v.pipe(integer, v.minValue(1)), 1), genVersion: optional(integer),
  world: optional(world, { w: 1400, h: 800 }), regions: v.pipe(v.array(region), v.minLength(1), v.maxLength(32)),
  nodes: v.pipe(v.array(node), v.minLength(1), v.maxLength(600)), links: v.pipe(v.array(link), v.maxLength(2000)),
  duration: optional(v.pipe(number, v.minValue(0), v.maxValue(3600)), 120),
  startHour: optional(nonnegative, 10), dayLength: optional(positive, 480),
  crews: optional(v.pipe(integer, v.minValue(1), v.maxValue(16)), 2), budget: optional(nonnegative, 200),
  hints: optional(v.picklist(['full', 'partial', 'none']), 'partial'), pressure: optional(nonnegative), demand: optional(positive),
  mechanics: optional(v.pipe(v.array(id), v.maxLength(64)), ['basics']), automation: optional(v.pipe(v.array(id), v.maxLength(16)), []),
  events: optional(v.pipe(v.array(event), v.maxLength(1500)), []), objectives: optional(v.pipe(v.array(objective), v.maxLength(64)), []),
});
