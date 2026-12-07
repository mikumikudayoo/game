/**
 * Capacity calibration. The generator places equipment by rule; this pass
 * runs the finished level at the morning and evening demand peaks and
 * upgrades any link, router or compute host that would saturate with nothing
 * broken.
 *
 * Congestion is a mechanic, so the target is headroom, not slack: hot
 * equipment ends up around 55-65 % utilised at peak, which one failure
 * elsewhere can still push over the edge.
 *
 * Routers and substations share one measure (throughput over capacity).
 * Upgrades use link `cap` and node `perf`, never `scale`: scale also sets the
 * drawn size and the power draw, and a bigger icon is not what was needed.
 */
import { Sim, type ScenarioDef } from '@entropy/engine';

const SECONDS = 4;
const WARMUP = 1;

/**
 * Hours of the in-game day a level passes through. A long shift covers half
 * a day, and the load moves with it (demand peaks, solar output, wind), so
 * every hour the shift touches is sampled every few hours, plus the demand
 * peaks if the shift crosses them.
 */
export function shiftHours(def: ScenarioDef): number[] {
  const span = (Math.max(def.duration, 60) / Math.max(1, def.dayLength)) * 24;
  const out: number[] = [];
  for (let h = 0; h <= span + 1e-6; h += 3) out.push((def.startHour + h) % 24);
  if (span - Math.floor(span / 3) * 3 > 1) out.push((def.startHour + span) % 24);
  for (const peak of [9.5, 19]) {
    const off = (((peak - def.startHour) % 24) + 24) % 24;
    if (off <= span) out.push(peak);
  }
  return [...new Set(out.map((h) => Math.round(h * 10) / 10))];
}

const DATA = { limit: 0.68, target: 0.58 };
const POWER = { limit: 0.75, target: 0.62 };
const ROUTER = { limit: 0.72, target: 0.6 };
const CPU = { limit: 0.8, target: 0.62 };

interface Peaks {
  link: Float64Array;
  router: Float64Array;
  cpu: Float64Array;
}

const newPeaks = (def: ScenarioDef): Peaks => ({
  link: new Float64Array(def.links.length),
  router: new Float64Array(def.nodes.length),
  cpu: new Float64Array(def.nodes.length),
});

/** Peak utilisation of everything over a short quiet run starting at `hour`. */
function measureHour(def: ScenarioDef, hour: number, into: Peaks): void {
  const { link, router, cpu } = into;
  const sim = new Sim({ ...def, events: [], startHour: hour }, { params: { hazardMult: 0 } });
  const ticks = Math.round(SECONDS * sim.params.tickRate);
  const warm = Math.round(WARMUP * sim.params.tickRate);
  for (let i = 0; i < ticks; i++) {
    sim.step();
    // power lines can overheat and trip inside the warm-up, so they are watched from the start
    for (let j = 0; j < def.links.length; j++) {
      const l = sim.links[j]!;
      if (i < warm && sim.kinds[j]!.medium !== 'power') continue;
      // offered load: strip the retransmissions that loss adds on top
      const u = l.util * (1 - l.loss);
      if (u > link[j]!) link[j] = u;
    }
    if (i < warm) continue;
    for (let k = 0; k < sim.nodes.length; k++) {
      const t = sim.types[k]!;
      const n = sim.nodes[k]!;
      if (t.router && n.xload > router[k]!) router[k] = n.xload;
      if (t.hub && n.load > router[k]!) router[k] = n.load;
      if (t.compute && n.units.length) {
        // offered CPU demand over capacity; unlike cpuUse this can exceed 1
        let need = 0;
        for (const id of n.units) {
          const u = sim.units[id]!;
          need += (u.demand + u.prioDemand) * Math.max(0.05, sim.reg.service(u.svc).cpu);
        }
        const C = t.compute.cpu * n.scale * n.perf;
        const r = C > 0 ? need / C : 0;
        if (r > cpu[k]!) cpu[k] = r;
      }
    }
  }
}

/**
 * Upgrade hot links and nodes in place. Returns how many upgrades were made.
 * The first pass samples every hour of the shift; later passes re-measure
 * only the hours that still ran hot, which is where upgrades can shift load.
 */
export function calibrate(def: ScenarioDef, passes = 5): number {
  let changed = 0;
  const probe = new Sim({ ...def, events: [] }, { params: { hazardMult: 0 } });
  const medium = def.links.map((_, j) => probe.kinds[j]!.medium);
  const baseCap = def.links.map((l, j) => l.cap ?? probe.kinds[j]!.cap);
  let hours = shiftHours(def);
  for (let p = 0; p < passes && hours.length; p++) {
    const peaks = newPeaks(def);
    const hotHours: number[] = [];
    for (const h of hours) {
      const one = newPeaks(def);
      measureHour(def, h, one);
      if (apply(def, one, medium, baseCap, false)) hotHours.push(h);
      for (const key of ['link', 'router', 'cpu'] as const) for (let i = 0; i < one[key].length; i++) peaks[key][i] = Math.max(peaks[key][i]!, one[key][i]!);
    }
    const hot = apply(def, peaks, medium, baseCap, true);
    changed += hot;
    if (!hot) break;
    hours = hotHours;
  }
  for (const nd of def.nodes) if (nd.scale !== undefined) nd.scale = Math.round(nd.scale * 100) / 100;
  return changed;
}

/** Count (and when `write`, make) the upgrades a set of peaks calls for. */
function apply(def: ScenarioDef, peaks: Peaks, medium: string[], baseCap: number[], write: boolean): number {
  let hot = 0;
  for (let j = 0; j < def.links.length; j++) {
    const u = peaks.link[j]!;
    const l = def.links[j]!;
    const cur = l.cap ?? baseCap[j]!;
    if (medium[j] === 'data' && u > DATA.limit) {
      if (write) l.cap = Math.ceil((cur * u) / DATA.target / 10) * 10;
      hot++;
    } else if (medium[j] === 'power' && u > POWER.limit) {
      if (write) l.cap = Math.ceil((cur * u) / POWER.target / 5) * 5;
      hot++;
    }
  }
  for (let k = 0; k < def.nodes.length; k++) {
    const nd = def.nodes[k]!;
    const x = peaks.router[k]!;
    const c = peaks.cpu[k]!;
    let f = 1;
    if (x > ROUTER.limit) f = Math.max(f, x / ROUTER.target);
    if (c > CPU.limit) f = Math.max(f, c / CPU.target);
    if (f > 1) {
      if (write) nd.perf = Math.ceil((nd.perf ?? 1) * f * 10) / 10;
      hot++;
    }
  }
  return hot;
}
