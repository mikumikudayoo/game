/**
 * Shared rendering for optional help: one floating popover (opened only by
 * the player), glossary term buttons, reason and mechanic explanations, the
 * expandable component help panel, and the "seen" bookkeeping used for the
 * gentle first-encounter pulse. Nothing here opens by itself.
 */
import { modifier } from '@entropy/engine';
import { findTerms, glossaryTerm, mechanicHelp, reasonHelp, type ResolvedHelp, type TermHelp } from '@entropy/content';
import { h, icon } from './dom.ts';

const POP_ID = 'help-pop';

interface Open {
  trigger: HTMLElement;
  key: string;
  build: () => Node;
}

let pop: HTMLElement | null = null;
let open: Open | null = null;
let wired = false;

function popEl(): HTMLElement {
  if (!pop) {
    pop = h('div', { id: POP_ID, class: 'help-pop panel', role: 'note', hidden: true });
    document.body.append(pop);
  }
  if (!wired) {
    wired = true;
    document.addEventListener('pointerdown', (e) => {
      if (!open) return;
      const t = e.target as Node | null;
      if (t && (pop?.contains(t) || open.trigger.contains(t))) return;
      closePopover(false);
    }, true);
    window.addEventListener('resize', () => closePopover(false));
  }
  return pop;
}

function place(): void {
  if (!open || !pop) return;
  const r = open.trigger.getBoundingClientRect();
  pop.style.left = '0px';
  pop.style.top = '0px';
  const w = pop.offsetWidth;
  const ph = pop.offsetHeight;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  let left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), Math.max(8, vw - w - 8));
  let top = r.bottom + 6;
  if (top + ph > vh - 8) top = Math.max(8, r.top - ph - 6);
  if (left < 8) left = 8;
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

/** Close the open popover. Returns true when one was open. */
export function closePopover(refocus = true): boolean {
  if (!open) return false;
  const { trigger } = open;
  open = null;
  trigger.setAttribute('aria-expanded', 'false');
  if (pop) pop.hidden = true;
  if (refocus && trigger.isConnected) trigger.focus();
  return true;
}

/** Toggle a popover on a trigger button. `key` identifies it across rebuilds of the trigger. */
export function togglePopover(trigger: HTMLElement, key: string, build: () => Node): void {
  if (open && open.trigger === trigger) {
    closePopover(false);
    return;
  }
  closePopover(false);
  const el = popEl();
  el.replaceChildren(build());
  el.hidden = false;
  open = { trigger, key, build };
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', POP_ID);
  place();
}

/** After a container was rebuilt: follow the open popover to its new trigger, or close it. */
export function rebindPopover(container: Element): void {
  if (!open || open.trigger.isConnected) return;
  const next = [...container.querySelectorAll<HTMLElement>('[data-hkey]')].find((e) => e.dataset.hkey === open!.key);
  if (!next) {
    closePopover(false);
    return;
  }
  open.trigger = next;
  next.setAttribute('aria-expanded', 'true');
  next.setAttribute('aria-controls', POP_ID);
  place();
}

function trigger(cls: string, key: string, label: string, content: (Node | string)[], build: () => Node): HTMLButtonElement {
  const b = h('button', { type: 'button', class: `hbtn ${cls}`, 'aria-label': label || undefined, 'aria-expanded': 'false', 'aria-controls': POP_ID, 'data-hkey': key }, ...content);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    togglePopover(b, key, build);
  });
  return b;
}

// ------------------------------------------------------------------ popover bodies

function termBody(t: TermHelp): Node {
  const wrap = h('div', { class: 'hp-body' }, h('b', { class: 'hp-title' }, t.term), h('p', null, t.short));
  if (t.more) {
    const more = h('p', { class: 'hp-more', hidden: true }, t.more);
    const id = `hp-more-${t.id}`;
    more.id = id;
    const btn = h('button', { type: 'button', class: 'hp-morebtn', 'aria-expanded': 'false', 'aria-controls': id }, 'More');
    btn.addEventListener('click', () => {
      const on = more.hidden;
      more.hidden = !on;
      btn.setAttribute('aria-expanded', String(on));
      btn.textContent = on ? 'Less' : 'More';
      place();
    });
    wrap.append(btn, more);
  }
  return wrap;
}

function reasonBody(reason: number): Node | null {
  const r = reasonHelp(reason);
  if (!r) return null;
  return h('div', { class: 'hp-body' },
    h('p', null, r.meaning),
    h('p', null, h('b', null, 'Usual cause: '), r.cause),
    h('p', null, h('b', null, 'What fixes it: '), r.fix),
  );
}

function mechanicBody(ids: readonly string[]): Node | null {
  const parts: Node[] = [];
  for (const id of ids) {
    const m = mechanicHelp(id);
    if (!m) continue;
    parts.push(h('div', { class: 'hp-mech' }, h('p', null, m.idea), h('p', null, h('b', null, 'Look for: '), m.lookFor)));
  }
  return parts.length ? h('div', { class: 'hp-body' }, ...parts) : null;
}

// ------------------------------------------------------------------ triggers

/** A small "?" button that toggles a popover with a fixed text. */
export function helpMark(key: string, label: string, text: string | (() => Node | null)): HTMLButtonElement {
  return trigger('qbtn', key, label, [h('span', { 'aria-hidden': 'true' }, '?')], () => {
    const body = typeof text === 'string' ? h('div', { class: 'hp-body' }, h('p', null, text)) : text();
    return body ?? h('div', { class: 'hp-body' }, h('p', null, 'No help written for this yet.'));
  });
}

/** A button labelled with a status reason; its popover explains the reason. */
export function reasonButton(): { el: HTMLButtonElement; set(text: string, reason: number | null, cls?: string): void } {
  let reason: number | null = null;
  const el = trigger('reason', 'reason', '', [], () => (reason !== null ? reasonBody(reason) : null) ?? h('div', { class: 'hp-body' }, h('p', null, 'Nothing to explain.')));
  return {
    el,
    set(text, r, cls = '') {
      reason = r;
      if (el.textContent !== text) el.textContent = text;
      el.className = `hbtn reason ${cls}`.trim();
      const has = r !== null && reasonHelp(r) !== null;
      el.disabled = !has;
      el.setAttribute('aria-label', has ? `${text}: what this means` : text);
    },
  };
}

/** A "?" next to a reason label (for places where the label itself is not a button). */
export function reasonMark(): { el: HTMLButtonElement; set(reason: number | null): void } {
  let reason: number | null = null;
  const el = trigger('qbtn', 'reason2', 'What this status means', [h('span', { 'aria-hidden': 'true' }, '?')], () => (reason !== null ? reasonBody(reason) : null) ?? h('div', { class: 'hp-body' }, h('p', null, 'Nothing to explain.')));
  return {
    el,
    set(r) {
      reason = r;
      el.hidden = r === null || reasonHelp(r) === null;
    },
  };
}

/** Explain the rules on touch screens, including modifiers without a prerequisite. */
export function modifierMark(id: string, mechanics: readonly string[] | undefined): HTMLButtonElement {
  const m = modifier(id);
  const relevant = (m.requires ?? []).filter((r) => !mechanics || mechanics.includes(r));
  const unavailable = mechanics && m.requires?.length && relevant.length === 0;
  return helpMark(`mod:${id}`, `About ${m.name}`, () => h('div', { class: 'hp-body' },
    h('b', { class: 'hp-title' }, m.name), h('p', null, m.desc),
    mechanicBody(relevant),
    h('p', null, unavailable ? 'This map has none of the required systems. This modifier earns no score bonus.'
      : m.ranked ? `Score multiplier ×${m.mult}.` : 'Campaign wins with this modifier earn up to one star.'),
    m.incompatible?.length ? h('p', null, `Incompatible with ${m.incompatible.map((other) => modifier(other).name).join(', ')}.`) : null,
  ));
}

/** A button-wrapped term plus text. Text with glossary terms becomes mixed text and term buttons. */
export function termText(text: string, mechanics: readonly string[]): Node[] {
  const spans = findTerms(text, mechanics);
  if (!spans.length) return [document.createTextNode(text)];
  const out: Node[] = [];
  let at = 0;
  for (const s of spans) {
    if (s.start > at) out.push(document.createTextNode(text.slice(at, s.start)));
    const t = s.term;
    out.push(trigger('term', `term:${t.id}`, `${t.term}: explain`, [text.slice(s.start, s.end)], () => termBody(t)));
    at = s.end;
  }
  if (at < text.length) out.push(document.createTextNode(text.slice(at)));
  return out;
}

export function termSpan(text: string, mechanics: readonly string[], cls = ''): HTMLSpanElement {
  return h('span', { class: cls || undefined }, ...termText(text, mechanics));
}

export { glossaryTerm };

// ------------------------------------------------------------------ seen (first encounter cue)

const SEEN_KEY = 'entropy.helpSeen';
let seen: Set<string> | null = null;
const counts = new Map<string, number>();
let rememberInStorage = true;

/** Bot selections in the local developer viewer must not dismiss a player's discovery cues. */
export function useTransientHelp(): void {
  rememberInStorage = false;
  seen = new Set();
  counts.clear();
}

function loadSeen(): Set<string> {
  if (seen) return seen;
  seen = new Set();
  try {
    const raw = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]');
    if (Array.isArray(raw)) for (const x of raw) if (typeof x === 'string') seen.add(x);
  } catch {
    /* bad data: start empty */
  }
  return seen;
}

function saveSeen(): void {
  if (!rememberInStorage) return;
  try {
    localStorage.setItem(SEEN_KEY, JSON.stringify([...loadSeen()]));
  } catch {
    /* storage unavailable */
  }
}

export function isHelpSeen(id: string): boolean {
  return loadSeen().has(id);
}

export function markHelpSeen(id: string): void {
  const s = loadSeen();
  if (s.has(id)) return;
  s.add(id);
  saveSeen();
}

/** Count one selection of a type; after three the pulse stops for good. */
export function noteSelected(id: string): void {
  if (isHelpSeen(id)) return;
  const n = (counts.get(id) ?? 0) + 1;
  counts.set(id, n);
  if (n >= 3) markHelpSeen(id);
}

// ------------------------------------------------------------------ component help panel

/** Open section titles persist while the player selects other things. */
const openSections = new Set<string>();

function itemList(items: { title: string; text: string }[], mechanics: readonly string[]): HTMLElement {
  return h('ul', { class: 'hp-list' }, ...items.map((i) => h('li', null, h('b', null, i.title), ' ', ...termText(i.text, mechanics))));
}

/** Build the expandable panel body: purpose, thinking, then collapsed sections. */
export function helpPanelBody(help: ResolvedHelp | null, fallbackDesc: string, mechanics: readonly string[]): HTMLElement {
  const box = h('div', { class: 'hp-panel', role: 'note' });
  if (!help) {
    box.append(h('p', { class: 'hp-purpose' }, ...termText(fallbackDesc, mechanics)));
    return box;
  }
  box.append(h('p', { class: 'hp-purpose' }, ...termText(help.purpose, mechanics)));
  if (help.thinking) box.append(h('p', { class: 'hp-thinking' }, h('b', null, 'Think about it: '), ...termText(help.thinking, mechanics)));
  const sections: [string, { title: string; text: string }[]][] = [
    ['Depends on', help.dependsOn],
    ['Readings', help.readings],
    ['What goes wrong', help.faults],
    ['How to recover', help.recovery],
  ];
  for (const [title, items] of sections) {
    if (!items.length) continue;
    const d = h('details', { class: 'hp-section' }, h('summary', null, title), itemList(items, mechanics));
    d.open = openSections.has(title);
    d.addEventListener('toggle', () => {
      if (d.open) openSections.add(title);
      else openSections.delete(title);
    });
    box.append(d);
  }
  return box;
}

export { icon };
