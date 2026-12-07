/**
 * Optional, contextual help: what a component is for, what it depends on,
 * what its readings mean, how it fails and how to recover it; plus short
 * explanations for terms, status reasons, objectives, mechanics and events.
 *
 * Nothing here is ever shown unasked. The client opens it from a small "?"
 * next to the thing the player is looking at.
 *
 * Every line can carry the mechanic it belongs to. Lines whose mechanic is
 * not active in the current level are left out, so the help never talks
 * about systems the player has not met yet.
 */
import { type EventDef, type InfraType, type LinkKind, type ObjectiveDef, Reason, registry } from '@entropy/engine';
import { COMPONENT_HELP, LINK_HELP } from './help-components.ts';
import { EVENT_HELP, GLOSSARY, MECHANIC_HELP, OBJECTIVE_HELP, REASON_HELP } from './help-terms.ts';

// ------------------------------------------------------------------ schema

/** A titled note, shown only when its mechanic (if any) is active. */
export interface HelpItem {
  title: string;
  text: string;
  mechanic?: string;
}

export interface ComponentHelp {
  /** one sentence: what this is for */
  purpose: string;
  /** the habit of thought this component teaches; one or two sentences */
  thinking?: string;
  /** dependencies worth explaining beyond the ones derived from the registry */
  dependsOn?: HelpItem[];
  /** keyed by the label the inspector shows (e.g. "Served", "Load") */
  readings?: HelpItem[];
  faults: HelpItem[];
  recovery: HelpItem[];
}

export interface ReasonHelp {
  /** what the status means, in plain words */
  meaning: string;
  /** the usual root cause, or "this is the root cause" */
  cause: string;
  /** what usually fixes it */
  fix: string;
  mechanic?: string;
}

export interface MechanicHelp {
  /** the idea behind the system, as a player would explain it to a friend */
  idea: string;
  /** what to look at on the map when it goes wrong */
  lookFor: string;
}

export interface TermHelp {
  id: string;
  term: string;
  /** other spellings that should link to this term */
  aliases?: string[];
  /** one sentence */
  short: string;
  /** optional second layer, shown on request */
  more?: string;
  mechanic?: string;
}

export type ObjectiveKind = ObjectiveDef['kind'];
export type EventKind = EventDef['kind'];

// ------------------------------------------------------------------ resolved views

export interface ResolvedHelp {
  name: string;
  purpose: string;
  thinking?: string;
  dependsOn: HelpItem[];
  readings: HelpItem[];
  faults: HelpItem[];
  recovery: HelpItem[];
}

const active = (mechanics: readonly string[]) => (x: { mechanic?: string }) => !x.mechanic || mechanics.includes(x.mechanic);

/** Dependencies read from the registry, so they cannot drift from the simulation. */
function derivedDeps(t: InfraType, mechanics: readonly string[]): HelpItem[] {
  const reg = registry();
  const out: HelpItem[] = [];
  const add = (item: HelpItem) => {
    if (active(mechanics)(item)) out.push(item);
  };
  if (t.power) add({ title: 'Electricity', text: t.power.ups ? 'Draws grid power. A battery (UPS) carries it for a short time when the grid drops.' : 'Draws grid power. Without it, it stops.', mechanic: 'power' });
  if (t.heat) add({ title: 'Cooling', text: 'Makes heat while working. Without cooling it throttles, then shuts down.', mechanic: 'cooling' });
  for (const c of t.consumes ?? []) {
    const svc = reg.services.get(c.svc);
    if (!svc) continue;
    add({ title: svc.name, text: `Uses ${svc.name.toLowerCase()} from the network.`, mechanic: svc.mechanic === 'basics' ? undefined : svc.mechanic });
  }
  if (t.clock) add({ title: 'Time sync', text: 'Needs an accurate clock; without a time source it drifts.', mechanic: 'time' });
  if (t.cert) add({ title: 'Certificate', text: 'Needs a valid certificate to be trusted by others.', mechanic: 'certs' });
  if (t.scada) add({ title: 'SCADA', text: 'Remote commands travel over the SCADA network; without it, send a crew.', mechanic: 'scada' });
  return out;
}

function typeOrLink(kind: 'node' | 'link', id: string): InfraType | LinkKind | undefined {
  const reg = registry();
  return kind === 'node' ? reg.types.get(id) : reg.links.get(id);
}

/**
 * Help for a node type or link kind, filtered to the mechanics active in the
 * current level. Returns null when nothing has been written for it.
 */
export function helpFor(kind: 'node' | 'link', id: string, mechanics: readonly string[]): ResolvedHelp | null {
  const src = (kind === 'node' ? COMPONENT_HELP : LINK_HELP)[id];
  const def = typeOrLink(kind, id);
  if (!src || !def) return null;
  const keep = active(mechanics);
  const derived = kind === 'node' ? derivedDeps(def as InfraType, mechanics) : [];
  const extra = (src.dependsOn ?? []).filter(keep);
  return {
    name: def.name,
    purpose: src.purpose,
    thinking: src.thinking,
    dependsOn: [...derived, ...extra.filter((e) => !derived.some((d) => d.title === e.title))],
    readings: (src.readings ?? []).filter(keep),
    faults: src.faults.filter(keep),
    recovery: src.recovery.filter(keep),
  };
}

export function reasonHelp(reason: Reason | number): ReasonHelp | null {
  return REASON_HELP[reason] ?? null;
}

export function objectiveHelp(kind: ObjectiveKind): string | null {
  return OBJECTIVE_HELP[kind] ?? null;
}

export function mechanicHelp(id: string): MechanicHelp | null {
  return MECHANIC_HELP[id] ?? null;
}

export function eventHelp(kind: EventKind): string | null {
  return EVENT_HELP[kind] ?? null;
}

const TERM_INDEX = new Map<string, TermHelp>();
for (const t of GLOSSARY) {
  TERM_INDEX.set(t.id.toLowerCase(), t);
  TERM_INDEX.set(t.term.toLowerCase(), t);
  for (const a of t.aliases ?? []) TERM_INDEX.set(a.toLowerCase(), t);
}

/** A glossary entry by id, term or alias (case-insensitive). */
export function glossaryTerm(key: string): TermHelp | null {
  return TERM_INDEX.get(key.toLowerCase()) ?? null;
}

export interface TermSpan {
  start: number;
  end: number;
  term: TermHelp;
}

/**
 * Glossary terms that appear in a piece of text, longest match first, each
 * term at most once, whole words only. Terms from inactive mechanics are skipped.
 */
export function findTerms(text: string, mechanics: readonly string[]): TermSpan[] {
  const keys = [...TERM_INDEX.keys()].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const taken: TermSpan[] = [];
  const used = new Set<string>();
  for (const k of keys) {
    const t = TERM_INDEX.get(k)!;
    if (used.has(t.id) || !active(mechanics)(t)) continue;
    let from = 0;
    while (from <= lower.length) {
      const at = lower.indexOf(k, from);
      if (at < 0) break;
      const before = at === 0 ? ' ' : lower[at - 1]!;
      const after = at + k.length >= lower.length ? ' ' : lower[at + k.length]!;
      const word = /[a-z0-9]/;
      const overlaps = taken.some((s) => at < s.end && at + k.length > s.start);
      if (!word.test(before) && !word.test(after) && !overlaps) {
        taken.push({ start: at, end: at + k.length, term: t });
        used.add(t.id);
        break;
      }
      from = at + 1;
    }
  }
  return taken.sort((a, b) => a.start - b.start);
}

export { COMPONENT_HELP, LINK_HELP, EVENT_HELP, GLOSSARY, MECHANIC_HELP, OBJECTIVE_HELP, REASON_HELP };
