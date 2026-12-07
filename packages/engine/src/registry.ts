/**
 * Extensible infrastructure registry.
 *
 * Node types, link kinds, services and mechanics are data. The simulation's
 * systems read the capability blocks of a type (power, gen, hub, compute,
 * builtin services, radio, clock, cert...) instead of switching on type ids,
 * so a new infrastructure type only needs a registry entry. Level packs can
 * reference registered ids but cannot add code.
 */
import type { InfraType, LinkKind, ServiceDef } from './types.ts';

export interface MechanicDef {
  id: string;
  name: string;
  domain: string;
  summary: string;
  /** mechanics that should be introduced before this one */
  after?: string[];
}

export class Registry {
  readonly types = new Map<string, InfraType>();
  readonly links = new Map<string, LinkKind>();
  readonly services = new Map<string, ServiceDef>();
  readonly mechanics = new Map<string, MechanicDef>();
  private svcOrderCache: string[] | null = null;

  addType(t: InfraType): this {
    this.types.set(t.id, t);
    return this;
  }
  addLink(k: LinkKind): this {
    this.links.set(k.id, k);
    return this;
  }
  addService(s: ServiceDef): this {
    this.services.set(s.id, s);
    this.svcOrderCache = null;
    return this;
  }
  addMechanic(m: MechanicDef): this {
    this.mechanics.set(m.id, m);
    return this;
  }

  type(id: string): InfraType {
    const t = this.types.get(id);
    if (!t) throw new Error(`unknown node type '${id}'`);
    return t;
  }
  link(id: string): LinkKind {
    const k = this.links.get(id);
    if (!k) throw new Error(`unknown link kind '${id}'`);
    return k;
  }
  service(id: string): ServiceDef {
    const s = this.services.get(id);
    if (!s) throw new Error(`unknown service '${id}'`);
    return s;
  }

  /**
   * Services ordered top-down: a service appears before the services it depends on.
   * Demand flows in this order; quality is resolved in reverse.
   */
  serviceOrder(): string[] {
    if (this.svcOrderCache) return this.svcOrderCache;
    const out: string[] = [];
    const state = new Map<string, number>();
    const visit = (id: string): void => {
      const st = state.get(id);
      if (st === 2) return;
      if (st === 1) throw new Error(`service dependency cycle at '${id}'`);
      state.set(id, 1);
      const s = this.service(id);
      for (const d of [...s.deps, ...s.clientDeps]) visit(d.svc);
      state.set(id, 2);
      out.push(id);
    };
    for (const id of [...this.services.keys()].sort()) visit(id);
    out.reverse();
    this.svcOrderCache = out;
    return out;
  }
}

/* ------------------------------------------------------------------ */
/* Built-in content                                                    */
/* ------------------------------------------------------------------ */

const T = (t: InfraType): InfraType => t;

export const BUILTIN_TYPES: InfraType[] = [
  // ---------------------------------------------------------------- telecom
  T({
    id: 'district', domain: 'telecom', name: 'District', short: 'DST', shape: 'district', r: 22, physical: false,
    desc: 'Homes and businesses. Consumes power, phone service and web access. Unhappy districts drain public trust.',
    power: { demand: 6 }, consumes: [
      { svc: 'voice', base: 4 }, { svc: 'web', base: 6 }, { svc: 'alert', base: 1, during: 'storm' },
    ],
    water: { demand: 3 }, hazard: 0, repairTime: 8, rebootTime: 0, weight: 1, mechanic: 'basics',
    actions: ['priority'],
  }),
  T({
    id: 'hospital', domain: 'telecom', name: 'Hospital', short: 'HSP', shape: 'hospital', r: 22, physical: false,
    desc: 'Critical consumer. Its service counts several times more than a district, and outages here are priority breaches.',
    power: { demand: 5, ups: 20 }, consumes: [
      { svc: 'voice', base: 3 }, { svc: 'web', base: 3 }, { svc: 'alert', base: 1, during: 'storm' },
    ],
    water: { demand: 2 }, hazard: 0, repairTime: 8, rebootTime: 0, weight: 4, mechanic: 'power',
    actions: ['priority'],
  }),
  T({
    id: 'exchange', domain: 'telecom', name: 'Telephone Exchange', short: 'EXC', shape: 'exchange', r: 20, physical: true,
    desc: 'Circuit switch for landline calls. Calls that leave the local area need a trunk to the toll switch.',
    power: { demand: 3, ups: 6 }, builtin: [{ svc: 'voice', cap: 30 }], router: { cap: 260 },
    hazard: 1, repairTime: 10, rebootTime: 6, mechanic: 'basics', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'toll', domain: 'telecom', name: 'Toll Switch', short: 'TOL', shape: 'toll', r: 22, physical: true,
    desc: 'Long-distance trunk switch. Exchanges need it for calls between areas.',
    power: { demand: 4, ups: 6 }, builtin: [{ svc: 'trunk', cap: 60 }], router: { cap: 400 },
    hazard: 1, repairTime: 12, rebootTime: 8, mechanic: 'trunks', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'tower', domain: 'telecom', name: 'Cell Tower', short: 'CEL', shape: 'tower', r: 16, physical: true,
    desc: 'Radio access for districts in range. Needs power and a backhaul link. Neighbouring towers absorb traffic when one fails, until they congest.',
    power: { demand: 2, ups: 4 }, radio: { range: 260, cap: 90, kind: 'cell' }, router: { cap: 90 },
    hazard: 1.2, repairTime: 9, rebootTime: 5, mechanic: 'cells', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'satgs', domain: 'telecom', name: 'Satellite Ground Station', short: 'SAT', shape: 'dish', r: 20, physical: true,
    desc: 'Satellite uplink: a slow, high-latency path between distant stations, and the GPS time reference for time servers.',
    power: { demand: 3, ups: 10 }, sat: { cap: 60 }, router: { cap: 120 }, builtin: [{ svc: 'gps', cap: 999 }],
    hazard: 0.8, repairTime: 12, rebootTime: 8, mechanic: 'satellite', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'broadcast', domain: 'telecom', name: 'Broadcast Tower', short: 'BRD', shape: 'broadcast', r: 18, physical: true,
    desc: 'Emergency alert radio for every district in range. Needs power, the operations-center feed and accurate time for simulcast.',
    power: { demand: 3 }, radio: { range: 420, cap: 999, kind: 'broadcast' }, builtin: [{ svc: 'alert', cap: 999 }],
    clock: true, hazard: 0.8, repairTime: 10, rebootTime: 5, mechanic: 'broadcast', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'eoc', domain: 'telecom', name: 'Emergency Operations Center', short: 'EOC', shape: 'eoc', r: 20, physical: true,
    desc: 'Produces the alert feed that broadcast towers air.',
    power: { demand: 2, ups: 30 }, builtin: [{ svc: 'feed', cap: 999 }],
    hazard: 0.5, repairTime: 10, rebootTime: 5, mechanic: 'broadcast', actions: ['repair', 'reboot'],
  }),
  // ---------------------------------------------------------------- network
  T({
    id: 'router', domain: 'network', name: 'Router', short: 'RTR', shape: 'router', r: 15, physical: true,
    desc: 'Forwards packets. Past its throughput it drops packets, which triggers retransmissions.',
    power: { demand: 2, ups: 6 }, router: { cap: 300 },
    hazard: 1, repairTime: 8, rebootTime: 4, mechanic: 'routing', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'ixp', domain: 'network', name: 'Internet Exchange', short: 'IXP', shape: 'ixp', r: 24, physical: true,
    desc: 'Where regional networks interconnect. Very high throughput, and a single point of failure if you let it be one.',
    power: { demand: 5, ups: 10 }, router: { cap: 1400 },
    hazard: 0.7, repairTime: 14, rebootTime: 8, mechanic: 'international', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'dns', domain: 'network', name: 'DNS Resolver', short: 'DNS', shape: 'dns', r: 15, physical: true,
    desc: 'Turns names into addresses. Caches answers from the root servers, so it keeps working for a while after the root becomes unreachable.',
    power: { demand: 1, ups: 6 }, builtin: [{ svc: 'dns', cap: 80 }],
    hazard: 0.8, repairTime: 7, rebootTime: 4, mechanic: 'dns', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'rootdns', domain: 'network', name: 'Root Name Server', short: 'ROOT', shape: 'rootdns', r: 18, physical: true,
    desc: 'Authoritative source for resolvers. Resolver caches hide its outages until their records expire.',
    power: { demand: 2, ups: 10 }, builtin: [{ svc: 'rootdns', cap: 120 }],
    hazard: 0.5, repairTime: 10, rebootTime: 6, mechanic: 'dns', actions: ['repair', 'reboot'],
  }),
  T({
    id: 'webhost', domain: 'compute', name: 'Web Host', short: 'WEB', shape: 'server', r: 16, physical: true,
    desc: 'A single machine serving web pages. Simple, and alone.',
    power: { demand: 2, ups: 6 }, builtin: [{ svc: 'web', cap: 60, standalone: true }], heat: { gen: 0.5, mass: 8, passive: 0.6 },
    hazard: 1, repairTime: 8, rebootTime: 5, mechanic: 'web', actions: ['repair', 'reboot', 'toggle', 'policy', 'throttle'],
  }),
  T({
    id: 'lb', domain: 'network', name: 'Load Balancer', short: 'LB', shape: 'lb', r: 16, physical: true,
    desc: 'Spreads web traffic across app instances according to their health checks.',
    power: { demand: 1, ups: 6 }, builtin: [{ svc: 'web', cap: 400 }],
    hazard: 0.8, repairTime: 8, rebootTime: 4, mechanic: 'compute', actions: ['repair', 'reboot', 'toggle', 'throttle'],
  }),
  // ---------------------------------------------------------------- power
  T({
    id: 'plant', domain: 'power', name: 'Thermal Power Plant', short: 'PLT', shape: 'plant', r: 30, physical: true,
    desc: 'Large, slow generator. Ramps gradually and needs grid power to start, so it cannot start a dead grid on its own.',
    gen: { kind: 'plant', cap: 120, ramp: 0.06, startTime: 10, blackStart: false, aux: 0.05 }, scada: true,
    hazard: 0.6, repairTime: 18, rebootTime: 10, mechanic: 'power', actions: ['repair', 'start', 'toggle'],
  }),
  T({
    id: 'hydro', domain: 'power', name: 'Hydro Station', short: 'HYD', shape: 'hydro', r: 26, physical: true,
    desc: 'Fast-ramping generator that can black-start: it can energise a dead grid.',
    gen: { kind: 'hydro', cap: 60, ramp: 0.25, startTime: 4, blackStart: true }, scada: true,
    hazard: 0.4, repairTime: 16, rebootTime: 6, mechanic: 'blackstart', actions: ['repair', 'start', 'toggle'],
  }),
  T({
    id: 'solar', domain: 'power', name: 'Solar Farm', short: 'SOL', shape: 'solar', r: 22, physical: true,
    desc: 'Output follows the sun and drops in storms. No output at night.',
    gen: { kind: 'solar', cap: 40, ramp: 1, startTime: 1, blackStart: false },
    hazard: 0.5, repairTime: 10, rebootTime: 2, mechanic: 'power', actions: ['repair', 'toggle'],
  }),
  T({
    id: 'wind', domain: 'power', name: 'Wind Farm', short: 'WND', shape: 'wind', r: 22, physical: true,
    desc: 'Output varies with the wind. Storms raise output until the turbines cut out.',
    gen: { kind: 'wind', cap: 40, ramp: 1, startTime: 2, blackStart: false },
    hazard: 0.7, repairTime: 12, rebootTime: 3, mechanic: 'power', actions: ['repair', 'toggle'],
  }),
  T({
    id: 'battery', domain: 'power', name: 'Grid Battery', short: 'BAT', shape: 'battery', r: 18, physical: true,
    desc: 'Charges from surplus and discharges instantly to cover deficits and slow ramps. Limited energy.',
    gen: { kind: 'battery', cap: 30, ramp: 10, startTime: 0, blackStart: true, storage: 30 * 90 },
    hazard: 0.6, repairTime: 10, rebootTime: 2, mechanic: 'storage', actions: ['repair', 'toggle'],
  }),
  T({
    id: 'genset', domain: 'power', name: 'Backup Generator', short: 'GEN', shape: 'genset', r: 14, physical: true,
    desc: 'Diesel backup for the equipment it is wired to. Takes a few seconds to start and burns fuel. Crews refuel it.',
    gen: { kind: 'genset', cap: 10, ramp: 2, startTime: 4, blackStart: true, fuel: 90 },
    hazard: 0.9, repairTime: 8, rebootTime: 3, mechanic: 'backup', actions: ['repair', 'start', 'toggle', 'refuel'],
  }),
  T({
    id: 'substation', domain: 'power', name: 'Substation', short: 'SUB', shape: 'substation', r: 18, physical: true,
    desc: 'Transforms and distributes power. Trips if pushed past its rating for too long.',
    hub: { cap: 60 }, scada: true,
    hazard: 0.8, repairTime: 12, rebootTime: 4, mechanic: 'power', actions: ['repair', 'reset', 'toggle'],
  }),
  T({
    id: 'scada', domain: 'power', name: 'Grid Control Center', short: 'SCD', shape: 'scada', r: 20, physical: true,
    desc: 'Remote commands to substations and plants pass through this center. When disconnected, crews operate the equipment on site. Local under-frequency protection stays active.',
    power: { demand: 2, ups: 15 }, builtin: [{ svc: 'scada', cap: 999 }],
    hazard: 0.5, repairTime: 12, rebootTime: 6, mechanic: 'scada', actions: ['repair', 'reboot'],
  }),
  // ---------------------------------------------------------------- compute
  T({
    id: 'server', domain: 'compute', name: 'Server Host', short: 'SRV', shape: 'server', r: 17, physical: true,
    desc: 'Runs software instances that share its CPU and memory. Generates heat proportional to load.',
    power: { demand: 3, ups: 8 }, compute: { cpu: 100, slots: 3 }, heat: { gen: 1, mass: 6, passive: 0.25 },
    clock: true,
    hazard: 1, repairTime: 9, rebootTime: 6, mechanic: 'compute', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'chiller', domain: 'compute', name: 'Chiller', short: 'CHL', shape: 'chiller', r: 18, physical: true,
    desc: 'Removes heat from the servers it is piped to. Draws a lot of power.',
    power: { demand: 5 }, cooling: { cap: 4 },
    hazard: 1, repairTime: 10, rebootTime: 4, mechanic: 'cooling', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'storage', domain: 'compute', name: 'Storage Array', short: 'STO', shape: 'storage', r: 17, physical: true,
    desc: 'Persistent storage for databases. Silent data corruption builds up until a scrub verifies the hashes.',
    power: { demand: 2, ups: 8 }, builtin: [{ svc: 'storage', cap: 200 }],
    hazard: 0.8, repairTime: 10, rebootTime: 5, mechanic: 'consensus', actions: ['repair', 'reboot', 'scrub'],
  }),
  // ---------------------------------------------------------------- trust
  T({
    id: 'ica', domain: 'trust', name: 'Issuing CA', short: 'CA', shape: 'ca', r: 17, physical: true,
    desc: 'Intermediate certificate authority. Renews leaf certificates over the network, but only while its own certificate is valid.',
    power: { demand: 1, ups: 10 }, cert: true, clock: true, issuer: 'intermediate',
    hazard: 0.5, repairTime: 10, rebootTime: 5, mechanic: 'certs', actions: ['repair', 'reboot', 'renew'],
  }),
  T({
    id: 'rootca', domain: 'trust', name: 'Offline Root CA', short: 'ROOT', shape: 'rootca', r: 19, physical: true,
    desc: 'Air-gapped root of trust. Only a crew on site can sign a new issuing-CA certificate (a key ceremony).',
    issuer: 'root', hazard: 0.1, repairTime: 14, rebootTime: 0, mechanic: 'chain', actions: ['ceremony'],
  }),
  T({
    id: 'timesrv', domain: 'trust', name: 'Time Server', short: 'NTP', shape: 'timesrv', r: 15, physical: true,
    desc: 'Keeps clocks in sync, disciplined by GPS. It holds time for a while after losing GPS, then drifts.',
    power: { demand: 1, ups: 10 }, builtin: [{ svc: 'time', cap: 999 }], clock: true,
    hazard: 0.6, repairTime: 8, rebootTime: 4, mechanic: 'time', actions: ['repair', 'reboot'],
  }),
  // ---------------------------------------------------------------- ops
  T({
    id: 'depot', domain: 'ops', name: 'Crew Depot', short: 'DEP', shape: 'depot', r: 18, physical: false, depot: true,
    desc: 'Repair crews start here and return here between jobs.',
    hazard: 0, repairTime: 0, rebootTime: 0, mechanic: 'basics', actions: [],
  }),
  T({
    id: 'noc', domain: 'ops', name: 'Network Operations Center', short: 'NOC', shape: 'noc', r: 22, physical: true, noc: true,
    desc: 'Collects telemetry. Equipment that cannot reach a NOC shows its last known state, greyed out.',
    power: { demand: 2, ups: 30 }, builtin: [{ svc: 'mon', cap: 999 }],
    hazard: 0.4, repairTime: 10, rebootTime: 6, mechanic: 'monitoring', actions: ['repair', 'reboot'],
  }),
  // ---------------------------------------------------------------- water (expansion domain)
  T({
    id: 'pump', domain: 'water', name: 'Pumping Station', short: 'PMP', shape: 'pump', r: 18, physical: true,
    desc: 'Pressurises the water network. Needs power and SCADA control.',
    power: { demand: 4 }, water: { source: 40 }, scada: true,
    hazard: 0.9, repairTime: 12, rebootTime: 5, mechanic: 'water', actions: ['repair', 'reboot', 'toggle'],
  }),
  T({
    id: 'reservoir', domain: 'water', name: 'Reservoir', short: 'RSV', shape: 'reservoir', r: 20, physical: true,
    desc: 'Gravity-fed water storage. Keeps pressure up for a while when pumps fail.',
    water: { source: 15 }, hazard: 0.2, repairTime: 12, rebootTime: 0, mechanic: 'water', actions: ['repair'],
  }),
];

export const BUILTIN_LINKS: LinkKind[] = [
  { id: 'power', medium: 'power', name: 'Power Line', cap: 60, latPerK: 0, latBase: 0, physical: true, buildCost: 30, maxLen: 700, mechanic: 'power', weather: 0.4 },
  { id: 'hv', medium: 'power', name: 'Transmission Line', cap: 160, latPerK: 0, latBase: 0, physical: true, buildCost: 60, maxLen: 1600, mechanic: 'flow', weather: 0.5 },
  { id: 'coolant', medium: 'coolant', name: 'Coolant Loop', cap: 99, latPerK: 0, latBase: 0, physical: true, buildCost: 20, maxLen: 300, mechanic: 'cooling' },
  { id: 'pipe', medium: 'water', name: 'Water Main', cap: 50, latPerK: 0, latBase: 0, physical: true, buildCost: 40, maxLen: 600, mechanic: 'water' },
  { id: 'copper', medium: 'data', name: 'Copper Line', cap: 40, latPerK: 0.02, latBase: 0.01, physical: true, buildCost: 10, maxLen: 500, mechanic: 'basics', weather: 0.2 },
  { id: 'fiber', medium: 'data', name: 'Fiber', cap: 220, latPerK: 0.012, latBase: 0.004, physical: true, buildCost: 25, maxLen: 1400, mechanic: 'routing' },
  { id: 'microwave', medium: 'data', name: 'Microwave Link', cap: 80, latPerK: 0.01, latBase: 0.004, physical: true, buildCost: 15, maxLen: 900, mechanic: 'routing', weather: 0.8 },
  { id: 'subsea', medium: 'data', name: 'Subsea Cable', cap: 900, latPerK: 0.03, latBase: 0.02, physical: true, buildCost: 200, maxLen: 6000, mechanic: 'international' },
  { id: 'radio', medium: 'data', name: 'Radio Access', cap: 90, latPerK: 0.01, latBase: 0.015, physical: false, mechanic: 'cells', weather: 0.5 },
  { id: 'sat', medium: 'data', name: 'Satellite Hop', cap: 60, latPerK: 0, latBase: 0.55, physical: false, mechanic: 'satellite', weather: 0.6 },
  { id: 'air', medium: 'data', name: 'Broadcast', cap: 999, latPerK: 0, latBase: 0.01, physical: false, mechanic: 'broadcast', weather: 0.2 },
];

const S = (s: ServiceDef): ServiceDef => s;

export const BUILTIN_SERVICES: ServiceDef[] = [
  S({ id: 'voice', name: 'Phone calls', kind: 'circuit', timeout: 0, bw: 1, deps: [{ svc: 'trunk', frac: 0.35, weight: 0.35 }], clientDeps: [], cpu: 0, mem: 0, mechanic: 'basics', color: '#3cffa0' }),
  S({ id: 'trunk', name: 'Trunk calls', kind: 'circuit', timeout: 0, bw: 1, deps: [], clientDeps: [], cpu: 0, mem: 0, mechanic: 'trunks', color: '#3cffa0' }),
  S({ id: 'web', name: 'Web access', kind: 'request', timeout: 2, bw: 1.5, deps: [{ svc: 'app', frac: 1, weight: 1, mode: 'spread' }], clientDeps: [{ svc: 'dns', frac: 0.08, weight: 1 }], cpu: 0.8, mem: 0.004, mechanic: 'web', color: '#2de2e6' }),
  S({ id: 'app', name: 'Application', kind: 'request', timeout: 2, bw: 1.5, deps: [
    { svc: 'cache', frac: 1, weight: 0, mode: 'accelerate' },
    { svc: 'db', frac: 0.5, weight: 0.85 },
    { svc: 'auth', frac: 0.25, weight: 0.9 },
  ], clientDeps: [], cpu: 1, mem: 0.005, mechanic: 'compute', color: '#2de2e6' }),
  S({ id: 'cache', name: 'Cache', kind: 'request', timeout: 1, bw: 1, deps: [], clientDeps: [], cpu: 0.15, mem: 0.002, mechanic: 'cache', color: '#56f0ff' }),
  S({ id: 'db', name: 'Database', kind: 'request', timeout: 2, bw: 1, deps: [{ svc: 'storage', frac: 0.4, weight: 1 }], clientDeps: [], secure: true, cpu: 1.2, mem: 0.006, writes: 0.35, mechanic: 'consensus', color: '#ff4fd8' }),
  S({ id: 'auth', name: 'Authentication', kind: 'request', timeout: 1.5, bw: 0.4, deps: [{ svc: 'db', frac: 0.2, weight: 0.8, grace: 20 }], clientDeps: [], secure: true, cpu: 1.4, mem: 0.003, mechanic: 'auth', color: '#b388ff' }),
  S({ id: 'storage', name: 'Block storage', kind: 'request', timeout: 2, bw: 1, deps: [], clientDeps: [], cpu: 0.2, mem: 0, mechanic: 'consensus', color: '#ff4fd8' }),
  S({ id: 'dns', name: 'Name resolution', kind: 'request', timeout: 1, bw: 0.1, deps: [{ svc: 'rootdns', frac: 0.05, weight: 1, grace: 40 }], clientDeps: [], cpu: 0.2, mem: 0.001, mechanic: 'dns', color: '#8affc1' }),
  S({ id: 'rootdns', name: 'Root DNS', kind: 'request', timeout: 1, bw: 0.1, deps: [], clientDeps: [], cpu: 0.1, mem: 0, mechanic: 'dns', color: '#8affc1' }),
  S({ id: 'time', name: 'Time sync', kind: 'request', timeout: 1, bw: 0.02, deps: [{ svc: 'gps', frac: 0.01, weight: 1, grace: 60 }], clientDeps: [], cpu: 0, mem: 0, mechanic: 'time', color: '#ffe066' }),
  S({ id: 'gps', name: 'GPS reference', kind: 'request', timeout: 2, bw: 0, deps: [], clientDeps: [], cpu: 0, mem: 0, mechanic: 'time', color: '#ffe066' }),
  S({ id: 'feed', name: 'Alert feed', kind: 'request', timeout: 2, bw: 0.2, deps: [], clientDeps: [], cpu: 0, mem: 0, mechanic: 'broadcast', color: '#ff9f43' }),
  S({ id: 'alert', name: 'Emergency alerts', kind: 'circuit', timeout: 0, bw: 0, deps: [{ svc: 'feed', frac: 0.01, weight: 1, grace: 8 }], clientDeps: [], cpu: 0, mem: 0, mechanic: 'broadcast', color: '#ff9f43' }),
  S({ id: 'scada', name: 'Grid control', kind: 'request', timeout: 2, bw: 0.05, deps: [], clientDeps: [], cpu: 0, mem: 0, mechanic: 'scada', color: '#ffb000' }),
  S({ id: 'mon', name: 'Telemetry', kind: 'request', timeout: 3, bw: 0.03, deps: [], clientDeps: [], cpu: 0, mem: 0, mechanic: 'monitoring', color: '#9fb3c8' }),
];

export const BUILTIN_MECHANICS: MechanicDef[] = [
  { id: 'basics', name: 'Lines and exchanges', domain: 'telecom', summary: 'Districts reach the phone exchange over copper lines. Broken lines need a crew.' },
  { id: 'trunks', name: 'Trunk calls', domain: 'telecom', summary: 'Calls between areas cross the toll switch. Without it, only local calls connect.', after: ['basics'] },
  { id: 'cells', name: 'Cell coverage', domain: 'telecom', summary: 'Towers cover districts in range; overlapping coverage gives handover redundancy.', after: ['basics'] },
  { id: 'routing', name: 'Packet routing', domain: 'network', summary: 'Traffic takes the cheapest live path. Links have capacity; past it, packets drop and retransmit.', after: ['basics'] },
  { id: 'web', name: 'Web service', domain: 'compute', summary: 'Requests queue at servers. Slow responses time out and users retry.', after: ['routing'] },
  { id: 'dns', name: 'DNS and caching', domain: 'network', summary: 'Resolvers cache root answers. Root outages appear only after the cache expires.', after: ['web'] },
  { id: 'power', name: 'Power grid', domain: 'power', summary: 'Everything physical needs power. Generation must match demand.', after: ['routing'] },
  { id: 'storage', name: 'Grid batteries', domain: 'power', summary: 'Batteries cover short deficits and slow generator ramps.', after: ['power'] },
  { id: 'shedding', name: 'Load shedding', domain: 'power', summary: 'When supply falls short, low-priority loads are dropped first to save the rest.', after: ['power'] },
  { id: 'backup', name: 'Backup power', domain: 'power', summary: 'UPS batteries bridge the seconds until diesel generators start.', after: ['power'] },
  { id: 'flow', name: 'Line limits', domain: 'power', summary: 'Power spreads across parallel lines. When one trips, the others carry more, and may trip too.', after: ['shedding'] },
  { id: 'blackstart', name: 'Black start', domain: 'power', summary: 'Big plants need power to start. A dead grid restarts from black-start units, a load at a time.', after: ['flow'] },
  { id: 'cooling', name: 'Cooling', domain: 'compute', summary: 'Servers turn load into heat. Hot servers throttle, then shut down.', after: ['power', 'web'] },
  { id: 'compute', name: 'Hosts and instances', domain: 'compute', summary: 'Software instances share a host\'s CPU. Hosts need power, cooling and network.', after: ['web'] },
  { id: 'queues', name: 'Queues and retries', domain: 'compute', summary: 'Overloaded FIFO queues serve only stale requests. LIFO and throttling keep fresh work flowing.', after: ['compute'] },
  { id: 'memory', name: 'Memory and GC', domain: 'compute', summary: 'Queues use memory. Near the limit, garbage collection stalls the host; past it, processes crash.', after: ['queues'] },
  { id: 'virtualization', name: 'Migration', domain: 'compute', summary: 'Instances can be moved between hosts or started in free slots.', after: ['compute'] },
  { id: 'cache', name: 'Caching', domain: 'compute', summary: 'A warm cache absorbs most reads. A cold one sends everything to the database.', after: ['virtualization'] },
  { id: 'lb', name: 'Load balancing', domain: 'network', summary: 'Load balancers spread traffic by health check. Dead backends get skipped; slow ones do not.', after: ['cache'] },
  { id: 'certs', name: 'Certificates', domain: 'trust', summary: 'Secure services present certificates that expire. Renew them through the issuing CA.', after: ['compute'] },
  { id: 'auth', name: 'Authentication', domain: 'trust', summary: 'Apps check users against the auth service. Auth caches tokens for a short while.', after: ['certs'] },
  { id: 'keys', name: 'Key rotation', domain: 'trust', summary: 'Session keys wear out with traffic. Rotating costs a burst of expensive handshakes.', after: ['auth'] },
  { id: 'chain', name: 'Trust chain', domain: 'trust', summary: 'The issuing CA\'s own certificate comes from an offline root. Renewing it needs a crew on site.', after: ['keys'] },
  { id: 'time', name: 'Clock sync', domain: 'trust', summary: 'Clocks drift without the time server. Skewed clocks fail certificate and replay checks.', after: ['chain'] },
  { id: 'satellite', name: 'Satellite', domain: 'telecom', summary: 'Satellite links reach anywhere, slowly. Ground stations also provide GPS time.', after: ['time'] },
  { id: 'broadcast', name: 'Emergency broadcast', domain: 'telecom', summary: 'During storms, districts need alerts from broadcast towers fed by the operations center.', after: ['cells'] },
  { id: 'priority', name: 'Priority service', domain: 'telecom', summary: 'Hospitals are served first and weigh far more in public trust.', after: ['shedding'] },
  { id: 'consensus', name: 'Consensus', domain: 'distributed', summary: 'Database replicas need a majority to accept writes. A minority partition goes read-only.', after: ['certs'] },
  { id: 'replication', name: 'Replication lag', domain: 'distributed', summary: 'Followers lag behind the leader and serve stale reads when they fall too far behind.', after: ['consensus'] },
  { id: 'deadlock', name: 'Deadlocks', domain: 'distributed', summary: 'Heavy write contention can deadlock a database until a transaction is killed.', after: ['consensus'] },
  { id: 'integrity', name: 'Integrity', domain: 'distributed', summary: 'Storage corrupts silently. A scrub verifies hashes and repairs from replicas.', after: ['replication'] },
  { id: 'monitoring', name: 'Telemetry', domain: 'ops', summary: 'You see equipment through the NOC. Cut it off and you are working from stale data.', after: ['routing'] },
  { id: 'scada', name: 'Grid control', domain: 'power', summary: 'Remote switching needs a powered control center and a data path. Local protection still sheds load during a communications outage.', after: ['blackstart', 'monitoring'] },
  { id: 'international', name: 'International links', domain: 'network', summary: 'Regions meet at exchanges over subsea cables. Cables in one conduit fail together.', after: ['routing'] },
  { id: 'srlg', name: 'Shared risk', domain: 'network', summary: 'Links that share a trench, a tower or a substation fail together, however redundant they look.', after: ['routing'] },
  { id: 'wear', name: 'Wear and tear', domain: 'ops', summary: 'Hot, overloaded equipment wears out and fails more often. Repairs reset the wear.', after: ['power'] },
  { id: 'water', name: 'Water', domain: 'water', summary: 'Pumps pressurise the mains. They need power and SCADA, reservoirs buy time.', after: ['scada'] },
];

export function createRegistry(): Registry {
  const r = new Registry();
  for (const t of BUILTIN_TYPES) r.addType(t);
  for (const k of BUILTIN_LINKS) r.addLink(k);
  for (const s of BUILTIN_SERVICES) r.addService(s);
  for (const m of BUILTIN_MECHANICS) r.addMechanic(m);
  return r;
}

let defaultRegistry: Registry | null = null;
export function registry(): Registry {
  if (!defaultRegistry) defaultRegistry = createRegistry();
  return defaultRegistry;
}
