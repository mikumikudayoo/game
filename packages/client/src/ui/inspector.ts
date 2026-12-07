/**
 * The inspector explains one selected thing: what it is, what is wrong, what
 * caused it, and the numbers behind it. Actions live in the radial menu and
 * are repeated here as a keyboard-friendly list.
 */
import {
  clusterStatus, GEN_ON, GEN_STARTING, LINK_BASE, NF, NONE, REASON_LABEL, type Ref, type Sim,
  linkStatus, nodeStatus, traceChain, UnitRun, fmtT,
} from '@entropy/engine';
import type { Ping } from '@entropy/render';
import { helpFor } from '@entropy/content';
import { h, clear, icon } from './dom.ts';
import {
  closePopover, helpPanelBody, isHelpSeen, markHelpSeen, noteSelected, reasonButton, reasonMark, termText,
} from './help.ts';
import { actionsFor, signature, type UiAction } from './actions.ts';

const DOMAIN_COLOR: Record<string, string> = {
  telecom: '#3cffa0', network: '#2de2e6', power: '#ffb000', compute: '#ff4fd8', trust: '#b388ff',
  distributed: '#ff7aa8', water: '#4da3ff', ops: '#9fb3c8',
};

type Metric = [string, string, '' | 'meh' | 'bad'];

const pct = (v: number) => `${Math.round(v * 100)}%`;

function nodeMetrics(sim: Sim, i: number): Metric[] {
  const n = sim.nodes[i]!;
  const t = sim.types[i]!;
  const m: Metric[] = [];
  if (t.consumes) {
    m.push(['Served', pct(n.happy), n.happy < 0.5 ? 'bad' : n.happy < 0.8 ? 'meh' : '']);
    for (let k = 0; k < t.consumes.length; k++) {
      const c = t.consumes[k]!;
      if (!sim.has(sim.reg.service(c.svc).mechanic) && c.svc !== 'voice') continue;
      const q = n.sat[k] ?? 1;
      m.push([sim.reg.service(c.svc).name, pct(q), q < 0.5 ? 'bad' : q < 0.8 ? 'meh' : '']);
    }
    if (sim.has('shedding')) m.push(['Shedding priority', n.prio === 0 ? 'low' : n.prio === 2 ? 'critical' : 'normal', '']);
  }
  if (t.power && sim.has('power')) {
    m.push(['Power', pct(n.pwr), n.pwr < 0.5 ? 'bad' : n.pwr < 0.9 ? 'meh' : '']);
    if (t.power.ups && sim.has('backup')) m.push(['UPS', `${Math.max(0, Math.round(n.ups))}s`, n.ups < 10 && n.pwr < 0.9 ? 'bad' : '']);
  }
  if (t.gen) {
    const state = n.faults & NF.TRIPPED ? 'tripped' : n.gState === GEN_ON ? 'running' : n.gState === GEN_STARTING ? 'starting' : 'off';
    m.push(['State', state, state === 'tripped' ? 'bad' : state === 'off' ? 'meh' : '']);
    m.push(['Output', `${n.gOut.toFixed(1)} / ${(t.gen.cap * n.scale).toFixed(0)} MW`, '']);
    if (t.gen.kind === 'battery') m.push(['Charge', pct(n.soc / Math.max(0.001, (t.gen.storage ?? 1) * n.scale)), n.soc < (t.gen.storage ?? 1) * n.scale * 0.2 ? 'bad' : '']);
    if (t.gen.fuel) m.push(['Fuel', `${Math.round(n.fuel)}s`, n.fuel < t.gen.fuel * 0.25 ? 'bad' : '']);
    if (sim.has('power')) m.push(['Frequency', `${(n.freq * 50).toFixed(2)} Hz`, n.freq < 0.97 ? 'bad' : n.freq < 0.99 ? 'meh' : '']);
  }
  if (t.hub) m.push(['Load', pct(n.load), n.load > 1 ? 'bad' : n.load > 0.85 ? 'meh' : '']);
  if (t.router) m.push(['Traffic', pct(n.xload), n.xload > 1 ? 'bad' : n.xload > 0.85 ? 'meh' : '']);
  if (t.heat && sim.has('cooling')) m.push(['Temperature', pct(n.temp), n.temp > 0.85 ? 'bad' : n.temp > 0.7 ? 'meh' : '']);
  if (t.cooling && sim.has('cooling')) m.push(['Cooling', `${n.on && n.alive ? 'on' : 'off'}`, n.alive ? '' : 'bad']);
  if (t.compute && sim.has('compute')) m.push(['CPU', pct(n.cpuUse), n.cpuUse > 0.95 ? 'bad' : n.cpuUse > 0.8 ? 'meh' : '']);
  if (t.compute && sim.has('memory')) m.push(['Memory', pct(n.mem), n.mem > 0.86 ? 'bad' : n.mem > 0.7 ? 'meh' : '']);
  if (sim.has('certs') && (t.cert || t.issuer || n.units.some((u) => sim.reg.service(sim.units[u]!.svc).secure))) {
    const left = n.certExp - sim.time;
    m.push(['Certificate', n.revoked ? 'revoked' : left <= 0 ? 'expired' : left > 900 ? 'valid' : `expires in ${fmtT(left)}`, n.revoked || left <= 0 ? 'bad' : left < 30 ? 'meh' : '']);
  }
  if (sim.has('time') && t.clock) m.push(['Clock offset', `${n.skew >= 0 ? '+' : ''}${n.skew.toFixed(2)}s`, Math.abs(n.skew) > sim.params.replayWindow ? 'bad' : Math.abs(n.skew) > sim.params.replayWindow * 0.6 ? 'meh' : '']);
  if (sim.has('integrity') && t.builtin?.some((b) => b.svc === 'storage')) m.push(['Journal used', pct(n.journalFill), n.journalFill >= 1 ? 'bad' : n.journalFill >= 0.85 ? 'meh' : '']);
  if (sim.has('scada') && t.scada) m.push(['Grid control', n.scadaQ < 0.5 ? 'crew only' : 'remote', n.scadaQ < 0.5 ? 'meh' : '']);
  if (n.cold > 0) m.push(['Restart demand', `+${pct(0.9 * sim.params.cascadeMult * n.cold / 8)}`, 'meh']);
  if (sim.has('integrity') && n.corrupt > 0.01) m.push(['Corruption', pct(n.corrupt), n.corrupt > 0.3 ? 'bad' : n.corrupt > 0.2 ? 'meh' : '']);
  if (sim.has('monitoring') && t.physical && !t.noc && (sim.routing.nominal.get('mon')?.[i] ?? -1) >= 0) m.push(['Telemetry', n.telem > 2 ? `stale ${Math.round(n.telem)}s` : 'live', n.telem > 2 ? 'meh' : '']);
  if (t.physical) m.push(['Condition', pct(n.hp), n.hp < 0.5 ? 'bad' : n.hp < 0.9 ? 'meh' : '']);
  if (sim.has('wear') && t.physical) m.push(['Wear', pct(n.wear), n.wear > 0.8 ? 'bad' : n.wear > 0.6 ? 'meh' : '']);
  return m;
}

function linkMetrics(sim: Sim, j: number): Metric[] {
  const l = sim.links[j]!;
  const k = sim.kinds[j]!;
  const m: Metric[] = [];
  m.push(['Status', l.closed ? (l.alive ? 'in service' : 'down') : 'open', l.alive && l.closed ? '' : 'bad']);
  m.push(['Utilisation', pct(l.util), l.util > 1 ? 'bad' : l.util > 0.85 ? 'meh' : '']);
  m.push(['Capacity', `${Math.round(l.cap)}`, '']);
  if (k.medium === 'data') m.push(['Latency', `${Math.round(l.lat * 1000)} ms`, '']);
  if (k.medium === 'data' && l.loss > 0.001) m.push(['Loss', pct(l.loss), l.loss > 0.05 ? 'bad' : 'meh']);
  if (k.medium === 'power' && sim.has('flow')) m.push(['Line heat', pct(l.heat), l.heat > 0.6 ? 'bad' : l.heat > 0.3 ? 'meh' : '']);
  if (k.physical) m.push(['Condition', pct(l.hp), l.hp < 0.5 ? 'bad' : l.hp < 0.9 ? 'meh' : '']);
  if (l.srlg) m.push(['Shared route', l.srlg, '']);
  return m;
}

export class Inspector {
  readonly el: HTMLElement;
  private ref: Ref = NONE;
  private head = h('div', { class: 'head' });
  private status = h('div', { class: 'status' });
  private parallel = h('button', { type: 'button', class: 'btn parallel-link', 'aria-keyshortcuts': ']', title: 'Inspect the next parallel connection (])', hidden: true });
  private statusReason = reasonButton();
  private causeMark = reasonMark();
  private helpBox = h('div', { class: 'help-panel', id: 'insp-help', hidden: true });
  private helpBtn: HTMLButtonElement | null = null;
  /** open state of the help panel, kept per kind of panel (node or link) while selecting other things */
  private helpOpen = { node: false, link: false };
  private shownKey = '';
  private cause = h('div', { class: 'cause' });
  private metrics = h('dl', { class: 'metrics' });
  private units = h('div', { class: 'units' });
  private desc = h('div', { class: 'desc' });
  private acts = h('div', { class: 'actions-list', role: 'group', 'aria-label': 'Actions' });
  private actSig = '';
  private causeRef: Ref = NONE;
  private readings = new Map<Ref, Metric[]>();
  private causeLabel = h('div', { class: 'label' });
  private causeText = h('span');
  private causeBtn = h('button', { onclick: () => this.cb.goto(this.causeRef) }, h('span', { class: 'r' }, '◆'), this.causeText, icon('target'));
  private causeNote = h('div', { class: 'hidden-note' });

  constructor(private sim: Sim, private cb: { close(): void; goto(r: Ref): void; browseParallel: boolean; act(a: UiAction): void; hintsHidden(): boolean; ping?(ref: Ref, kind: Ping['kind']): void }) {
    this.cause.append(this.causeLabel, h('div', { class: 'cause-row' }, this.causeBtn, this.causeMark.el), this.causeNote);
    this.status.append(this.statusReason.el);
    const signals = [
      ['look', 'Look here'], ['help', 'Need help'], ['mine', 'On it'], ['danger', 'Danger'],
    ] as const;
    const team = cb.ping ? h('details', null, h('summary', { class: 'btn small' }, 'Team ping'),
      h('div', { class: 'row-buttons' }, ...signals.map(([kind, label]) =>
        h('button', { class: 'btn small', onclick: () => cb.ping!(this.ref, kind) }, label)))) : null;
    this.el = h('aside', { class: 'inspector panel', hidden: true, 'aria-label': 'Inspector' }, this.head, this.parallel, this.helpBox, this.status, this.cause, this.metrics, this.units, this.acts, team, this.desc);
  }

  setSim(sim: Sim): void {
    this.readings.clear();
    this.sim = sim;
  }

  show(ref: Ref): void {
    const changed = ref !== this.ref;
    this.ref = ref;
    this.actSig = '';
    this.el.hidden = ref === NONE;
    if (ref === NONE) {
      closePopover(false);
      return;
    }
    const sim = this.sim;
    clear(this.head);
    if (changed) closePopover(false);
    const isLinkRef = ref >= LINK_BASE;
    const typeId = isLinkRef ? sim.kinds[ref - LINK_BASE]!.id : sim.types[ref]!.id;
    if (changed) noteSelected(typeId);
    let name: string;
    let sub: string;
    let color: string;
    let d = '';
    let showParallel = false;
    if (ref >= LINK_BASE) {
      const k = sim.kinds[ref - LINK_BASE]!;
      const l = sim.links[ref - LINK_BASE]!;
      name = k.name;
      sub = `${sim.nodes[l.a]!.name} ↔ ${sim.nodes[l.b]!.name}`;
      if (this.cb.browseParallel) {
        const group = sim.links.filter(sibling =>
          (sibling.a === l.a && sibling.b === l.b) || (sibling.a === l.b && sibling.b === l.a));
        if (group.length > 1) {
          const position = group.indexOf(l);
          const next = (position + 1) % group.length;
          const sibling = group[next]!;
          showParallel = true;
          this.parallel.textContent = `Connection ${position + 1} of ${group.length} · Next ›`;
          this.parallel.setAttribute('aria-label', `Connection ${position + 1} of ${group.length}. Inspect connection ${next + 1}, ${sim.kinds[sibling.i]!.name}`);
          this.parallel.onclick = () => this.cb.goto(LINK_BASE + sibling.i);
        }
      }
      color = k.medium === 'power' ? '#ffb000' : k.medium === 'data' ? '#2de2e6' : '#7fe7ff';
    } else {
      const n = sim.nodes[ref]!;
      const t = sim.types[ref]!;
      name = n.name;
      sub = t.name;
      color = DOMAIN_COLOR[t.domain] ?? '#fff';
      d = t.desc;
    }
    this.parallel.hidden = !showParallel;
    const close = h('button', { class: 'btn ghost icon-btn close', 'aria-label': 'Close inspector', onclick: () => this.cb.close() }, icon('close'));
    const helpBtn = h('button', {
      type: 'button', class: `hbtn qbtn help-toggle${isHelpSeen(typeId) ? '' : ' pulse'}`, 'aria-label': `About ${name}`,
      'aria-expanded': String(this.helpOn()), 'aria-controls': 'insp-help', title: 'About this',
      onclick: () => this.toggleHelp(),
    }, h('span', { 'aria-hidden': 'true' }, '?'));
    this.helpBtn = helpBtn;
    this.head.append(h('span', { class: 'swatch', style: `background:${color}` }), h('div', null, h('h2', null, name), h('p', null, sub)), helpBtn, close);
    const mech = sim.def.mechanics;
    clear(this.desc);
    if (d) this.desc.append(...termText(d, mech));
    // help panel: built once per selection, never by the 8 Hz update
    const help = helpFor(isLinkRef ? 'link' : 'node', typeId, mech);
    this.shownKey = `${isLinkRef ? 'l' : 'n'}:${typeId}`;
    clear(this.helpBox);
    this.helpBox.append(helpPanelBody(help, d || name, mech));
    if (!this.parallel.hidden) {
      this.helpBox.append(h('p', null, 'Several connections join these endpoints. Choose Next or press ] to inspect the next connection. Each has its own capacity, condition and actions.'));
    }
    this.helpBox.hidden = !this.helpOn();
    this.update();
  }

  nextParallel(): void {
    if (!this.el.hidden && !this.parallel.hidden) this.parallel.click();
  }

  private helpOn(): boolean {
    return this.ref >= LINK_BASE ? this.helpOpen.link : this.helpOpen.node;
  }

  /** Expand or collapse the help panel for the current selection. Returns false when nothing is selected. */
  toggleHelp(): boolean {
    if (this.ref === NONE) return false;
    const link = this.ref >= LINK_BASE;
    const on = !this.helpOn();
    this.helpOpen[link ? 'link' : 'node'] = on;
    this.helpBox.hidden = !on;
    this.helpBtn?.setAttribute('aria-expanded', String(on));
    if (on) {
      const id = this.shownKey.slice(2);
      markHelpSeen(id);
      this.helpBtn?.classList.remove('pulse');
    }
    return true;
  }

  update(): void {
    const ref = this.ref;
    if (ref === NONE) return;
    const sim = this.sim;
    const isLink = ref >= LINK_BASE;
    const st = isLink ? linkStatus(sim, ref - LINK_BASE) : nodeStatus(sim, ref);
    const off = !isLink && !sim.nodes[ref]!.on;
    this.status.className = `status ${off ? 'off' : st.sev ? `s${st.sev}` : ''}`;
    const statusLabel = off ? '○ Switched off' : st.sev >= 2 ? `✕ ${cap(REASON_LABEL[st.kind] ?? 'failed')}` : st.sev === 1 ? `▲ ${cap(REASON_LABEL[st.kind] ?? 'degraded')}` : '● Nominal';
    this.statusReason.set(statusLabel, !off && st.sev ? st.kind : null);
    // cause chain: stable elements, only text changes (a rebuilt button can swallow a tap)
    this.causeRef = NONE;
    let label = '';
    let text = '';
    let note = '';
    let causeReason: number | null = null;
    if (st.sev) {
      const { root, reason } = traceChain(sim, ref);
      if (this.cb.hintsHidden()) note = 'Blind diagnosis: follow the dependencies yourself.';
      else if (root !== ref && root !== NONE) {
        this.causeRef = root;
        label = 'Caused by';
        text = `${sim.refName(root)}: ${REASON_LABEL[reason] ?? 'fault'}`;
        causeReason = reason;
      } else label = 'Root cause is here';
    }
    this.causeLabel.textContent = label;
    this.causeLabel.hidden = !label;
    this.causeText.textContent = text;
    this.causeBtn.hidden = !text;
    this.causeMark.set(causeReason);
    this.causeNote.textContent = note;
    this.causeNote.hidden = !note;
    // metrics
    clear(this.metrics);
    const stale = !isLink && sim.nodes[ref]!.telem > 2 && (sim.routing.nominal.get('mon')?.[ref] ?? -1) >= 0;
    let values: Metric[];
    if (stale) {
      values = [['Telemetry', `last heard ${Math.round(sim.nodes[ref]!.telem)}s ago`, 'meh'],
        ...(this.readings.get(ref) ?? []).filter(([key]) => key !== 'Telemetry')];
    } else {
      values = isLink ? linkMetrics(sim, ref - LINK_BASE) : nodeMetrics(sim, ref);
      if (!isLink && sim.has('monitoring')) this.readings.set(ref, values);
    }
    for (const [k, v, cls] of values) {
      this.metrics.append(h('dt', null, k), h('dd', { class: cls }, v));
    }
    // service instances
    clear(this.units);
    if (!isLink && !stale) {
      for (const u of sim.nodes[ref]!.units) {
        const unit = sim.units[u]!;
        const svc = sim.reg.service(unit.svc);
        const state = unit.state === UnitRun.Running ? '' : unit.state === UnitRun.Crashed ? ' crashed' : unit.state === UnitRun.Starting ? ' starting' : unit.state === UnitRun.Stopped ? ' stopped' : unit.state === UnitRun.Migrating ? ' migrating' : '';
        let extra = '';
        if (unit.cluster && sim.has('consensus')) {
          const cs = clusterStatus(sim, unit.cluster);
          extra = unit.role === 1 ? ' · leader' : cs.electing ? ' · electing' : ' · follower';
          if (sim.has('replication') && unit.lag > 1) extra += ` · ${unit.lag.toFixed(1)}s behind`;
        }
        if (unit.deadlock) extra += ' · deadlocked';
        if (unit.admit < 1) extra += ' · throttled';
        if (unit.policy === 1 && sim.has('queues')) extra += ' · LIFO';
        const q = unit.state === UnitRun.Running ? unit.q : 0;
        this.units.append(
          h('div', { class: 'unit' },
            h('i', { style: `background:${svc.color}` }),
            h('div', null, svc.name, h('small', null, `${state}${extra}`)),
            h('div', { class: 'q', title: `quality ${pct(q)}` }, h('b', { style: `width:${pct(q)};background:${q < 0.4 ? 'var(--fail)' : q < 0.75 ? 'var(--warn)' : 'var(--ok)'}` })),
          ),
        );
      }
    }
    // actions (rebuilt only when they change, so taps are never lost)
    const list = actionsFor(sim, ref);
    const sig = signature(list);
    if (sig !== this.actSig) {
      this.actSig = sig;
      clear(this.acts);
      list.forEach((a, i) => {
        this.acts.append(
          h('button', { class: `btn${a.hot ? ' hot' : ''}`, 'aria-disabled': a.reason ? 'true' : undefined, title: a.reason ?? '', onclick: () => this.cb.act(a) },
            icon(a.icon), a.label, h('span', { class: 'kbd' }, String(i + 1))),
        );
      });
    }
  }

  get selected(): Ref {
    return this.ref;
  }
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
