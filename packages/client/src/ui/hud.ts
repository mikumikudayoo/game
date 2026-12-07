/**
 * Heads-up display: top bar (level, clock, speed, trust, budget, crews),
 * incident feed, objectives, toasts and the tutorial coach.
 */
import { CrewMode, type Incident, LINK_BASE, NONE, type ObjectiveDef, type ObjectiveState, REASON_LABEL, type Ref, type Sim, fmtT } from '@entropy/engine';
import { glossaryTerm, objectiveHelp } from '@entropy/content';
import { h, clear, icon } from './dom.ts';
import { helpMark, rebindPopover, termText } from './help.ts';

/** Use the measured uptime and the protection clock in the same units as their goals. */
export function goalReading(o: ObjectiveState): string {
  if (o.def.kind === 'uptime') return o.n > 0 ? `${Math.round(o.acc / o.n * 100)}% served` : '—';
  if (o.failed) return 'failed';
  if (o.done) return 'done';
  if (o.def.kind === 'protect') return `${Math.ceil(Math.max(0, o.def.grace - o.breach))}s grace`;
  return '';
}

/** Locations explicitly named in the goal, independent of any diagnosis hints. */
export function objectiveRefs(sim: Sim, goal: ObjectiveDef): Ref[] {
  if (goal.kind === 'renew' || goal.kind === 'protect') {
    return goal.nodes.flatMap(id => sim.nodeIndex.get(id) ?? []);
  }
  if (goal.kind === 'quorum' || (goal.kind === 'recover' && goal.condition === 'majority')) {
    const cluster = goal.kind === 'quorum' ? goal.cluster : goal.target;
    return [...new Set((sim.clusters.get(cluster) ?? []).map(id => sim.units[id]!.node))];
  }
  if (goal.kind !== 'recover') return [];
  if (goal.condition === 'line') {
    const index = sim.linkIndex.get(goal.target);
    return index === undefined ? [] : [LINK_BASE + index];
  }
  const node = sim.nodeIndex.get(goal.target);
  return node === undefined ? [] : [node];
}

export interface HudCallbacks {
  menu(): void;
  speed(s: number): void;
  focus(r: Ref): void;
  skipTutorial(): void;
}

export class Hud {
  readonly el: HTMLElement;
  private title = h('div', { class: 'name' });
  private clock = h('div', { class: 'clock' });
  private speedBtns: HTMLButtonElement[] = [];
  private trustBox = h('div', { class: 'trust panel' });
  private trustMeter = h('div', { class: 'trust-meter', role: 'meter', 'aria-label': 'Public trust', 'aria-valuemin': '0', 'aria-valuemax': '100' });
  private trustVal = h('b');
  private trustBar = h('i');
  private svcVal = h('b');
  private budget = h('span');
  private crews = h('span', { class: 'crew-pips' });
  private feed = h('section', { class: 'feed panel', 'aria-label': 'Incidents' });
  private feedList = h('ul');
  private feedCount = h('span', { class: 'count' });
  private feedSig: string | null = null;
  private feedToggle = h('button', { class: 'feed-toggle', 'aria-expanded': 'true' });
  private lastGoalRef = NONE;
  private goalList = h('div', { class: 'goal-list' });
  private objectives = h('section', { class: 'objectives panel', 'aria-label': 'Objectives' });
  private objSig: string | null = null;
  private toasts = h('div', { class: 'toasts', 'aria-live': 'polite' });
  private coach = h('div', { class: 'coach panel', hidden: true, role: 'status' });
  private coachText = h('p');
  private coachStep = h('span', { class: 'step' });
  private lastToast = new Map<string, number>();

  constructor(private sim: Sim, private cb: HudCallbacks, private opts: { canPause: boolean; canSpeed: boolean; hintsHidden(): boolean; badge: string }) {
    const speeds: [number, 'pause' | 'play' | 'fast', string][] = [[0, 'pause', 'Pause'], [1, 'play', 'Normal speed'], [2, 'fast', 'Double speed']];
    const speedBox = h('div', { class: 'speed hud-block', role: 'group', 'aria-label': 'Game speed' });
    for (const [v, ic, label] of speeds) {
      if (v === 0 && !opts.canPause) continue;
      if (v === 2 && !opts.canSpeed) continue;
      const b = h('button', { 'aria-label': label, title: label, 'aria-pressed': v === 1 ? 'true' : 'false', onclick: () => this.cb.speed(v) }, icon(ic));
      b.dataset.v = String(v);
      this.speedBtns.push(b);
      speedBox.append(b);
    }
    const left = h('div', { class: 'panel hud-block' },
      h('button', { class: 'btn ghost icon-btn', 'aria-label': 'Menu', onclick: () => this.cb.menu() }, icon('menu')),
      h('div', { class: 'hud-title' }, this.title, h('div', { class: 'clock-row' }, this.clock, opts.badge ? h('span', { class: 'hud-badge', 'aria-label': `Callsign badge ${opts.badge}` }, opts.badge) : null)),
      speedBox,
    );
    this.trustMeter.append(
      h('div', { class: 'row' }, h('span', null, 'Public trust ', this.trustVal), h('span', null, 'Service ', this.svcVal)),
      h('div', { class: 'bar' }, this.trustBar),
    );
    this.trustBox.append(this.trustMeter, helpMark('trust', 'About public trust', () => {
      const t = glossaryTerm('public trust');
      const text = t?.short ?? 'Public trust drops while districts and key services are down, and rises when they recover. At zero the shift is lost.';
      return h('div', { class: 'hp-body' }, h('p', null, text), t?.more ? h('p', null, t.more) : null);
    }));
    const right = h('div', { class: 'panel res' },
      h('div', { class: 'item', title: 'Budget' }, h('small', null, 'Budget'), this.budget),
      h('div', { class: 'item', title: 'Crews (filled = busy)' }, h('small', null, 'Crews'), this.crews),
    );
    const top = h('div', { class: 'hud-top' }, left, this.trustBox, right);
    this.feedToggle.append('Incidents', this.feedCount);
    this.feedToggle.addEventListener('click', () => this.foldFeed(!this.feed.classList.contains('collapsed')));
    this.feed.append(h('header', null, this.feedToggle), this.feedList);
    const goalToggle = h('button', { class: 'goal-toggle', 'aria-expanded': 'false' }, icon('flag'), 'Goals');
    goalToggle.addEventListener('click', () => {
      const expanded = this.objectives.classList.toggle('expanded');
      goalToggle.setAttribute('aria-expanded', String(expanded));
    });
    this.objectives.append(goalToggle, this.goalList);
    this.coach.append(this.coachText, this.coachStep, h('button', { class: 'btn ghost', onclick: () => this.cb.skipTutorial() }, 'Skip'));
    this.el = h('div', { class: 'passthrough', style: 'position:absolute;inset:0' }, top, this.feed, this.objectives, this.toasts, this.coach);
    this.title.textContent = sim.def.title;
  }

  foldFeed(fold: boolean): void {
    this.feed.classList.toggle('collapsed', fold);
    this.feedToggle.setAttribute('aria-expanded', String(!fold));
  }

  setSim(sim: Sim): void {
    this.sim = sim;
    this.feedSig = null;
    this.objSig = null;
    this.title.textContent = sim.def.title;
  }

  setSpeed(v: number): void {
    for (const b of this.speedBtns) b.setAttribute('aria-pressed', b.dataset.v === String(v) ? 'true' : 'false');
  }

  update(extraClock?: string): void {
    const sim = this.sim;
    const dur = sim.def.duration;
    this.clock.textContent = extraClock ?? (dur > 0 ? `${fmtT(Math.max(0, dur - sim.time))} left` : sim.params.sandbox ? `Sandbox · ${fmtT(sim.time)}` : `${fmtT(sim.time)} survived`);
    const tr = Math.round(sim.trust);
    this.trustVal.textContent = String(tr);
    this.trustBar.style.width = `${Math.max(0, Math.min(100, sim.trust))}%`;
    this.trustBox.classList.toggle('low', sim.trust < 50 && sim.trust >= 25);
    this.trustBox.classList.toggle('critical', sim.trust < 25);
    this.trustMeter.setAttribute('aria-valuenow', String(tr));
    this.svcVal.textContent = `${Math.round(sim.avgHappy * 100)}%`;
    this.budget.textContent = `◇ ${Math.round(sim.budget)}`;
    // crews
    const busy = sim.crews.map((c) => c.mode !== CrewMode.Idle);
    const sig = busy.map((b) => (b ? 1 : 0)).join('');
    if (this.crews.dataset.sig !== sig) {
      this.crews.dataset.sig = sig;
      clear(this.crews);
      for (const b of busy) this.crews.append(h('i', { class: b ? 'busy' : '' }));
    }
    this.updateFeed();
    this.updateObjectives();
  }

  private updateFeed(): void {
    const sim = this.sim;
    const list = [...sim.incidents.values()].sort((a, b) => b.sev - a.sev || a.start - b.start);
    // group symptoms under shared roots: show roots first, then the rest
    const blind = this.opts.hintsHidden();
    const sig = String(blind) + list.map((i) => `${i.id}:${i.sev}:${i.root}:${Math.floor((sim.time - i.start) / 5)}`).join(',');
    this.feedCount.textContent = String(list.length);
    if (sig === this.feedSig) return;
    this.feedSig = sig;
    clear(this.feedList);
    if (!list.length) {
      this.feedList.append(h('li', { class: 'empty' }, 'All systems nominal'));
      return;
    }
    const roots = new Map<Ref, Incident[]>();
    for (const inc of list) {
      const groupKey = blind ? inc.target : inc.root;
      const arr = roots.get(groupKey) ?? [];
      arr.push(inc);
      roots.set(groupKey, arr);
    }
    let shown = 0;
    for (const inc of list) {
      if (shown >= 12) break;
      const isRoot = !blind && inc.root === inc.target;
      const group = roots.get(blind ? inc.target : inc.root)!;
      // collapse symptoms that share a root into one line under it
      if (!blind && !isRoot && group.some((g) => g.target === inc.root)) continue;
      if (!isRoot && group[0] !== inc) continue;
      shown++;
      const extra = group.length > 1 ? ` · ${group.length} affected` : '';
      const reason = REASON_LABEL[inc.kind] ?? 'fault';
      const glyph = isRoot ? '◆' : inc.sev >= 2 ? '✕' : '▲';
      const target = blind || inc.root === NONE ? inc.target : inc.root;
      const label = sim.refName(inc.target);
      this.feedList.append(
        h('li', { class: `sev${inc.sev}${isRoot ? ' root' : ''}` },
          h('button', { onclick: () => this.cb.focus(target), 'aria-label': `${label}: ${reason}` },
            h('span', { class: 'glyph' }, glyph),
            h('span', { class: 'what' }, h('b', null, label), h('span', null, `${reason}${extra}`)),
            h('span', { class: 'age' }, `${Math.floor(sim.time - inc.start)}s`),
          ),
        ),
      );
    }
  }

  private updateObjectives(): void {
    const sim = this.sim;
    const sig = sim.objectives.map((o) => `${o.done}${o.failed}${goalReading(o)}`).join('|');
    if (sig === this.objSig) return;
    this.objSig = sig;
    this.objectives.hidden = !sim.objectives.length;
    clear(this.goalList);
    for (const o of sim.objectives) {
      const refs = objectiveRefs(sim, o.def);
      const locate = refs.length ? h('button', {
        class: 'goal-locate',
        'aria-label': refs.length === 1 ? `Locate ${sim.refName(refs[0]!)}` : `Locate next site for ${o.label}`,
        title: refs.length === 1 ? 'Show on map' : 'Show next site',
        onclick: () => {
          this.lastGoalRef = refs[(refs.indexOf(this.lastGoalRef) + 1) % refs.length]!;
          this.cb.focus(this.lastGoalRef);
        },
      }, icon('target')) : null;
      this.goalList.append(
        h('div', { class: o.done ? 'done' : o.failed ? 'failed' : '' },
          h('span', { class: 'mark' }, o.done ? '✓' : o.failed ? '✕' : '◇'),
          h('span', null, o.primary ? null : 'Optional · ', ...termText(o.label, sim.def.mechanics)),
          objectiveHelp(o.def.kind) ? helpMark(`obj:${o.def.kind}`, `About objective: ${o.label}`, objectiveHelp(o.def.kind)!) : null,
          locate,
          h('span', { class: 'prog' }, goalReading(o)),
        ),
      );
    }
    rebindPopover(this.objectives);
  }

  toast(text: string, kind: '' | 'warn' | 'fail' | 'ok' | 'combo' = '', ms = 3200): void {
    const now = performance.now();
    if ((this.lastToast.get(text) ?? 0) + 1500 > now) return;
    this.lastToast.set(text, now);
    const t = h('div', { class: `toast ${kind}` }, text.charAt(0).toUpperCase() + text.slice(1));
    this.toasts.append(t);
    while (this.toasts.children.length > 4) this.toasts.firstChild?.remove();
    setTimeout(() => t.classList.add('out'), ms);
    setTimeout(() => t.remove(), ms + 350);
  }

  setCoach(text: string | null, step = 0, total = 0): void {
    if (!text) {
      this.coach.hidden = true;
      return;
    }
    this.coach.hidden = false;
    if (this.coachText.textContent !== text) this.coachText.textContent = text;
    this.coachStep.textContent = total > 1 ? `${step + 1}/${total}` : '';
  }
}
