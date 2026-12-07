/**
 * Level 1000, "Entropy". The map is generated (four regions, every
 * mechanic, capacity calibrated like any other level) and the shift is
 * scripted by hand in five acts, each leaning on a different domain, with
 * the consequences of earlier acts still in play when the next one lands.
 *
 *   I    Sky: a solar flare and GPS loss. Clocks drift, then auth fails.
 *   II   Sea: a quake severs the subsea cables that share a conduit.
 *   III  Heat: a heatwave on the datacentre region; cooling and power strain.
 *   IV   Trust: the issuing CA is revoked while certificates are lapsing.
 *   V    Dark: the grid trips plant by plant; restart it from black.
 *
 * Every act is survivable alone. The challenge is that acts overlap and
 * the crews spent on one are not available for the next.
 */
import type { EventDef, ObjectiveDef, ScenarioDef } from '@entropy/engine';
import { generateLevel } from './generate.ts';

export const FINALE_LEVEL = 1000;

export function finale(): ScenarioDef {
  const def = generateLevel(FINALE_LEVEL, { title: 'Entropy', seed: 'main:finale:v1' });
  const byType = (t: string) => def.nodes.filter((n) => n.type === t).map((n) => n.id);
  const plants = byType('plant');
  const servers = def.nodes.filter((n) => n.units?.length && n.id.startsWith('srv')).map((n) => n.id);
  const storage = byType('storage');
  const srlg = def.links.find((l) => l.srlg && l.kind === 'subsea')?.srlg ?? def.links.find((l) => l.srlg)?.srlg;
  const subsea = def.links.filter((l) => l.kind === 'subsea').map((l) => l.id!);
  const regions = def.regions.length;
  const dcRegion = 0;
  const far = regions - 1;
  const ev: EventDef[] = [];
  const say = (t: number, text: string) => ev.push({ t, kind: 'message', text, dur: 6 });

  // I. Sky
  say(4, 'Space weather alert. A flare is inbound; satellite timing will degrade.');
  ev.push({ t: 10, kind: 'flare', dur: 45, power: 0.7, warn: 6 });
  ev.push({ t: 18, kind: 'gpsLoss', dur: 90, warn: 4 });
  ev.push({ t: 30, kind: 'surge', region: far, dur: 30, mult: 1.6, svc: 'web' });
  if (servers[0]) ev.push({ t: 38, kind: 'deploy', node: servers[0], svc: 'app' });

  // II. Sea
  say(62, 'Seismic event offshore. Check the international links.');
  ev.push({ t: 66, kind: 'quake', region: far, power: 0.55 });
  if (srlg) ev.push({ t: 67, kind: 'srlgCut', srlg });
  else if (subsea[0]) ev.push({ t: 67, kind: 'cut', link: subsea[0] });
  if (subsea[1]) ev.push({ t: 80, kind: 'cut', link: subsea[subsea.length - 1]! });
  ev.push({ t: 84, kind: 'storm', region: far, dur: 40, power: 0.8, warn: 6 });

  // III. Heat
  say(112, 'Heat advisory for the datacentre region. Cooling will struggle.');
  ev.push({ t: 118, kind: 'heatwave', region: dcRegion, dur: 90, power: 0.85, warn: 8 });
  ev.push({ t: 126, kind: 'surge', region: dcRegion, dur: 40, mult: 1.7, svc: 'web' });
  if (servers[1]) ev.push({ t: 134, kind: 'leak', node: servers[1], rate: 0.01 });
  if (storage[0]) ev.push({ t: 142, kind: 'corrupt', node: storage[0], amount: 0.4 });

  // IV. Trust
  say(168, 'The issuing CA reports a compromised key. Revocation is imminent.');
  if (def.nodes.some((n) => n.id === 'ica')) ev.push({ t: 176, kind: 'revoke', node: 'ica' });
  if (servers[2]) ev.push({ t: 184, kind: 'deploy', node: servers[2], svc: 'app' });
  ev.push({ t: 190, kind: 'storm', region: Math.min(1, far), dur: 35, power: 0.7, warn: 4 });

  // V. Dark
  say(214, 'Grid instability. Plants are dropping offline.');
  plants.forEach((p, k) => ev.push({ t: 220 + k * 7, kind: 'trip', node: p }));
  ev.push({ t: 240, kind: 'quake', region: dcRegion, power: 0.45 });
  say(262, 'Hold on. Dawn shift arrives in under a minute.');

  def.events = ev.sort((a, b) => a.t - b.t);
  def.duration = 300;
  def.pressure = 1.1;
  def.hints = 'none';
  def.title = 'Entropy';
  def.brief = 'The last shift. Every system you have learned, failing in the order it would really fail: sky, sea, heat, trust, then the grid itself.';
  def.tags = ['finale'];
  const obj: ObjectiveDef[] = [
    { kind: 'uptime', target: 0.7, primary: true, label: 'Keep 70% of service up across the shift' },
    { kind: 'restore', what: 'power', after: 242, by: 290, primary: true, label: 'Bring the grid back before dawn' },
  ];
  const hospitals = byType('hospital');
  if (hospitals.length) obj.push({ kind: 'protect', nodes: hospitals, min: 0.6, grace: 20, label: 'Keep hospitals on' });
  def.objectives = obj;
  return def;
}
