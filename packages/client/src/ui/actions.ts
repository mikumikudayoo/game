/**
 * Contextual actions for whatever is selected, with icons for the radial menu.
 */
import { type Action, LINK_BASE, type Ref, type Sim, suggestedActions, suggestedLinkActions } from '@entropy/engine';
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
    return suggestedLinkActions(sim, ref - LINK_BASE).map((x) => ({ ...x, icon: x.id === 'repair' ? 'wrench' : 'breaker' }));
  }
  return suggestedActions(sim, ref)
    .filter((s) => s.action)
    .map((s) => ({ id: s.id, label: s.label, icon: iconFor(s.id, s.action!), action: s.action!, reason: s.reason, hot: s.hot }));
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
