/**
 * Deterministic level generator.
 *
 * A level is a pure function of (campaign, level number, generator version,
 * attempt). The generator lays out regions, adds the equipment modules that
 * the unlocked mechanics call for, sizes generation to demand, schedules
 * incidents within a difficulty budget, and picks objectives. Validation
 * (validate.ts) and the reference bot (bot.ts) decide which attempt ships.
 */
import { calibrate } from './calibrate.ts';
import { analyseImpact } from './impact.ts';
import { registry, Rng, type EventDef, type ObjectiveDef, type ScenarioDef, type UnitDef } from '@entropy/engine';
import { ScenarioBuilder } from '@entropy/content';
import { chapterOf, difficultyAt, introducedAt, levelKind, mechanicsAt, type LevelKind } from './chapters.ts';
import { DISTRICTS, HOSPITALS, REGIONS } from './names.ts';

/** Bump when generator output changes for the same inputs. Old saves keep their progress (ids are stable). */
export const GEN_VERSION = 2;

export interface GenOptions {
  attempt?: number;
  campaign?: string;
  /** override difficulty 0..1 (custom challenges) */
  difficulty?: number;
  /** override mechanics (custom challenges, sandbox) */
  mechanics?: string[];
  /** override seed (custom challenges, daily) */
  seed?: string;
  id?: string;
  title?: string;
  /**
   * Tuning knob found offline by the reference bot, roughly -3..4. Positive
   * values add incidents, make damage worse and raise the trust drain, for
   * levels that could be won by doing nothing; negative values do the
   * opposite for levels the bot could not win.
   */
  intensity?: number;
  /** skip capacity calibration: much faster, for previews (title, brief, map) only */
  preview?: boolean;
}

interface P {
  x: number;
  y: number;
}

interface Region {
  id: number;
  x: number;
  y: number;
  w: number;
  h: number;
  name: string;
  pts: P[];
  exchanges: string[];
  districts: string[];
  hospitals: string[];
  towers: string[];
  routers: string[];
  subs: string[];
  depot: string;
  ixp?: string;
  toll?: string;
}

interface Ctx {
  n: number;
  /** tuning knob, see GenOptions.intensity */
  k: number;
  b: ScenarioBuilder;
  rng: Rng;
  M: Set<string>;
  d: number;
  kind: LevelKind;
  regions: Region[];
  names: string[];
  /** nodes by id -> type */
  types: Map<string, string>;
  pos: Map<string, P>;
  /** links that may be cut by events */
  cuttable: string[];
  /** nodes that may be damaged by events */
  breakable: string[];
  servers: string[];
  dcRouter?: string;
  lb?: string;
  ica?: string;
  rootca?: string;
  plants: string[];
  srlgs: string[];
  focus: Record<string, string>;
  /** consumers cut off per link/node, computed on demand */
  impact?: ReturnType<typeof analyseImpact>;
}

/** Links matching a filter, least disruptive first (but still felt somewhere). */
function gentleLinks(c: Ctx, keep: (id: string) => boolean): string[] {
  c.impact ??= analyseImpact(c.b.def);
  const imp = c.impact.link;
  return c.cuttable.filter(keep).sort((a, b) => {
    const ia = imp.get(a) ?? 0;
    const ib = imp.get(b) ?? 0;
    // felt but small beats nothing-happens beats everything-goes-dark
    const score = (x: number) => (x === 0 ? 1000 : x);
    return score(ia) - score(ib) || (a < b ? -1 : 1);
  });
}

const pad = (n: number, w = 4) => String(n).padStart(w, '0');

export function levelId(n: number, campaign = 'main'): string {
  return `${campaign}:${pad(n)}`;
}

// ------------------------------------------------------------------ layout

const RW = 1500;
const RH = 950;

function makeRegions(k: number, rng: Rng): Region[] {
  const cells: [number, number][] = k <= 2 ? [[0, 0], [1, 0]] : [[0, 0], [1, 0], [0, 1], [1, 1]];
  const names = rng.shuffle([...REGIONS]);
  const out: Region[] = [];
  for (let i = 0; i < k; i++) {
    const [cx, cy] = cells[i]!;
    out.push({
      id: i, x: cx * RW, y: cy * RH, w: RW, h: RH, name: names[i]!, pts: [],
      exchanges: [], districts: [], hospitals: [], towers: [], routers: [], subs: [], depot: '',
    });
  }
  return out;
}

/** Find a free spot near (fx, fy) in region-relative fractions. */
function spot(c: Ctx, R: Region, fx: number, fy: number, spread = 120, minD = 92): P {
  const m = 70;
  for (let tries = 0; tries < 60; tries++) {
    const s = spread * (1 + tries / 20);
    const x = R.x + fx * R.w + (c.rng.float() * 2 - 1) * s;
    const y = R.y + fy * R.h + (c.rng.float() * 2 - 1) * s;
    if (x < R.x + m || x > R.x + R.w - m || y < R.y + m || y > R.y + R.h - m) continue;
    const md = tries > 45 ? minD * 0.7 : minD;
    if (R.pts.every((p) => Math.hypot(p.x - x, p.y - y) >= md)) {
      const p = { x: Math.round(x), y: Math.round(y) };
      R.pts.push(p);
      return p;
    }
  }
  const p = { x: Math.round(R.x + fx * R.w), y: Math.round(R.y + fy * R.h) };
  R.pts.push(p);
  return p;
}

function add(c: Ctx, R: Region, id: string, type: string, fx: number, fy: number, extra: Record<string, unknown> = {}, spread = 110): string {
  const p = spot(c, R, fx, fy, spread);
  c.b.node(id, type, p.x, p.y, { region: R.id, ...extra });
  c.types.set(id, type);
  c.pos.set(id, p);
  return id;
}

function link(c: Ctx, a: string, b: string, kind: string, extra: Record<string, unknown> = {}, cuttable = true): string {
  const id = c.b.link(a, b, kind, extra);
  if (cuttable) c.cuttable.push(id);
  return id;
}

function nearest(c: Ctx, from: string, among: string[], skip = 0): string {
  const p = c.pos.get(from)!;
  const sorted = [...among].sort((a, b) => {
    const pa = c.pos.get(a)!;
    const pb = c.pos.get(b)!;
    return Math.hypot(pa.x - p.x, pa.y - p.y) - Math.hypot(pb.x - p.x, pb.y - p.y) || (a < b ? -1 : 1);
  });
  return sorted[Math.min(skip, sorted.length - 1)]!;
}

// ------------------------------------------------------------------ modules

function telecom(c: Ctx, R: Region): void {
  const { rng, d, M } = c;
  const nD = Math.min(9, 3 + Math.round(d * 4) + rng.int(2) + (c.n > 1 && c.n < 6 ? 0 : 0));
  let nE = 1 + (c.n >= 12 ? 1 : 0) + (d > 0.4 ? 1 : 0);
  nE = Math.min(nE, Math.max(1, Math.floor(nD / 2)));
  for (let e = 0; e < nE; e++) {
    const fx = nE === 1 ? 0.5 : 0.3 + (0.4 * e) / (nE - 1);
    R.exchanges.push(add(c, R, `ex${R.id}_${e}`, 'exchange', fx, 0.5 + (rng.float() - 0.5) * 0.15, { name: `${R.name.split(' ')[0]} Exchange${nE > 1 ? ` ${e + 1}` : ''}`, scale: 1 + d * 0.5 }, 60));
    c.breakable.push(R.exchanges[e]!);
  }
  const dataKind = M.has('routing') ? 'fiber' : 'copper';
  for (let i = 0; i < nD; i++) {
    const a = (i / nD) * Math.PI * 2 + rng.float() * 0.5;
    const id = `d${R.id}_${i}`;
    add(c, R, id, 'district', 0.5 + Math.cos(a) * 0.38, 0.5 + Math.sin(a) * 0.36, {
      name: c.names.shift() ?? `District ${i + 1}`, scale: Math.round((0.8 + rng.float() * 0.7 + d * 0.3) * 100) / 100, biz: Math.round(rng.float() * 80) / 100,
    }, 50);
    R.districts.push(id);
    const ex = nearest(c, id, R.exchanges);
    link(c, ex, id, 'copper');
    // later levels: some districts are dual-homed
    if (R.exchanges.length > 1 && rng.chance(d * 0.6)) link(c, nearest(c, id, R.exchanges, 1), id, 'copper');
  }
  if (c.n >= 101 || M.has('priority')) {
    const nH = d > 0.75 ? 2 : 1;
    for (let h = 0; h < nH; h++) {
      const id = `h${R.id}_${h}`;
      add(c, R, id, 'hospital', 0.35 + rng.float() * 0.3, h ? 0.25 : 0.75, { name: HOSPITALS[(R.id * 2 + h) % HOSPITALS.length] }, 90);
      R.hospitals.push(id);
      link(c, nearest(c, id, R.exchanges), id, 'copper');
      if (R.exchanges.length > 1) link(c, nearest(c, id, R.exchanges, 1), id, 'copper');
    }
  }
  if (M.has('trunks')) {
    R.toll = add(c, R, `toll${R.id}`, 'toll', 0.5, 0.2, { name: `${R.name.split(' ')[0]} Toll` }, 80);
    c.breakable.push(R.toll);
    for (const ex of R.exchanges) link(c, ex, R.toll, dataKind);
    c.focus.trunks = R.toll;
  }
  if (M.has('cells')) {
    const nT = 1 + (d > 0.3 ? 1 : 0) + (d > 0.7 ? 1 : 0);
    for (let t = 0; t < nT; t++) {
      const tw = add(c, R, `tw${R.id}_${t}`, 'tower', 0.25 + (0.5 * t) / Math.max(1, nT - 1), 0.3 + rng.float() * 0.4, { name: `Tower ${String.fromCharCode(65 + R.id)}${t + 1}` }, 100);
      R.towers.push(tw);
      c.breakable.push(tw);
      link(c, nearest(c, tw, R.exchanges), tw, dataKind);
    }
    c.focus.cells = R.towers[0]!;
  }
  R.depot = add(c, R, `dep${R.id}`, 'depot', 0.85, 0.85, { name: `${R.name.split(' ')[0]} Depot` }, 60);
}

function network(c: Ctx, R: Region): void {
  const { rng, d, M } = c;
  if (!M.has('routing')) return;
  const core = add(c, R, `rt${R.id}_0`, 'router', 0.5, 0.42, { name: `${R.name.split(' ')[0]} Core`, scale: 1.2 + d }, 60);
  R.routers.push(core);
  c.focus.routing ??= core;
  c.breakable.push(core);
  for (const ex of R.exchanges) link(c, core, ex, 'fiber');
  if (d > 0.3 || R.exchanges.length > 2) {
    const r2 = add(c, R, `rt${R.id}_1`, 'router', 0.62, 0.6, { name: `${R.name.split(' ')[0]} Edge`, scale: 1 + d }, 80);
    R.routers.push(r2);
    c.breakable.push(r2);
    link(c, core, r2, 'fiber');
    for (const ex of R.exchanges) if (rng.chance(0.5 + d * 0.4)) link(c, r2, ex, 'fiber');
  }
  for (const tw of R.towers) link(c, nearest(c, tw, R.routers), tw, 'fiber');
  if (R.toll) link(c, core, R.toll, 'fiber');
  // standalone web hosts until the datacenter arrives
  if (M.has('web') && !M.has('compute')) {
    const nW = 1 + (d > 0.15 ? 1 : 0);
    for (let w = 0; w < nW; w++) {
      const id = add(c, R, `web${R.id}_${w}`, 'webhost', 0.7 + w * 0.12, 0.35 + w * 0.2, { name: `Web Host ${w + 1}`, scale: 1.2 + d * 1.5 }, 80);
      c.breakable.push(id);
      link(c, R.routers[w % R.routers.length]!, id, 'fiber');
    }
    c.focus.web = `web${R.id}_0`;
  }
  if (M.has('dns')) {
    const dns = add(c, R, `dns${R.id}`, 'dns', 0.4, 0.3, { name: `Resolver ${R.name.split(' ')[0]}` }, 80);
    c.breakable.push(dns);
    link(c, core, dns, 'fiber');
    if (R.id === 0) {
      const root = add(c, R, 'rootdns', 'rootdns', 0.15, 0.2, { name: 'Root Servers' }, 80);
      c.breakable.push(root);
      link(c, core, root, 'fiber');
      c.focus.dns = root;
    }
  }
  if (M.has('monitoring') && R.id === 0) {
    const noc = add(c, R, 'noc', 'noc', 0.18, 0.75, { name: 'NOC' }, 80);
    link(c, core, noc, 'fiber');
    if (R.routers[1]) link(c, R.routers[1], noc, 'fiber');
    c.focus.monitoring = noc;
  }
}

function datacenter(c: Ctx, R: Region): void {
  const { rng, d, M } = c;
  if (!M.has('compute')) return;
  const dc = add(c, R, `dcr${R.id}`, 'router', 0.78, 0.5, { name: `DC Switch ${R.id + 1}`, scale: 1.4 + d }, 60);
  c.dcRouter ??= dc;
  c.breakable.push(dc);
  for (const r of R.routers) link(c, r, dc, 'fiber');
  const lb = add(c, R, `lb${R.id}`, 'lb', 0.7, 0.3, { name: M.has('lb') ? `Edge LB ${R.id + 1}` : `Web Gateway ${R.id + 1}`, scale: 1 + d }, 60);
  c.lb ??= lb;
  c.breakable.push(lb);
  link(c, dc, lb, 'fiber');
  link(c, R.routers[0]!, lb, 'fiber');
  const nS = Math.min(6, 2 + Math.round(d * 3) + (R.id === 0 ? 0 : -1));
  const hosts: string[] = [];
  const consensus = M.has('consensus') && nS >= 3;
  for (let s = 0; s < nS; s++) {
    const units: UnitDef[] = [{ svc: 'app' }];
    if (consensus && s < 3) units.push({ svc: 'db', cluster: `users${R.id}` });
    if (M.has('auth') && (s === nS - 1 || s === nS - 2)) units.push({ svc: 'auth' });
    if (M.has('cache') && s === 1) units.push({ svc: 'cache' });
    // in the certificates lesson the first rack's certificate always runs out early
    const lesson = c.kind === 'intro' && introducedAt(c.n).includes('certs');
    const certExp = M.has('certs') ? (s === 0 && (lesson || rng.chance(0.7)) ? Math.round(40 + rng.float() * (lesson ? 25 : 60)) : 600 + rng.int(400)) : undefined;
    // in the key rotation lesson the auth keys start worn
    if (c.kind === 'intro' && introducedAt(c.n).includes('keys')) for (const u of units) if (u.svc === 'auth') u.keyAge = 0.72;
    // Leave a clean destination for the evacuation drill.
    if (c.kind === 'intro' && introducedAt(c.n).includes('virtualization') && s === nS - 1) units.length = 0;
    const id = add(c, R, `srv${R.id}_${s}`, 'server', 0.82 + (s % 2) * 0.1, 0.25 + Math.floor(s / 2) * 0.22, {
      name: `Rack ${R.id + 1}.${s + 1}`, units, certExp, issuer: M.has('certs') ? 'ica' : undefined,
      drift: M.has('time') ? Math.round((0.01 + rng.float() * 0.02) * 1000) / 1000 : undefined,
    }, 40);
    hosts.push(id);
    c.servers.push(id);
    c.breakable.push(id);
    link(c, dc, id, 'fiber');
  }
  if (consensus) {
    const st = add(c, R, `sto${R.id}`, 'storage', 0.62, 0.78, { name: `Storage ${R.id + 1}` }, 60);
    c.breakable.push(st);
    link(c, dc, st, 'fiber');
    c.focus.consensus = hosts[0]!;
    c.focus.integrity = st;
  }
  if (M.has('cooling')) {
    const nC = hosts.length > 3 ? 2 : 1;
    const ch: string[] = [];
    for (let k = 0; k < nC; k++) {
      ch.push(add(c, R, `chl${R.id}_${k}`, 'chiller', 0.95 - k * 0.05, 0.15 + k * 0.7, { name: `Chiller ${R.id + 1}.${k + 1}` }, 60));
      c.breakable.push(ch[k]!);
    }
    hosts.forEach((h, i) => {
      link(c, ch[i % nC]!, h, 'coolant');
      if (nC > 1 && rng.chance(d * 0.7)) link(c, ch[(i + 1) % nC]!, h, 'coolant');
    });
    c.focus.cooling = ch[0]!;
  }
  if (M.has('certs') && !c.ica) {
    c.ica = add(c, R, 'ica', 'ica', 0.6, 0.15, { name: 'Issuing CA', certExp: M.has('chain') && rng.chance(0.35 + d * 0.3) ? Math.round(80 + rng.float() * 80) : 900 }, 60);
    link(c, dc, c.ica, 'fiber');
    c.focus.certs = c.servers[0]!;
    if (M.has('chain')) {
      c.rootca = add(c, R, 'rootca', 'rootca', 0.12, 0.9, { name: 'Vault Root CA' }, 60);
      c.focus.chain = 'ica';
    }
  }
  if (M.has('time') && R.id === 0) {
    const ntp = add(c, R, 'ntp', 'timesrv', 0.6, 0.62, { name: 'Time Server' }, 60);
    c.breakable.push(ntp);
    link(c, dc, ntp, 'fiber');
    c.focus.time = ntp;
  }
  c.focus.compute ??= hosts[0]!;
  c.focus.memory ??= hosts[0]!;
  c.focus.queues ??= lb;
  c.focus.lb ??= lb;
  c.focus.virtualization ??= hosts[hosts.length - 1]!;
  c.focus.cache ??= hosts[1] ?? hosts[0]!;
  c.focus.keys ??= hosts[hosts.length - 1]!;
  c.focus.auth ??= hosts[hosts.length - 1]!;
}

function trustExtras(c: Ctx, R: Region): void {
  const { M } = c;
  if (M.has('satellite')) {
    const s = add(c, R, `sat${R.id}`, 'satgs', 0.15, 0.55, { name: `Ground Station ${R.id + 1}` }, 80);
    c.breakable.push(s);
    link(c, R.routers[0]!, s, 'fiber');
    c.focus.satellite ??= s;
  }
  if (M.has('broadcast')) {
    const eoc = add(c, R, `eoc${R.id}`, 'eoc', 0.3, 0.15, { name: `EOC ${R.name.split(' ')[0]}` }, 80);
    const bt = add(c, R, `brd${R.id}`, 'broadcast', 0.5, 0.65, { name: `Alert Mast ${R.id + 1}` }, 120);
    c.breakable.push(bt);
    link(c, R.routers[0]!, eoc, 'fiber');
    link(c, R.routers[R.routers.length - 1]!, bt, 'fiber');
    c.focus.broadcast ??= bt;
  }
}

function power(c: Ctx, R: Region): void {
  const { rng, d, M } = c;
  if (!M.has('power')) return;
  const nS = 2 + (d > 0.5 ? 1 : 0);
  for (let s = 0; s < nS; s++) {
    const sub = add(c, R, `sub${R.id}_${s}`, 'substation', 0.25 + (0.5 * s) / Math.max(1, nS - 1), 0.62 + (s % 2) * 0.12, { name: `${R.name.split(' ')[0]} Sub ${String.fromCharCode(65 + s)}`, scale: 1.3 + d }, 80);
    R.subs.push(sub);
    c.breakable.push(sub);
  }
  // ties between substations; with line limits, parallel ties that can cascade
  for (let s = 0; s + 1 < nS; s++) {
    link(c, R.subs[s]!, R.subs[s + 1]!, 'power', { cap: M.has('flow') ? Math.round(40 + 30 * (1 - d)) : undefined });
    if (M.has('flow') && rng.chance(0.6)) link(c, R.subs[s]!, R.subs[s + 1]!, 'power', { cap: Math.round(40 + 30 * (1 - d)) });
  }
  if (nS > 2 && rng.chance(0.5)) link(c, R.subs[0]!, R.subs[nS - 1]!, 'power');
  // generation
  const plant = add(c, R, `plant${R.id}`, 'plant', 0.08, 0.35, { name: `${R.name.split(' ')[0]} Plant` }, 80);
  c.plants.push(plant);
  c.breakable.push(plant);
  link(c, plant, R.subs[0]!, M.has('flow') ? 'hv' : 'power');
  if (rng.chance(0.6)) {
    const ren = add(c, R, `ren${R.id}`, rng.chance(0.5) ? 'solar' : 'wind', 0.1, 0.85, { name: `${R.name.split(' ')[0]} ${rng.chance(0.5) ? 'Flats' : 'Ridge'}` }, 80);
    c.breakable.push(ren);
    link(c, ren, R.subs[0]!, 'power');
  }
  if (M.has('storage')) {
    const bat = add(c, R, `bat${R.id}`, 'battery', 0.3, 0.92, { name: `${R.name.split(' ')[0]} Battery`, soc: Math.round((0.6 + rng.float() * 0.3) * 100) / 100 }, 60);
    link(c, bat, R.subs[R.subs.length > 1 ? 1 : 0]!, 'power');
    c.focus.storage ??= bat;
  }
  if (M.has('blackstart')) {
    const hy = add(c, R, `hydro${R.id}`, 'hydro', 0.92, 0.9, { name: `${R.name.split(' ')[0]} Hydro` }, 60);
    c.breakable.push(hy);
    link(c, hy, R.subs[R.subs.length - 1]!, M.has('flow') ? 'hv' : 'power');
    c.focus.blackstart ??= hy;
  }
  c.focus.power ??= plant;
  c.focus.flow ??= R.subs[0]!;
  c.focus.shedding ??= R.districts[0]!;
  c.focus.priority ??= R.hospitals[0] ?? R.districts[0]!;
  c.focus.wear ??= plant;
}

/** Connect every powered node to its nearest substation; add backup where the mechanic allows. */
function wirePower(c: Ctx): void {
  const { M, rng } = c;
  if (!M.has('power')) return;
  const reg = registry();
  const allSubs = c.regions.flatMap((r) => r.subs);
  const subOf = (id: string) => {
    const reg0 = c.regions.find((r) => r.pts.some((p) => p === c.pos.get(id))) ?? c.regions[0]!;
    return nearest(c, id, reg0.subs.length ? reg0.subs : allSubs);
  };
  for (const [id, type] of c.types) {
    const t = reg.type(type);
    if (!t.power || t.gen || type === 'substation') continue;
    link(c, subOf(id), id, 'power');
  }
  if (M.has('backup')) {
    for (const R of c.regions) {
      for (const h of R.hospitals) {
        const g = add(c, R, `gen_${h}`, 'genset', 0, 0, { name: 'Hospital Diesel' }, 0);
        // place next to the hospital
        const hp = c.pos.get(h)!;
        const node = c.b.def.nodes.find((n) => n.id === g)!;
        node.x = hp.x + 70;
        node.y = hp.y + 40;
        c.pos.set(g, { x: node.x, y: node.y });
        link(c, g, h, 'power', {}, false);
      }
      if (rng.chance(0.5 + c.d * 0.5) && R.exchanges[0]) {
        const g = add(c, R, `gen_${R.exchanges[0]}`, 'genset', 0.5, 0.55, { name: 'Exchange Diesel' }, 80);
        link(c, g, R.exchanges[0], 'power', {}, false);
      }
    }
    c.focus.backup ??= c.regions[0]!.hospitals[0] ?? c.regions[0]!.exchanges[0]!;
  }
  if (M.has('scada')) {
    const R = c.regions[0]!;
    const sc = add(c, R, 'scada', 'scada', 0.35, 0.82, { name: 'Grid Control' }, 80);
    c.breakable.push(sc);
    link(c, R.routers[0]!, sc, 'fiber');
    link(c, nearest(c, sc, R.subs), sc, 'power');
    c.focus.scada = sc;
  }
}

function water(c: Ctx, R: Region): void {
  if (!c.M.has('water')) return;
  const pump = add(c, R, `pump${R.id}`, 'pump', 0.22, 0.45, { name: `${R.name.split(' ')[0]} Pumps` }, 80);
  const res = add(c, R, `res${R.id}`, 'reservoir', 0.06, 0.6, { name: `${R.name.split(' ')[0]} Reservoir` }, 60);
  c.breakable.push(pump);
  link(c, res, pump, 'pipe');
  for (const dd of [...R.districts, ...R.hospitals]) link(c, pump, dd, 'pipe');
  c.focus.water ??= pump;
}

/** Connect regions: fibre between cores, then subsea cables between exchanges once international links unlock. */
function interconnect(c: Ctx): void {
  const { M, rng, regions } = c;
  if (regions.length < 2) return;
  if (M.has('international')) {
    for (const R of regions) {
      R.ixp = add(c, R, `ixp${R.id}`, 'ixp', R.id % 2 ? 0.08 : 0.92, 0.5, { name: `${R.name.split(' ')[0]} IX` }, 60);
      c.breakable.push(R.ixp);
      for (const r of R.routers) link(c, r, R.ixp, 'fiber');
    }
    for (let i = 0; i + 1 < regions.length; i++) {
      const conduit = `conduit-${i}`;
      const shared = M.has('srlg') && rng.chance(0.6);
      link(c, regions[i]!.ixp!, regions[i + 1]!.ixp!, 'subsea', { srlg: shared ? conduit : '' });
      link(c, regions[i]!.ixp!, regions[i + 1]!.ixp!, 'subsea', { srlg: shared ? conduit : '' });
      if (shared) c.srlgs.push(conduit);
    }
    if (regions.length > 2) link(c, regions[0]!.ixp!, regions[regions.length - 1]!.ixp!, 'subsea');
    c.focus.international ??= regions[0]!.ixp!;
  } else if (M.has('routing')) {
    for (let i = 0; i + 1 < regions.length; i++) {
      const srlg = M.has('srlg') ? `trench-${i}` : '';
      link(c, regions[i]!.routers[0]!, regions[i + 1]!.routers[0]!, 'fiber', { srlg });
      link(c, regions[i]!.routers[regions[i]!.routers.length - 1]!, regions[i + 1]!.routers[regions[i + 1]!.routers.length - 1]!, 'fiber', { srlg });
      if (srlg) c.srlgs.push(srlg);
    }
  }
  if (M.has('power')) {
    for (let i = 0; i + 1 < regions.length; i++) link(c, regions[i]!.subs[regions[i]!.subs.length - 1]!, regions[i + 1]!.subs[0]!, M.has('flow') ? 'hv' : 'power');
  }
  if (M.has('trunks')) {
    for (let i = 0; i + 1 < regions.length; i++) link(c, regions[i]!.toll!, regions[i + 1]!.toll!, M.has('routing') ? 'fiber' : 'copper');
  }
}

/** Size thermal plants so generation covers demand with a margin that shrinks as levels get harder. */
function sizeGeneration(c: Ctx): void {
  if (!c.M.has('power')) return;
  const reg = registry();
  let demand = 0;
  let renew = 0;
  for (const n of c.b.def.nodes) {
    const t = reg.type(n.type);
    if (t.power) demand += t.power.demand * (n.scale ?? 1);
    if (t.consumes) demand += 0;
    if (t.gen && (t.gen.kind === 'solar' || t.gen.kind === 'wind')) renew += t.gen.cap * (n.scale ?? 1) * 0.35;
    if (t.gen?.kind === 'hydro') renew += t.gen.cap * (n.scale ?? 1) * 0.8;
  }
  const margin = 1.55 - c.d * 0.35;
  const need = Math.max(20, demand * margin - renew);
  const plants = c.b.def.nodes.filter((n) => n.type === 'plant');
  for (const p of plants) p.scale = Math.round((need / plants.length / reg.type('plant').gen!.cap) * 100) / 100;
}

// ------------------------------------------------------------------ incidents

/**
 * The incident a mechanic's lesson is built around. Variant 0 targets the
 * focus component; higher variants pick another component of the same type
 * when there is one, so the repeat is recognisably the same problem in a
 * new place.
 */
function lessonEvent(c: Ctx, m: string, variant: number, t: number): EventDef | null {
  const alt = (id: string | undefined): string | undefined => {
    if (!id || variant === 0) return id;
    const type = c.types.get(id);
    const same = c.b.def.nodes.filter((x) => x.type === type && x.id !== id).map((x) => x.id);
    return same.length ? same[(variant - 1) % same.length] : id;
  };
  const f = alt(c.focus[m]);
  switch (m) {
    case 'trunks':
    case 'cells':
    case 'web':
    case 'dns':
    case 'routing':
    case 'compute':
    case 'cooling':
    case 'lb':
    case 'cache':
    case 'satellite':
    case 'broadcast':
    case 'scada':
    case 'water':
    case 'monitoring':
    case 'auth':
    case 'time':
    case 'replication':
    case 'wear':
      return f ? { t, kind: 'damage', node: f, amount: 1 } : null;
    case 'international': {
      const cables = c.b.def.links.filter(l => l.kind === 'subsea');
      return cables.length ? { t, kind: 'cut', link: cables[variant % cables.length]!.id! } : null;
    }
    case 'storage':
    case 'blackstart':
      return f ? { t, kind: 'trip', node: f } : null;
    case 'backup': {
      const sets = c.b.def.nodes.filter(n => n.type === 'genset');
      const set = sets[variant % Math.max(1, sets.length)];
      return set ? { t, kind: 'damage', node: set.id, amount: 1 } : null;
    }
    case 'power':
    case 'shedding':
    case 'priority': {
      // the repeat hits another plant if there is one; otherwise a power line, so a one-plant
      // town is not blacked out three times in two minutes
      if (variant > 0 && c.plants.length < 2) {
        const lines = gentleLinks(c, (l) => l.startsWith('power-'));
        if (lines.length) return { t, kind: 'cut', link: lines[(variant - 1) % Math.min(3, lines.length)]! };
      }
      const p = c.plants[variant % Math.max(1, c.plants.length)];
      return p ? { t, kind: 'trip', node: p } : null;
    }
    case 'flow': {
      const ties = c.cuttable.filter((l) => l.startsWith('power-sub'));
      const tie = ties[variant % Math.max(1, ties.length)];
      return tie ? { t, kind: 'cut', link: tie } : null;
    }
    case 'queues':
      // a burst of demand: the queue grows faster than it drains
      return { t, kind: 'surge', region: 0, dur: 30, mult: 1.8, svc: 'web' };
    case 'consensus': {
      const members = c.b.def.nodes.filter(n => n.units?.some(u => u.cluster === 'users0'));
      return members.length ? { t, kind: 'damage', node: members[variant % members.length]!.id, amount: 1 } : null;
    }
    case 'virtualization':
      return { t, kind: 'damage', node: c.servers[0]!, amount: 1 };
    case 'memory': {
      const sv = c.servers[variant % Math.max(1, c.servers.length)];
      return sv ? { t, kind: 'deploy', node: sv, svc: 'app' } : null;
    }
    case 'chain':
      return c.ica ? { t, kind: 'revoke', node: c.ica } : null;
    case 'integrity': {
      const st = c.b.def.nodes.filter((x) => x.type === 'storage').map((x) => x.id);
      const id = st[variant % Math.max(1, st.length)] ?? c.focus.integrity;
      return id ? { t, kind: 'corrupt', node: id, amount: 0.4 } : null;
    }
    case 'srlg': {
      const g = c.srlgs[variant % Math.max(1, c.srlgs.length)];
      return g ? { t, kind: 'srlgCut', srlg: g } : null;
    }
    case 'deadlock':
      return f ? { t, kind: 'damage', node: f, amount: 1 } : null;
    default:
      // certs and keys teach through timers set in the starting state, not through an event
      return null;
  }
}

/** Mechanics introduced in the last few levels before n (not at n itself). */
function recentIntros(n: number, span = 3): string[] {
  const out: string[] = [];
  for (let k = Math.max(1, n - span); k < n; k++) out.push(...introducedAt(k));
  return out;
}

/**
 * An intro level is a short lesson in three beats:
 *  1. the new system fails on its own, early, with nothing else going on;
 *  2. the same failure again, somewhere else, once the first is understood;
 *  3. the new failure together with an ordinary one the player already knows.
 * No random extras: everything that happens is part of the lesson.
 */
function lessonSchedule(c: Ctx, duration: number): EventDef[] {
  const { rng } = c;
  const ev: EventDef[] = [];
  const intro = introducedAt(c.n);
  const t1 = 10 + rng.int(4);
  const t2 = Math.round(duration * 0.42);
  const t3 = Math.round(duration * 0.7);
  intro.forEach((m, k) => {
    const a = lessonEvent(c, m, 0, t1 + k * 6);
    const b = lessonEvent(c, m, 1, t2 + k * 6);
    const d = lessonEvent(c, m, 2, t3 + 4 + k * 6);
    for (const e of [a, b, d]) if (e) ev.push(e);
    if (m === 'consensus') {
      const second = lessonEvent(c, m, 1, t1);
      if (second) ev.push(second);
    }
    if (m === 'backup') ev.push({ t: t1 + 4, kind: 'trip', node: c.plants[0]! });
    if (m === 'blackstart') ev.push({ t: t1, kind: 'trip', node: c.plants[0]! });

  });
  // the familiar half of the combination beat: an ordinary line fault, small enough to read
  const familiar = gentleLinks(c, (l) => !l.startsWith('power-'));
  if (familiar.length) ev.push({ t: t3, kind: 'cut', link: familiar[rng.int(Math.min(3, familiar.length))]! });
  return ev.filter((e) => e.t > 0 && e.t < duration - 6).sort((a, b) => a.t - b.t);
}

function schedule(c: Ctx, duration: number): EventDef[] {
  const { rng, d, M, n } = c;
  if (c.kind === 'intro' && n > 1) return lessonSchedule(c, duration);
  const ev: EventDef[] = [];
  const fresh = recentIntros(n).filter((m) => M.has(m));
  const boss = c.kind === 'crisis' || c.kind === 'finale';
  const count = Math.max(1, Math.round((2 + d * 14 + (c.regions.length - 1) * 2) * (boss ? 1.4 : 1) * (fresh.length ? 0.85 : 1) * (1 + 0.3 * c.k)));
  const warn = Math.max(0, Math.round(16 * (1 - d * 1.15)));
  const compound = Math.max(0, Math.min(0.6, (n - 450) / 500));
  const t0 = n <= 3 ? 7 : 6 + rng.int(6);
  const t1 = duration - 12;
  // most trouble lands where it cuts someone off; some still hits redundant kit,
  // which tests whether the player can tell a symptom from a non-event
  const impact = analyseImpact(c.b.def);
  const lw = c.cuttable.map((id) => 1 + Math.min(10, 2.5 * (impact.link.get(id) ?? 0)));
  const nw = c.breakable.map((id) => 1 + Math.min(10, 2 * (impact.node.get(id) ?? 0)));
  const pickLink = () => rng.weighted(c.cuttable, lw);
  const pickNode = () => rng.weighted(c.breakable, nw);
  type Gen = () => EventDef | null;
  const menu: [Gen, number][] = [
    [() => ({ t: 0, kind: 'cut', link: pickLink() }), 5],
    [() => ({ t: 0, kind: 'damage', node: pickNode(), amount: Math.round(Math.min(1, 0.55 + c.k * 0.12 + rng.float() * 0.45) * 100) / 100, warn: d < 0.3 ? 0 : undefined }), n > 8 ? 4 : 0],
  ];
  if (c.plants.length) menu.push([() => ({ t: 0, kind: 'trip', node: rng.pick(c.plants) }), 2]);
  if (n >= 40) menu.push([() => ({ t: 0, kind: 'storm', region: rng.int(c.regions.length), dur: 25 + rng.int(35), power: Math.round((0.5 + d * 0.5) * 100) / 100, warn }), 1.4]);
  if (M.has('routing') && n >= 58) menu.push([() => ({ t: 0, kind: 'surge', region: rng.int(c.regions.length), dur: 20 + rng.int(30), mult: Math.round((1.3 + d * 0.6) * 100) / 100, svc: M.has('web') ? 'web' : undefined, warn: Math.round(warn / 2) }), 1.2]);
  if (M.has('cooling') || (M.has('power') && n >= 140)) menu.push([() => ({ t: 0, kind: 'heatwave', region: rng.int(c.regions.length), dur: 40 + rng.int(40), power: Math.round((0.5 + d * 0.4) * 100) / 100, warn }), 1]);
  if (M.has('memory') && c.servers.length) menu.push([() => ({ t: 0, kind: 'deploy', node: rng.pick(c.servers), svc: 'app' }), 1.4]);
  if (M.has('memory') && c.servers.length && n >= 300) menu.push([() => ({ t: 0, kind: 'leak', node: rng.pick(c.servers), rate: Math.round((0.004 + d * 0.006) * 10000) / 10000 }), 0.6]);
  if (M.has('time') && M.has('satellite')) menu.push([() => ({ t: 0, kind: 'gpsLoss', dur: 40 + rng.int(60), warn }), 0.8]);
  if (M.has('satellite') && n >= 600) menu.push([() => ({ t: 0, kind: 'flare', dur: 30, power: 0.6, warn }), 0.4]);
  if (M.has('chain') && c.ica) menu.push([() => ({ t: 0, kind: 'revoke', node: 'ica' }), 0.3]);
  if (M.has('integrity')) menu.push([() => ({ t: 0, kind: 'corrupt', node: rng.pick(c.b.def.nodes.filter((x) => x.type === 'storage').map((x) => x.id)), amount: 0.35 }), 0.8]);
  if (c.srlgs.length) menu.push([() => ({ t: 0, kind: 'srlgCut', srlg: rng.pick(c.srlgs) }), 0.7]);
  if (n >= 700) menu.push([() => ({ t: 0, kind: 'quake', region: rng.int(c.regions.length), power: Math.round((0.3 + d * 0.3) * 100) / 100 }), 0.35]);
  // just after an intro, the new system keeps coming up, now mixed with the rest
  for (const m of fresh) if (lessonEvent(c, m, 0, 0)) menu.push([() => lessonEvent(c, m, 1 + rng.int(3), 0), 4]);
  const gens = menu.map((m) => m[0]);
  const weights = menu.map((m) => m[1]);
  // spread events over the shift with jitter, denser toward the end
  for (let k = 0; k < count; k++) {
    const u = (k + 0.3 + rng.float() * 0.4) / count;
    const t = Math.round((t0 + (t1 - t0) * Math.pow(u, 0.9)) * 10) / 10;
    const e = rng.weighted(gens, weights)();
    if (!e) continue;
    e.t = t;
    ev.push(e);
    if (rng.chance(compound)) {
      const e2 = rng.weighted(gens, weights)();
      if (e2) {
        e2.t = Math.round((t + 0.5 + rng.float() * 3.5) * 10) / 10;
        ev.push(e2);
      }
    }
  }
  // the first incident of level 1-type levels is always a simple cut
  if (n <= 10 && ev.length) ev[0] = { t: ev[0]!.t, kind: 'cut', link: c.cuttable[rng.int(Math.min(4, c.cuttable.length))]! };
  return ev.filter((e) => e.t > 0 && e.t < duration - 4).sort((a, b) => a.t - b.t);
}

// ------------------------------------------------------------------ objectives, tutorial

function objectives(c: Ctx): ObjectiveDef[] {
  const { d, rng } = c;
  // a lesson is judged gently: the point is to see the new system fail and come back
  const lesson = c.kind === 'intro' && c.n > 1 ? 0.08 : 0;
  const out: ObjectiveDef[] = [{ kind: 'uptime', target: Math.round(Math.min(0.93, Math.max(0.6, 0.72 + d * 0.16 + c.k * 0.02 - lesson)) * 100) / 100 }];
  const hosp = c.regions.flatMap((r) => r.hospitals);
  // protecting hospitals is only a hard requirement once they have backup generators to protect them with
  if (hosp.length) out.push({ kind: 'protect', nodes: hosp, min: Math.round((0.6 + d * 0.1) * 100) / 100, grace: Math.round(15 - d * 6), primary: c.M.has('backup') });
  if (c.M.has('consensus') && c.b.def.nodes.some((n) => n.units?.some((u) => u.cluster === 'users0'))) out.push({ kind: 'quorum', cluster: 'users0', min: 20, primary: false });
  if (c.kind === 'milestone' && c.n >= 51 && c.n <= 100) out.push({ kind: 'budget', max: Math.round(c.b.def.budget * 0.6), primary: false });
  if (c.M.has('certs') && c.servers.length && rng.chance(0.4)) out.push({ kind: 'renew', nodes: [c.servers[0]!], by: Math.round(c.b.def.duration * 0.8), primary: false });
  return out;
}

// These shifts include one outstanding maintenance call even when redundant paths keep
// aggregate uptime high. The incident's named equipment must return to work.
const FIELD_REPAIRS = new Set([11, 12, 23, 29, 52, 65, 102, 204, 933]);

/** Backup protects consumers, but these grid shifts also need firm generation back. */
function addGridRecovery(c: Ctx): void {
  const def = c.b.def;
  let event = def.events.find(e => (e.kind === 'trip' || (e.kind === 'damage' && e.amount >= 1)) && c.plants.includes(e.node));
  if (!event && c.plants.length) {
    event = { kind: 'trip', node: c.plants[0]!, t: Math.round(def.duration * 0.35) };
    def.events = [...def.events, event].sort((a, b) => a.t - b.t);
  }
  if (!event || !('node' in event)) return;
  const name = def.nodes.find(n => n.id === event.node)?.name ?? event.node;
  def.objectives.push({ kind: 'recover', condition: 'generating', target: event.node, after: event.t, label: `Restore main generation at ${name}` });
}

function addFieldRepair(c: Ctx): void {
  const def = c.b.def;
  const line = def.links.find(l => l.id && l.kind !== 'coolant' && c.regions[0]!.districts.includes(l.b));
  if (!line?.id) return;
  const first = def.events.find(e => e.kind === 'cut');
  const call = first?.kind === 'cut' && first.t < def.duration / 2 ? first : { t: 9, kind: 'cut' as const, link: line.id };
  if (call !== first) def.events = [...def.events, call].sort((a, b) => a.t - b.t);
  const l = def.links.find(l => l.id === call.link)!;
  const name = (id: string) => def.nodes.find(n => n.id === id)?.name ?? id;
  def.objectives.push({ kind: 'recover', target: call.link, condition: 'line', after: call.t, label: `Reconnect ${name(l.a)} – ${name(l.b)}` });
}

function addLessonGoal(c: Ctx): void {
  const def = c.b.def;
  const m = introducedAt(c.n)[0]!;
  const f = c.focus[m];
  const first = def.events[0];
  const name = (id: string) => def.nodes.find(n => n.id === id)?.name ?? id;
  const after = m === 'keys' ? 10 : first?.t ?? 10;
  const add = (target: string, condition: Extract<ObjectiveDef, {kind: 'recover'}>['condition'], label: string, svc?: string) =>
    def.objectives.push({ kind: 'recover', target, condition, after, label, svc });
  switch (m) {
    case 'certs': {
      const node = def.nodes.find(n => n.id === f)!;
      node.certExp = 38;
      def.objectives.push({kind: 'renew', nodes: [f!], by: def.duration - 5, label: `Renew ${name(f!)}’s certificate`});
      break;
    }
    case 'keys': add(f!, 'freshKey', `Rotate the worn login key on ${name(f!)}`, 'auth'); break;
    case 'virtualization': add(f!, 'workload', `Move an application to spare ${name(f!)} during the ${name(c.servers[0]!)} outage`, 'app'); break;
    case 'shedding': add(f!, 'shed', `Shed ${name(f!)} first during the supply shortfall`); break;
    case 'priority':
      def.nodes.find(n => n.id === f)!.prio = 1;
      add(f!, 'priority', `Give ${name(f!)} critical power priority`); break;
    case 'memory': add(c.servers[0]!, 'cleanMemory', `Clear the leaking application on ${name(c.servers[0]!)}`, 'app'); break;
    case 'chain': add(f!, 'issuer', `Restore trust in ${name(f!)}`); break;
    case 'integrity': add(f!, 'integrity', `Scrub the damaged copy on ${name(f!)}`); break;
    case 'consensus': add('users0', 'majority', 'Restore a majority of the users0 database replicas'); break;
    case 'srlg':
    case 'flow':
    case 'international': {
      const l = first?.kind === 'srlgCut' ? def.links.find(l => l.srlg === first.srlg) : first?.kind === 'cut' ? def.links.find(l => l.id === first.link) : undefined;
      if (l?.id) add(l.id, 'line', `Reconnect ${name(l.a)} – ${name(l.b)}`);
      break;
    }
    default:
      if (first?.kind === 'trip') add(first.node, 'generating', `Bring ${name(first.node)} back online`);
      else if (first?.kind === 'damage') add(first.node, 'online', `Restore ${name(first.node)}`);
  }
}

// ------------------------------------------------------------------ entry point

export function generateLevel(n: number, opts: GenOptions = {}): ScenarioDef {
  const campaign = opts.campaign ?? 'main';
  const attempt = opts.attempt ?? 0;
  const intensity = opts.intensity ?? 0;
  const seedStr = opts.seed ?? `${campaign}:${n}:g${GEN_VERSION}:a${attempt}`;
  const rng = new Rng(seedStr);
  const ch = chapterOf(n);
  // attempts re-roll the layout; intensity (found by the bot offline) tunes the pressure
  // intro levels are lessons: the smallest map the chapter allows, so the new system stands out
  const lessonLevel = levelKind(n) === 'intro' && n > 1;
  const d = Math.max(0, Math.min(1, opts.difficulty ?? (lessonLevel ? Math.min(difficultyAt(n), ch.diff[0] + 0.02) : difficultyAt(n))));
  const kind = levelKind(n);
  const mech = opts.mechanics ?? mechanicsAt(n);
  const M = new Set(mech);
  const span = ch.regions[1] - ch.regions[0];
  const k = Math.max(1, Math.min(4, ch.regions[0] + (span > 0 && (kind === 'crisis' || rng.chance(d - ch.diff[0] > 0.04 ? 0.5 : 0.2)) ? 1 : 0)));
  const regions = makeRegions(k, rng);
  const cols = k <= 2 ? k : 2;
  const rows = k <= 2 ? 1 : 2;
  const duration = Math.round(Math.max(lessonLevel ? 110 : 0, Math.min(260, 55 + d * 180 + (kind === 'crisis' ? 30 : 0))) / 5) * 5;
  const b = new ScenarioBuilder(opts.id ?? levelId(n, campaign), opts.title ?? '', {
    seed: rng.int(2 ** 31), contentVersion: 2, genVersion: GEN_VERSION, chapter: ch.id, level: n, difficulty: Math.round(d * 1000) / 1000,
    world: { w: cols * RW, h: rows * RH }, duration, startHour: 6 + rng.int(14), dayLength: 480,
    hints: n <= 300 || kind === 'intro' ? 'full' : n <= 800 ? 'partial' : 'none',
    pressure: Math.round(Math.max(0.3, 0.45 + d * 0.85 + intensity * 0.1 - (lessonLevel ? 0.15 : 0)) * 100) / 100,
    tags: [kind],
  });
  b.mechanics(...mech);
  if (M.has('shedding')) b.automation('ufls');
  for (const R of regions) b.region(R.id, R.name, R.x, R.y, R.w, R.h);
  const c: Ctx = {
    n, k: intensity, b, rng, M, d, kind, regions, names: rng.shuffle([...DISTRICTS]), types: new Map(), pos: new Map(), cuttable: [], breakable: [],
    servers: [], plants: [], srlgs: [], focus: {},
  };
  for (const R of regions) telecom(c, R);
  for (const R of regions) network(c, R);
  for (const R of regions) power(c, R);
  // datacentres in the first region, and a second one late in the campaign
  datacenter(c, regions[0]!);
  if (regions.length > 1 && d > 0.75) datacenter(c, regions[1]!);
  for (const R of regions) if (R.routers.length) trustExtras(c, R);
  for (const R of regions) water(c, R);
  interconnect(c);
  wirePower(c);
  sizeGeneration(c);
  // crews: one per depot, plus more for big maps, minus scarcity at high difficulty
  const phys = c.breakable.length + c.cuttable.length / 3;
  b.def.crews = Math.max(1, Math.min(6, Math.round(phys / (9 + d * 8)) + (n < 6 ? 0 : 0)));
  b.def.budget = Math.round(100 + d * 500);
  b.def.events = schedule(c, duration);
  b.def.objectives = objectives(c);
  if (lessonLevel) addLessonGoal(c);
  if (campaign === 'main' && [167, 787, 986].includes(n)) addGridRecovery(c);
  if (!lessonLevel && (FIELD_REPAIRS.has(n) || campaign === 'daily' || campaign === 'weekly' || campaign === 'custom')) addFieldRepair(c);

  b.def.title = opts.title ?? titleFor(c);
  b.def.brief = briefFor(c);
  const def = b.build();
  // Provide a real control route to the regional breakers and generators.
  // Append after incident selection so adding telemetry does not reshuffle the seed.
  if (M.has('scada')) {
    for (const node of def.nodes) {
      if (!registry().type(node.type).scada) continue;
      const region = regions[node.region ?? 0]!;
      if (region.routers[0]) def.links.push({ id: `control-${node.id}`, a: node.id, b: region.routers[0], kind: 'fiber', cap: 12 });
    }
  }
  if (!opts.preview) calibrate(def);
  return def;
}

/** Incident-style names, keyed by the kind of trouble the level schedules. */
const TROUBLE: Record<string, string[]> = {
  storm: ['Storm Front', 'Squall Line', 'Gale Warning', 'Whiteout', 'Ice Storm', 'Downpour'],
  heatwave: ['Heat Dome', 'Dog Days', 'Hot Aisle', 'Scorcher', 'Afterglow'],
  cut: ['Backhoe', 'Severed', 'Last Mile', 'Dig Site', 'Loose Ends'],
  srlgCut: ['Shared Trench', 'Same Conduit', 'Common Cause'],
  damage: ['Wear and Tear', 'Rust', 'Brownfield', 'Slow Burn', 'Patchwork'],
  trip: ['Tripwire', 'Breaker Day', 'Short Circuit', 'Spark Gap'],
  surge: ['Rush Hour', 'Thundering Herd', 'Flash Crowd', 'Load Spike', 'Doorbuster'],
  deploy: ['Bad Push', 'Friday Deploy', 'Rollback', 'Hotfix', 'Config Drift'],
  gpsLoss: ['Holdover', 'Lost Time', 'Drift', 'Skewed'],
  flare: ['Solar Flare', 'Northern Lights', 'Sunspot'],
  quake: ['Aftershock', 'Fault Line', 'Tremor'],
  revoke: ['Revoked', 'Broken Chain', 'Trust Fall'],
  corrupt: ['Bit Rot', 'Silent Corruption', 'Checksum'],
  leak: ['Slow Leak', 'Undertow', 'Memory Lane', 'Creep'],
};
const QUIET = ['Night Shift', 'Overtime', 'Quiet Hours', 'Dial Tone', 'Heartbeat', 'Clockwork'];

function titleFor(c: Ctx): string {
  const { rng } = c;
  // the dominant kind of trouble names the level
  const weight = new Map<string, number>();
  for (const e of c.b.def.events) if (e.kind !== 'message') weight.set(e.kind, (weight.get(e.kind) ?? 0) + 1);
  let kind = '';
  let best = 0;
  for (const [k, w] of weight) {
    if (TROUBLE[k] && (w > best || (w === best && k < kind))) {
      kind = k;
      best = w;
    }
  }
  const nouns = kind ? TROUBLE[kind]! : QUIET;
  const noun = nouns[rng.int(nouns.length)]!;
  // named after a place on the map, the way real outages get remembered
  const districts = c.b.def.nodes.filter((n) => n.type === 'district' && n.name).map((n) => n.name!);
  const places = (c.regions.length > 1 && rng.chance(0.5)) || !districts.length ? c.regions.map((r) => r.name) : districts;
  const place = places[rng.int(places.length)]!;
  return c.kind === 'finale' ? 'Entropy' : `${place} ${noun}`;
}

function briefFor(c: Ctx): string {
  const reg = registry();
  const intro = introducedAt(c.n);
  if (intro.length) {
    // name what is new and leave the rest to play: the "?" on each component explains it on request
    const fresh = [...new Set(c.b.def.nodes.map((x) => reg.types.get(x.type)).filter((t) => t && intro.includes(t.mechanic)).map((t) => t!.name))];
    return fresh.length ? `New on this map: ${fresh.join(', ')}.` : `New this shift: ${intro.map((m) => reg.mechanics.get(m)?.name.toLowerCase() ?? m).join(', ')}.`;
  }
  const regionNames = c.regions.map((r) => r.name).join(', ');
  if (c.kind === 'crisis') return `Major crisis across ${regionNames}. Expect failures to arrive together and feed each other.`;
  if (c.kind === 'milestone') return `A hard shift in ${regionNames}. Fix roots early; symptoms will pile up fast.`;
  const lines = [
    `Keep ${regionNames} running until the shift ends.`,
    `Routine shift in ${regionNames}. Nothing is ever routine.`,
    `${regionNames}: crews are short and the equipment is old.`,
    `Forecast for ${regionNames}: trouble.`,
  ];
  return lines[c.n % lines.length]!;
}
