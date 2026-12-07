/**
 * Contextual actions for whatever is selected, with icons for the radial menu.
 */
import { type Action, type ChaosEvent, LINK_BASE, type Ref, type Sim, suggestedActions, suggestedLinkActions, validateAction } from '@entropy/engine';
import type { IconName } from './dom.ts';

export interface UiAction {
  id: string;
  label: string;
  icon: IconName;
  action: Action;
  reason: string | null;
  hot: boolean;
}

function iconFor(id: string, a: Action): IconName {
  if (id === 'repair') return 'wrench';
  if (id === 'start') return 'power';
  if (id === 'refuel') return 'fuel';
  if (id === 'reset') return 'reset';
  if (id === 'ceremony') return 'key';
  if (id === 'reboot') return 'reboot';
  if (id === 'renew') return 'cert';
  if (id === 'scrub') return 'scrub';
  if (id === 'priority') return 'prio';
  if (id === 'power') return 'power';
  switch (a.t) {
    case 'kill':
      return 'kill';
    case 'restart':
      return 'reboot';
    case 'rotate':
      return 'key';
    case 'policy':
      return 'swap';
    case 'throttle':
      return 'throttle';
    case 'promote':
      return 'promote';
    case 'migrate':
      return 'migrate';
    case 'breaker':
      return 'breaker';
    default:
      return 'info';
  }
}

export function actionsFor(sim: Sim, ref: Ref): UiAction[] {
  if (ref < 0) return [];
  if (ref >= LINK_BASE) {
    const fix = suggestedLinkActions(sim, ref - LINK_BASE).map((x): UiAction => ({ ...x, icon: x.id === 'repair' ? 'wrench' : 'breaker' }));
    return sim.params.sandbox ? mixSandbox(fix, chaosFor(sim, ref)) : fix;
  }
  const fix = suggestedActions(sim, ref)
    .filter((s) => s.action)
    .map((s): UiAction => ({ id: s.id, label: s.label, icon: iconFor(s.id, s.action!), action: s.action!, reason: s.reason, hot: s.hot }));
  return sim.params.sandbox ? mixSandbox(fix, chaosFor(sim, ref)) : fix;
}

/** The radial shows six: keep room for both fixing and breaking. */
function mixSandbox(fix: UiAction[], chaos: UiAction[]): UiAction[] {
  const f = fix.slice(0, Math.max(3, 6 - chaos.length));
  return [...f, ...chaos.slice(0, 6 - f.length), ...fix.slice(f.length), ...chaos.slice(6 - f.length)];
}

/** Sandbox only: ways to break whatever is selected, to see what depends on it. */
export function chaosFor(sim: Sim, ref: Ref): UiAction[] {
  const out: UiAction[] = [];
  const add = (id: string, label: string, icon: IconName, ev: ChaosEvent) => {
    const action: Action = { t: 'chaos', ev };
    out.push({ id: `chaos-${id}`, label, icon, action, reason: validateAction(sim, action), hot: false });
  };
  if (ref >= LINK_BASE) {
    const j = ref - LINK_BASE;
    if (sim.links[j]!.virt === 0) add('cut', 'Cut line', 'danger', { kind: 'cut', link: j });
    return out;
  }
  const t = sim.types[ref]!;
  const n = sim.nodes[ref]!;
  if (t.physical) add('damage', 'Damage', 'danger', { kind: 'damage', node: ref, amount: 0.6 });
  if (t.gen || t.hub) add('trip', 'Trip', 'bolt', { kind: 'trip', node: ref });
  if (t.compute && n.units.length && sim.has('memory')) add('leak', 'Memory leak', 'kill', { kind: 'leak', node: ref, rate: 0.02 });
  if (t.builtin?.some((b) => b.svc === 'storage') && sim.has('integrity')) add('corrupt', 'Corrupt data', 'scrub', { kind: 'corrupt', node: ref, amount: 0.3 });
  if (t.issuer === 'intermediate') add('revoke', 'Revoke', 'cert', { kind: 'revoke', node: ref });
  if (sim.def.regions.some((r) => r.id === n.reg)) {
    add('storm', 'Storm here', 'flag', { kind: 'storm', region: n.reg, dur: 40, power: 0.9 });
    if (sim.has('power') || sim.has('cooling')) add('heat', 'Heatwave here', 'flag', { kind: 'heatwave', region: n.reg, dur: 60, power: 0.8 });
    add('surge', 'Demand surge here', 'flag', { kind: 'surge', region: n.reg, dur: 30, mult: 1.8 });
  }
  return out;
}

/** Default crew task when a crew is dragged onto something. */
export function crewTaskFor(sim: Sim, ref: Ref): string {
  for (const a of actionsFor(sim, ref)) {
    if (a.action.t === 'dispatch' && !a.reason) return a.action.task ?? 'repair';
  }
  return 'repair';
}

export function signature(list: UiAction[]): string {
  return list.map((a) => `${a.id}|${a.label}|${a.reason ?? ''}|${a.hot ? 1 : 0}`).join(';');
}
