/**
 * Canvas 2D renderer. Reads simulation state; never mutates it.
 *
 * Draw order: background and regions, weather, links and flow, blame-chain
 * overlay, nodes, crews, effects, labels, off-screen alarms, pings and cursors.
 * Glow uses cached radial sprites with additive blending instead of
 * shadowBlur, which is slow on mobile GPUs.
 */
import {
  CrewMode, GEN_ON, GEN_STARTING, LINK_BASE, NONE, REASON_LABEL, type Ref, type Shape, type Sim, type Status,
  linkStatus, nodeStatus, traceChain, UnitRun,
} from '@entropy/engine';
import { Camera } from './camera.ts';
import { NEON, COLORBLIND, GLYPH, type Palette, rgba, mix } from './palette.ts';
import { outline, details } from './shapes.ts';
import { Fx } from './fx.ts';

export interface Ping {
  x: number;
  y: number;
  kind: 'look' | 'help' | 'mine' | 'danger';
  /** Elapsed wall-clock seconds since the signal was sent. */
  age: number;
  color: string;
  label?: string;
}

export interface Cursor {
  x: number;
  y: number;
  color: string;
  name: string;
}

export interface ViewState {
  selected: Ref;
  hover: Ref;
  /** entities to highlight as a dependency trace (hold gesture) */
  trace: Ref[] | null;
  pings: Ping[];
  cursors: Cursor[];
  ghost: { ax: number; ay: number; bx: number; by: number; ok: boolean } | null;
  /** crew being dragged for a swipe dispatch */
  drag: { crew: number; x: number; y: number; target: Ref } | null;
  hints: 'full' | 'partial' | 'none';
  reducedMotion: boolean;
  colorblind: boolean;
  /** 0..1, Information Decay modifier: status of unmonitored nodes is hidden */
  staleHidden: boolean;
  /** label scale for accessibility */
  textScale: number;
  /** a tutorial focus target to spotlight */
  spotlight: Ref;
  /** delayed status source (Information Decay); null reads live state */
  status: { node(i: number): Status; link(j: number): Status } | null;
  /** hide off-screen incident arrows (Tunnel Vision) */
  noEdgeMarkers: boolean;
  /** cosmetic choices: never used for anything that carries meaning */
  look: Look;
  /**
   * Wordless hint (client nudge.ts): a light running along `chain` from the
   * symptom to the root cause, or a ring closing on the last entry. `age` is
   * seconds since the current cycle began.
   */
  nudge: { kind: 'trace' | 'tap'; chain: Ref[]; age: number } | null;
  /** node types and link kinds the player has not met before: drawn with a small glint */
  fresh: Set<string> | null;
}

export interface Look {
  crewColor: string;
  crewShape: string;
  backdrop: string;
  backdropTint: string;
  particle: string;
  chassis: string;
}

export function defaultLook(): Look {
  return { crewColor: '#ffffff', crewShape: 'diamond', backdrop: 'dots', backdropTint: '', particle: 'square', chassis: 'plain' };
}

export function defaultView(): ViewState {
  return {
    selected: NONE, hover: NONE, trace: null, pings: [], cursors: [], ghost: null, drag: null,
    hints: 'full', reducedMotion: false, colorblind: false, staleHidden: true, textScale: 1, spotlight: NONE,
    status: null, noEdgeMarkers: false, look: defaultLook(), nudge: null, fresh: null,
  };
}

const MEDIUM_WIDTH: Record<string, number> = { power: 1.6, data: 1.5, coolant: 1.8, water: 1.8 };
const FONT = '"Rajdhani", "Segoe UI", "Roboto", system-ui, sans-serif';

interface NodeLook {
  sev: number;
  kind: number;
  color: string;
  root: boolean;
  stale: boolean;
}

export class Renderer {
  readonly camera = new Camera();
  readonly fx = new Fx();
  private ctx: CanvasRenderingContext2D;
  private dpr = 1;
  private glow = new Map<string, HTMLCanvasElement | OffscreenCanvas>();
  private looks: NodeLook[] = [];
  private linkSev: Uint8Array = new Uint8Array(0);
  private roots = new Set<Ref>();
  pal: Palette = NEON;
  /** last frame's incident arrows, for tap handling: [sx, sy, ref] */
  edgeMarkers: [number, number, Ref][] = [];

  constructor(readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D is not available');
    this.ctx = ctx;
  }

  resize(w: number, h: number, dpr: number): void {
    this.dpr = Math.min(dpr, 2.5);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.camera.w = w;
    this.camera.h = h;
  }

  fitWorld(sim: Sim, instant = true): void {
    const { w, h } = sim.def.world;
    let minX = w, minY = h, maxX = 0, maxY = 0;
    for (const n of sim.nodes) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
      maxX = Math.max(maxX, n.x);
      maxY = Math.max(maxY, n.y);
    }
    if (maxX < minX) {
      minX = 0; minY = 0; maxX = w; maxY = h;
    }
    const pad = this.camera.h <= 420 ? 12 : 40;
    this.camera.fit(minX - 50, minY - 50, maxX - minX + 100, maxY - minY + 100, pad, instant);
    this.camera.minZoom = Math.min(0.15, this.camera.zoom * 0.6);
  }

  private glowSprite(color: string): HTMLCanvasElement | OffscreenCanvas {
    let g = this.glow.get(color);
    if (g) return g;
    const size = 64;
    g = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
    const c = g.getContext('2d') as CanvasRenderingContext2D;
    const grd = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grd.addColorStop(0, rgba(color, 0.55));
    grd.addColorStop(0.35, rgba(color, 0.18));
    grd.addColorStop(1, rgba(color, 0));
    c.fillStyle = grd;
    c.fillRect(0, 0, size, size);
    this.glow.set(color, g);
    return g;
  }

  /** One flow particle; (dx, dy) points from the far end back to the near end of the link. */
  private particle(style: string, x: number, y: number, d: number, dx: number, dy: number, reverse: boolean): void {
    const ctx = this.ctx;
    if (style === 'square') {
      ctx.fillRect(x - d / 2, y - d / 2, d, d);
      return;
    }
    if (style === 'round') {
      ctx.beginPath();
      ctx.arc(x, y, d * 0.6, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    const len = Math.hypot(dx, dy) || 1;
    // unit vector pointing backwards along the direction of travel
    const ux = ((reverse ? -dx : dx) / len) * d;
    const uy = ((reverse ? -dy : dy) / len) * d;
    if (style === 'streak') {
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle;
      ctx.lineWidth = d * 0.6;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + ux * 3, y + uy * 3);
      ctx.stroke();
      ctx.restore();
      return;
    }
    if (style === 'spark') {
      ctx.fillRect(x - d, y - d * 0.2, d * 2, d * 0.4);
      ctx.fillRect(x - d * 0.2, y - d, d * 0.4, d * 2);
      return;
    }
    // comet: a head and a fading tail
    const a = ctx.globalAlpha;
    for (let k = 0; k < 4; k++) {
      ctx.globalAlpha = a * (1 - k * 0.25);
      const r = d * (0.7 - k * 0.12);
      ctx.fillRect(x + ux * k * 1.1 - r / 2, y + uy * k * 1.1 - r / 2, r, r);
    }
    ctx.globalAlpha = a;
  }

  private drawGlow(x: number, y: number, r: number, color: string, a = 1): void {
    const ctx = this.ctx;
    ctx.globalAlpha = a;
    ctx.drawImage(this.glowSprite(color), x - r, y - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
  }

  /** Classify every entity once per frame. */
  private classify(sim: Sim, view: ViewState): void {
    const pal = this.pal;
    this.roots.clear();
    if (view.hints !== 'none') for (const inc of sim.incidents.values()) this.roots.add(inc.root);
    if (this.looks.length !== sim.nodes.length) this.looks = sim.nodes.map(() => ({ sev: 0, kind: 0, color: '', root: false, stale: false }));
    const monitoring = sim.has('monitoring');
    for (let i = 0; i < sim.nodes.length; i++) {
      const n = sim.nodes[i]!;
      const t = sim.types[i]!;
      const st = view.status ? view.status.node(i) : nodeStatus(sim, i);
      const L = this.looks[i]!;
      L.sev = st.sev;
      L.kind = st.kind;
      L.root = this.roots.has(i);
      L.stale = view.staleHidden && monitoring && n.telem > 2 && (sim.routing.nominal.get('mon')?.[i] ?? -1) >= 0;
      const base = pal.domain[t.domain] ?? pal.ok;
      if (L.stale) L.color = pal.dim;
      else if (!n.on) L.color = pal.off;
      else if (st.sev >= 2) L.color = pal.fail;
      else if (st.sev === 1) L.color = pal.warn;
      else L.color = base;
    }
    if (this.linkSev.length !== sim.links.length) this.linkSev = new Uint8Array(sim.links.length);
    for (let j = 0; j < sim.links.length; j++) this.linkSev[j] = (view.status ? view.status.link(j) : linkStatus(sim, j)).sev;
  }

  draw(sim: Sim, view: ViewState, now: number, frameDt: number): void {
    this.pal = view.colorblind ? COLORBLIND : NEON;
    const ctx = this.ctx;
    const cam = this.camera;
    cam.update(frameDt, view.reducedMotion);
    this.fx.update(frameDt);
    this.classify(sim, view);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    this.background(sim, now, view.look);
    ctx.save();
    if (this.fx.shake > 0 && !view.reducedMotion) ctx.translate((Math.random() - 0.5) * this.fx.shake, (Math.random() - 0.5) * this.fx.shake);
    ctx.translate(cam.w / 2, cam.h / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    this.regions(sim, now, view);
    this.links(sim, now, view);
    this.chain(sim, view, now);
    this.traceOverlay(sim, view);
    this.nodes(sim, now, view);
    this.crews(sim, now, view);
    this.freshDraw(sim, view, now);
    this.nudgeDraw(sim, view);
    this.fx.draw(ctx, view.reducedMotion);
    this.ghost(view);
    this.pingsDraw(view);
    ctx.restore();
    this.labels(sim, view);
    this.spotlight(sim, view, now);
    if (!view.noEdgeMarkers) this.offscreen(sim, now);
    else this.edgeMarkers = [];
    this.cursorsDraw(view);
  }

  // ---------------------------------------------------------------- layers

  private background(sim: Sim, now: number, look: Look): void {
    const ctx = this.ctx;
    const cam = this.camera;
    // slow day/night tint: deeper blue at night
    const hour = sim.hour();
    const night = hour < 6 || hour > 20 ? 1 : hour < 8 ? (8 - hour) / 2 : hour > 18 ? (hour - 18) / 2 : 0;
    ctx.fillStyle = mix(look.backdropTint || this.pal.bg, '#020309', night * 0.7);
    ctx.fillRect(0, 0, cam.w, cam.h);
    if (look.backdrop === 'none') return;
    // pattern in world space, coarser at low zoom
    const step = cam.zoom < 0.4 ? 200 : cam.zoom < 1 ? 100 : 50;
    const [x0, y0] = cam.toWorld(0, 0);
    const [x1, y1] = cam.toWorld(cam.w, cam.h);
    ctx.fillStyle = this.pal.grid;
    ctx.strokeStyle = this.pal.grid;
    ctx.lineWidth = 1;
    const s = Math.max(1, 1.6 * Math.min(1.5, cam.zoom));
    if (look.backdrop === 'lines') {
      ctx.beginPath();
      for (let gx = Math.floor(x0 / step) * step; gx <= x1; gx += step) {
        const [sx] = cam.toScreen(gx, 0);
        ctx.moveTo(Math.round(sx) + 0.5, 0);
        ctx.lineTo(Math.round(sx) + 0.5, cam.h);
      }
      for (let gy = Math.floor(y0 / step) * step; gy <= y1; gy += step) {
        const [, sy] = cam.toScreen(0, gy);
        ctx.moveTo(0, Math.round(sy) + 0.5);
        ctx.lineTo(cam.w, Math.round(sy) + 0.5);
      }
      ctx.stroke();
      return;
    }
    if (look.backdrop === 'rings') {
      // contour rings around each region's centre
      ctx.beginPath();
      for (const r of sim.def.regions) {
        const [cx, cy] = cam.toScreen(r.x + r.w / 2, r.y + r.h / 2);
        for (let k = 1; k <= 8; k++) {
          const rr = k * 90 * cam.zoom;
          ctx.moveTo(cx + rr, cy);
          ctx.arc(cx, cy, rr, 0, Math.PI * 2);
        }
      }
      ctx.stroke();
      return;
    }
    const cross = look.backdrop === 'cross';
    for (let gx = Math.floor(x0 / step) * step; gx <= x1; gx += step) {
      for (let gy = Math.floor(y0 / step) * step; gy <= y1; gy += step) {
        const [sx, sy] = cam.toScreen(gx, gy);
        if (cross) {
          ctx.fillRect(sx - s * 2, sy - 0.5, s * 4, 1);
          ctx.fillRect(sx - 0.5, sy - s * 2, 1, s * 4);
        } else ctx.fillRect(sx - s / 2, sy - s / 2, s, s);
      }
    }
    void now;
  }

  private regions(sim: Sim, now: number, view: ViewState): void {
    const ctx = this.ctx;
    const z = this.camera.zoom;
    for (const r of sim.def.regions) {
      ctx.strokeStyle = 'rgba(140,160,255,0.10)';
      ctx.lineWidth = 1 / z;
      ctx.setLineDash([8 / z, 10 / z]);
      ctx.strokeRect(r.x + 6, r.y + 6, r.w - 12, r.h - 12);
      ctx.setLineDash([]);
      // weather
      for (const e of sim.activeEvents) {
        if (e.region !== r.id && e.region !== -1) continue;
        if (e.kind === 'storm') this.storm(r.x, r.y, r.w, r.h, now, view.reducedMotion, e.power);
        else if (e.kind === 'heatwave') {
          ctx.fillStyle = `rgba(255,120,40,${0.05 + 0.03 * Math.sin(now * 1.3)})`;
          ctx.fillRect(r.x, r.y, r.w, r.h);
        } else if (e.kind === 'surge') {
          ctx.fillStyle = `rgba(45,226,230,${0.035 + 0.02 * Math.sin(now * 3)})`;
          ctx.fillRect(r.x, r.y, r.w, r.h);
        } else if (e.kind === 'flare' || e.kind === 'gpsLoss') {
          ctx.fillStyle = `rgba(255,224,102,${0.03 + 0.015 * Math.sin(now * 2)})`;
          ctx.fillRect(r.x, r.y, r.w, r.h);
        }
      }
    }
  }

  private storm(x: number, y: number, w: number, h: number, now: number, still: boolean, power: number): void {
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.fillStyle = `rgba(80,110,200,${0.06 + power * 0.05})`;
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = 'rgba(150,180,255,0.16)';
    ctx.lineWidth = 1.2 / this.camera.zoom;
    ctx.beginPath();
    const t = still ? 0 : now;
    const n = Math.floor((w * h) / 9000);
    for (let i = 0; i < n; i++) {
      const hx = ((i * 7919) % 1000) / 1000;
      const hy = ((i * 104729) % 1000) / 1000;
      const px = x + ((hx * w + t * 90) % w);
      const py = y + ((hy * h + t * 420) % h);
      ctx.moveTo(px, py);
      ctx.lineTo(px - 6, py + 22);
    }
    ctx.stroke();
    // lightning flash, deterministic in time
    if (!still && Math.sin(now * 0.7) > 0.995) {
      ctx.fillStyle = 'rgba(200,220,255,0.12)';
      ctx.fillRect(x, y, w, h);
    }
    ctx.restore();
  }

  private links(sim: Sim, now: number, view: ViewState): void {
    const ctx = this.ctx;
    const z = this.camera.zoom;
    const pal = this.pal;
    const level = this.camera.level;
    const t = view.reducedMotion ? 0 : now;
    ctx.lineCap = 'round';
    for (let j = 0; j < sim.links.length; j++) {
      const l = sim.links[j]!;
      const k = sim.kinds[j]!;
      const A = sim.nodes[l.a]!;
      const B = sim.nodes[l.b]!;
      const sev = this.linkSev[j]!;
      const ref = LINK_BASE + j;
      const sel = view.selected === ref || view.hover === ref;
      const base = pal.medium[k.medium];
      let color = base;
      if (sev >= 2) color = pal.fail;
      else if (sev === 1) color = pal.warn;
      else if (!l.closed) color = pal.off;
      const wScreen = (MEDIUM_WIDTH[k.medium] ?? 1.6) * (0.7 + 0.35 * Math.min(1.4, Math.log10(Math.max(10, l.cap)) - 1)) * Math.min(1.4, Math.max(0.7, z));
      // stroke widths below are in world units; dividing by zoom keeps them a steady size on screen
      const w = wScreen / z;
      const virt = !k.physical;
      // geometry: satellite hops arc upward
      const mx = (A.x + B.x) / 2;
      const my = (A.y + B.y) / 2;
      const curve = virt ? Math.min(260, Math.hypot(B.x - A.x, B.y - A.y) * 0.3) : 0;
      const cx = mx;
      const cy = my - curve;
      const path = (): void => {
        ctx.beginPath();
        ctx.moveTo(A.x, A.y);
        if (curve) ctx.quadraticCurveTo(cx, cy, B.x, B.y);
        else ctx.lineTo(B.x, B.y);
      };
      if (sev >= 2 && !virt) {
        // broken cable: two stubs with a gap, flickering
        const flick = view.reducedMotion ? 1 : 0.6 + 0.4 * Math.abs(Math.sin(t * 9 + j));
        const gx = (B.x - A.x) * 0.06;
        const gy = (B.y - A.y) * 0.06;
        ctx.strokeStyle = rgba(color, 0.85 * flick);
        ctx.lineWidth = w * 1.2 + (sel ? 2 / z : 0);
        ctx.beginPath();
        ctx.moveTo(A.x, A.y);
        ctx.lineTo(mx - gx, my - gy);
        ctx.moveTo(mx + gx, my + gy);
        ctx.lineTo(B.x, B.y);
        ctx.stroke();
        this.drawGlow(mx, my, 26, color, 0.9 * flick);
        if (!view.reducedMotion && Math.random() < 0.08) this.fx.spark(mx, my, color, 3);
        continue;
      }
      // glow underlay
      ctx.strokeStyle = rgba(color, sel ? 0.3 : 0.09);
      ctx.lineWidth = w * 3 + (sel ? 4 / z : 0);
      if (virt || !l.closed) ctx.setLineDash([10 / z, 9 / z]);
      path();
      ctx.stroke();
      // core
      ctx.strokeStyle = rgba(color, !l.closed ? 0.45 : virt ? 0.55 : 0.8);
      ctx.lineWidth = w;
      path();
      ctx.stroke();
      ctx.setLineDash([]);
      // flow particles: count follows length, speed and brightness follow load
      if (l.closed && l.util > 0.01 && level !== 'overview') {
        const len = Math.hypot(B.x - A.x, B.y - A.y) + curve;
        const n = Math.max(1, Math.min(14, Math.floor(len / 70)));
        const speed = (40 + 140 * Math.min(1.5, l.util)) / Math.max(60, len);
        const dir = k.medium === 'power' ? (l.flow >= 0 ? 1 : -1) : 1;
        const hot = l.util > 1 ? pal.fail : l.util > 0.85 ? pal.warn : base;
        ctx.fillStyle = hot;
        const dot = Math.max(1.6, 2.6 / Math.sqrt(z));
        for (let i = 0; i < n; i++) {
          let p = (t * speed + i / n + j * 0.137) % 1;
          if (dir < 0) p = 1 - p;
          // data links carry traffic both ways: alternate direction per particle
          if (k.medium === 'data' && i % 2 === 1) p = 1 - p;
          const q = 1 - p;
          const px = curve ? q * q * A.x + 2 * q * p * cx + p * p * B.x : A.x + (B.x - A.x) * p;
          const py = curve ? q * q * A.y + 2 * q * p * cy + p * p * B.y : A.y + (B.y - A.y) * p;
          ctx.globalAlpha = 0.35 + 0.65 * Math.min(1, l.util + 0.2);
          this.particle(view.look.particle, px, py, dot, A.x - B.x, A.y - B.y, (k.medium === 'data' && i % 2 === 1) !== (dir < 0));
        }
        ctx.globalAlpha = 1;
      }
      // overload heat shimmer on power lines
      if (k.medium === 'power' && l.heat > 0.3 && l.closed) {
        this.drawGlow(mx, my, 20 + l.heat * 24, pal.warn, Math.min(1, l.heat));
      }
      // crew working on the link
      if (l.crew >= 0) this.workRing(mx, my, 14, sim, l.crew, now);
    }
  }

  private chain(sim: Sim, view: ViewState, now: number): void {
    if (view.selected === NONE || view.hints === 'none') return;
    const { chain } = traceChain(sim, view.selected);
    if (chain.length < 2) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    ctx.strokeStyle = rgba(this.pal.root, 0.85);
    ctx.fillStyle = this.pal.root;
    ctx.lineWidth = 2.4 / z;
    const off = view.reducedMotion ? 0 : (now * 30) % 16;
    ctx.setLineDash([8 / z, 8 / z]);
    ctx.lineDashOffset = -off / z;
    for (let i = 0; i + 1 < chain.length; i++) {
      const a = sim.refPos(chain[i]!);
      const b = sim.refPos(chain[i + 1]!);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      // arrowhead toward the cause
      const ang = Math.atan2(b.y - a.y, b.x - a.x);
      const hx = b.x - Math.cos(ang) * 26;
      const hy = b.y - Math.sin(ang) * 26;
      const s = 9 / Math.sqrt(z);
      ctx.beginPath();
      ctx.moveTo(hx + Math.cos(ang) * s, hy + Math.sin(ang) * s);
      ctx.lineTo(hx + Math.cos(ang + 2.5) * s, hy + Math.sin(ang + 2.5) * s);
      ctx.lineTo(hx + Math.cos(ang - 2.5) * s, hy + Math.sin(ang - 2.5) * s);
      ctx.closePath();
      ctx.fill();
    }
    ctx.setLineDash([]);
    ctx.lineDashOffset = 0;
  }

  private traceOverlay(sim: Sim, view: ViewState): void {
    if (!view.trace) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    for (const r of view.trace) {
      const p = sim.refPos(r);
      ctx.strokeStyle = rgba('#ffffff', 0.5);
      ctx.lineWidth = 1.5 / z;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 30, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private nodes(sim: Sim, now: number, view: ViewState): void {
    const ctx = this.ctx;
    const pal = this.pal;
    const z = this.camera.zoom;
    const level = this.camera.level;
    const t = view.reducedMotion ? 0 : now;
    for (let i = 0; i < sim.nodes.length; i++) {
      const n = sim.nodes[i]!;
      const type = sim.types[i]!;
      const L = this.looks[i]!;
      if (!this.camera.visible(n.x, n.y, 80 * z)) continue;
      const r = type.r * Math.sqrt(n.scale) * (level === 'overview' ? 1.35 : 1);
      const color = L.color;
      const sel = view.selected === i;
      // glow
      const pulse = L.sev >= 2 ? 0.65 + 0.35 * Math.sin(t * 6 + i) : 1;
      this.drawGlow(n.x, n.y, r * (L.sev ? 3.2 : 2.4), color, (n.on ? 0.8 : 0.25) * pulse);
      // body
      ctx.save();
      ctx.translate(n.x, n.y);
      outline(ctx, type.shape as Shape, r);
      ctx.fillStyle = mix(pal.bg2, color, 0.12);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = (sel ? 3 : 2) / Math.sqrt(z);
      ctx.stroke();
      if (view.look.chassis !== 'plain' && level !== 'overview') {
        ctx.save();
        ctx.clip();
        ctx.strokeStyle = rgba(color, 0.45);
        ctx.lineWidth = 1 / z;
        ctx.beginPath();
        for (const fraction of [-0.65, 0, 0.65]) {
          const y = r * fraction;
          ctx.moveTo(-r, y + r * 0.2);
          if (view.look.chassis === 'etch') {
            ctx.lineTo(-r * 0.35, y + r * 0.2);
            ctx.lineTo(-r * 0.1, y - r * 0.18);
          }
          ctx.lineTo(r, y - r * 0.18);
        }
        ctx.stroke();
        ctx.restore();
      }
      if (level !== 'overview') {
        ctx.lineWidth = 1.3 / Math.sqrt(z);
        ctx.strokeStyle = rgba(color, 0.8);
        const spin = type.shape === 'wind' ? (n.gState === GEN_ON ? t : 0) : t;
        details(ctx, type.shape as Shape, r, spin);
      }
      ctx.restore();
      // consumer satisfaction ring
      if (type.consumes) {
        const q = Math.max(0, Math.min(1, n.happy));
        ctx.lineWidth = 3 / Math.sqrt(z);
        ctx.strokeStyle = rgba(pal.dim, 0.35);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 7, 0, Math.PI * 2);
        ctx.stroke();
        ctx.strokeStyle = q > 0.8 ? pal.ok : q > 0.5 ? pal.warn : pal.fail;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 7, -Math.PI / 2, -Math.PI / 2 + q * Math.PI * 2);
        ctx.stroke();
        if (n.prio === 0 && sim.has('shedding')) {
          ctx.fillStyle = pal.dim;
          ctx.font = `${11 / Math.sqrt(z)}px ${FONT}`;
          ctx.textAlign = 'center';
          ctx.fillText('LOW', n.x, n.y + r + 20);
        }
      }
      // generator output / battery charge
      if (type.gen && level !== 'overview') {
        const cap = (type.gen.cap ?? 1) * n.scale;
        const frac = type.gen.kind === 'battery' ? n.soc / Math.max(0.001, (type.gen.storage ?? 1) * n.scale) : Math.min(1, n.gOut / Math.max(0.001, cap));
        ctx.lineWidth = 3 / Math.sqrt(z);
        ctx.strokeStyle = rgba(pal.domain.power, 0.25);
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6, Math.PI * 0.75, Math.PI * 2.25);
        ctx.stroke();
        ctx.strokeStyle = n.gState === GEN_STARTING ? pal.warn : pal.domain.power;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 6, Math.PI * 0.75, Math.PI * 0.75 + Math.max(0, Math.min(1, frac)) * Math.PI * 1.5);
        ctx.stroke();
        if (n.gState === GEN_STARTING && !view.reducedMotion) {
          ctx.strokeStyle = rgba(pal.warn, 0.6);
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 10, t * 4, t * 4 + 1.2);
          ctx.stroke();
        }
      }
      // thermal meter for hot equipment
      if (type.heat && sim.has('cooling') && level !== 'overview' && n.temp > 0.55) {
        const h = Math.min(1, n.temp);
        const tc = h > 0.85 ? pal.fail : h > 0.7 ? pal.warn : pal.domain.compute;
        ctx.fillStyle = rgba(tc, 0.85);
        ctx.fillRect(n.x + r + 4, n.y + r - h * r * 2, 3 / Math.sqrt(z), h * r * 2);
      }
      // service instances
      if (level === 'detail' && n.units.length) this.unitPips(sim, i, r);
      // failure ring
      if (L.sev >= 2 && !L.stale) {
        const k = view.reducedMotion ? 0.5 : (t * 1.2 + i * 0.1) % 1;
        ctx.strokeStyle = rgba(pal.fail, 0.8 * (1 - k));
        ctx.lineWidth = 2 / z;
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 8 + k * 26, 0, Math.PI * 2);
        ctx.stroke();
      }
      // root cause marker: rotating bracket ring
      if (L.root && (view.hints === 'full' || sel)) {
        ctx.strokeStyle = pal.root;
        ctx.lineWidth = 2.5 / Math.sqrt(z);
        const a0 = view.reducedMotion ? 0 : t * 1.6;
        for (let q = 0; q < 4; q++) {
          ctx.beginPath();
          ctx.arc(n.x, n.y, r + 13, a0 + (q * Math.PI) / 2, a0 + (q * Math.PI) / 2 + 0.9);
          ctx.stroke();
        }
      }
      // crew working here
      if (n.crew >= 0) this.workRing(n.x, n.y, r + 18, sim, n.crew, now);
      // selection brackets
      if (sel || view.hover === i) this.brackets(n.x, n.y, r + 16, sel ? pal.select : rgba(pal.select, 0.5));
      // status glyph (colour-independent)
      if ((L.sev || L.stale || !n.on) && level !== 'overview') {
        const g = L.stale ? GLYPH.stale : !n.on ? GLYPH.off : L.root && view.hints === 'full' ? GLYPH.root : L.sev >= 2 ? GLYPH.fail : GLYPH.warn;
        const fs = 13 / Math.sqrt(z);
        ctx.font = `700 ${fs}px ${FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = pal.bg;
        ctx.beginPath();
        ctx.arc(n.x + r * 0.85, n.y - r * 0.85, fs * 0.72, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = L.stale ? pal.dim : L.root && view.hints === 'full' ? pal.root : color;
        ctx.fillText(g, n.x + r * 0.85, n.y - r * 0.85 + 1);
        ctx.textBaseline = 'alphabetic';
      }
    }
  }

  private unitPips(sim: Sim, i: number, r: number): void {
    const ctx = this.ctx;
    const n = sim.nodes[i]!;
    const us = n.units;
    const w = 9;
    const gap = 3;
    const total = us.length * (w + gap) - gap;
    let x = n.x - total / 2;
    const y = n.y + r + 10;
    for (const u of us) {
      const unit = sim.units[u]!;
      const svc = sim.reg.service(unit.svc);
      const up = unit.state === UnitRun.Running || unit.state === UnitRun.Migrating;
      ctx.fillStyle = rgba(svc.color, 0.18);
      ctx.fillRect(x, y, w, w);
      ctx.fillStyle = up ? svc.color : this.pal.fail;
      const q = up ? Math.max(0.1, unit.q) : 1;
      ctx.fillRect(x, y + w * (1 - q), w, w * q);
      if (unit.role === 1) {
        // consensus leader: crown tick
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x + 3, y - 4, 3, 2);
      }
      x += w + gap;
    }
  }

  private workRing(x: number, y: number, r: number, sim: Sim, crewIdx: number, now: number): void {
    const c = sim.crews[crewIdx];
    if (!c || c.mode !== CrewMode.Work) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    const p = c.need > 0 ? Math.min(1, c.progress / c.need) : 0;
    ctx.lineWidth = 3 / Math.sqrt(z);
    ctx.strokeStyle = rgba('#ffffff', 0.18);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(x, y, r, -Math.PI / 2, -Math.PI / 2 + p * Math.PI * 2);
    ctx.stroke();
    void now;
  }

  private brackets(x: number, y: number, r: number, color: string): void {
    const ctx = this.ctx;
    const z = this.camera.zoom;
    const s = r * 0.45;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 / Math.sqrt(z);
    ctx.beginPath();
    for (const [dx, dy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      ctx.moveTo(x + dx * r, y + dy * r - dy * s);
      ctx.lineTo(x + dx * r, y + dy * r);
      ctx.lineTo(x + dx * r - dx * s, y + dy * r);
    }
    ctx.stroke();
  }

  private crews(sim: Sim, now: number, view: ViewState): void {
    const ctx = this.ctx;
    const z = this.camera.zoom;
    for (const c of sim.crews) {
      const s = 8 / Math.sqrt(z);
      let x = c.x;
      let y = c.y;
      if (view.drag && view.drag.crew === c.i) {
        // ghost line to where the crew is being dragged
        ctx.strokeStyle = rgba('#ffffff', 0.6);
        ctx.lineWidth = 2 / z;
        ctx.setLineDash([6 / z, 6 / z]);
        ctx.beginPath();
        ctx.moveTo(c.x, c.y);
        ctx.lineTo(view.drag.x, view.drag.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const idle = c.mode === CrewMode.Idle;
      if (idle) {
        // idle crews sit in a small ring at their depot
        const ang = (c.i * Math.PI * 2) / Math.max(1, sim.crews.length) - Math.PI / 2;
        x += Math.cos(ang) * 26;
        y += Math.sin(ang) * 26;
      }
      const color = idle ? mix(view.look.crewColor, '#8090b0', 0.3) : view.look.crewColor;
      this.drawGlow(x, y, s * 3, color, idle ? 0.4 : 0.8);
      ctx.save();
      ctx.translate(x, y);
      ctx.fillStyle = idle ? this.pal.bg2 : color;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5 / Math.sqrt(z);
      crewShape(ctx, view.look.crewShape, s);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      if (c.mode === CrewMode.Travel && !view.reducedMotion) {
        const p = sim.refPos(c.target);
        ctx.strokeStyle = rgba('#ffffff', 0.25);
        ctx.lineWidth = 1 / z;
        ctx.setLineDash([3 / z, 7 / z]);
        ctx.lineDashOffset = -(now * 20) / z;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineDashOffset = 0;
      }
    }
  }

  /** A small four-point glint on components of a kind the player has not met yet. */
  private freshDraw(sim: Sim, view: ViewState, now: number): void {
    const fresh = view.fresh;
    if (!fresh || !fresh.size) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    const star = (x: number, y: number, phase: number) => {
      const k = view.reducedMotion ? 0.8 : 0.55 + 0.45 * Math.sin(now * 2.2 + phase);
      const r = (7 + 3 * k) / Math.sqrt(z);
      ctx.fillStyle = rgba('#ffffff', 0.35 + 0.5 * k);
      ctx.beginPath();
      ctx.moveTo(x, y - r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.quadraticCurveTo(x, y, x, y + r);
      ctx.quadraticCurveTo(x, y, x - r, y);
      ctx.quadraticCurveTo(x, y, x, y - r);
      ctx.fill();
    };
    for (let i = 0; i < sim.nodes.length; i++) {
      const n = sim.nodes[i]!;
      if (!fresh.has(n.t)) continue;
      star(n.x + 20, n.y - 20, i * 1.7);
    }
    for (let j = 0; j < sim.links.length; j++) {
      const l = sim.links[j]!;
      if (!fresh.has(l.k)) continue;
      const p = sim.refPos(LINK_BASE + j);
      star(p.x, p.y - 12, j * 2.3);
    }
  }

  /** Wordless hint: a light along the blame chain toward the root, or a ring closing on it. */
  private nudgeDraw(sim: Sim, view: ViewState): void {
    const n = view.nudge;
    if (!n || !n.chain.length) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    const pts = n.chain.map((r) => sim.refPos(r));
    const end = pts[pts.length - 1]!;
    const ring = (x: number, y: number, r: number, a: number, w = 2.5) => {
      if (a <= 0) return;
      ctx.strokeStyle = rgba('#ffffff', Math.min(1, a));
      ctx.lineWidth = w / z;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.stroke();
    };
    if (n.kind === 'tap') {
      const CLOSE = 0.7;
      if (view.reducedMotion) {
        ring(end.x, end.y, 34, n.age < 1.4 ? 0.85 : 0);
        return;
      }
      if (n.age < CLOSE) {
        const k = n.age / CLOSE;
        ring(end.x, end.y, 70 - 38 * (1 - (1 - k) * (1 - k)), 0.25 + 0.65 * k);
      } else if (n.age < CLOSE + 0.4) {
        const k = (n.age - CLOSE) / 0.4;
        ring(end.x, end.y, 32, 0.9 * (1 - k));
        ctx.fillStyle = rgba('#ffffff', 0.45 * (1 - k));
        ctx.beginPath();
        ctx.arc(end.x, end.y, 12 + 6 * k, 0, Math.PI * 2);
        ctx.fill();
      }
      return;
    }
    // trace
    if (pts.length < 2) {
      ring(end.x, end.y, 34, n.age < 1.4 ? 0.7 : 0);
      return;
    }
    const RUN = 1.5;
    const FADE = 0.6;
    if (view.reducedMotion) {
      // no movement: the path brightens once and fades
      const a = Math.max(0, 1 - n.age / 2) * 0.7;
      if (a <= 0) return;
      ctx.strokeStyle = rgba('#ffffff', a);
      ctx.lineWidth = 3 / z;
      ctx.beginPath();
      ctx.moveTo(pts[0]!.x, pts[0]!.y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]!.x, pts[i]!.y);
      ctx.stroke();
      ring(end.x, end.y, 34, a);
      return;
    }
    if (n.age > RUN + FADE) return;
    const lens: number[] = [];
    let total = 0;
    for (let i = 0; i + 1 < pts.length; i++) {
      const d = Math.hypot(pts[i + 1]!.x - pts[i]!.x, pts[i + 1]!.y - pts[i]!.y);
      lens.push(d);
      total += d;
    }
    const at = (u: number) => {
      let d = Math.max(0, Math.min(1, u)) * total;
      for (let i = 0; i < lens.length; i++) {
        if (d <= lens[i]! || i === lens.length - 1) {
          const k = lens[i]! > 0 ? Math.min(1, d / lens[i]!) : 1;
          return { x: pts[i]!.x + (pts[i + 1]!.x - pts[i]!.x) * k, y: pts[i]!.y + (pts[i + 1]!.y - pts[i]!.y) * k };
        }
        d -= lens[i]!;
      }
      return end;
    };
    const u = Math.min(1, n.age / RUN);
    const head = 1 - (1 - u) * (1 - u);
    const fade = n.age > RUN ? 1 - (n.age - RUN) / FADE : 1;
    const prev = ctx.globalCompositeOperation;
    ctx.globalCompositeOperation = 'lighter';
    for (let k = 7; k >= 0; k--) {
      const p = at(head - k * 0.03);
      this.drawGlow(p.x, p.y, 24 - k * 2, '#ffffff', (1 - k / 8) * 0.55 * fade);
    }
    ctx.globalCompositeOperation = prev;
    if (n.age > RUN) ring(end.x, end.y, 28 + (n.age - RUN) * 50, fade);
  }

  private ghost(view: ViewState): void {
    const g = view.ghost;
    if (!g) return;
    const ctx = this.ctx;
    const z = this.camera.zoom;
    ctx.strokeStyle = g.ok ? rgba('#ffffff', 0.7) : rgba(this.pal.fail, 0.7);
    ctx.lineWidth = 2 / z;
    ctx.setLineDash([5 / z, 5 / z]);
    ctx.beginPath();
    ctx.moveTo(g.ax, g.ay);
    ctx.lineTo(g.bx, g.by);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  private pingsDraw(view: ViewState): void {
    const ctx = this.ctx;
    const z = this.camera.zoom;
    for (const p of view.pings) {
      const k = view.reducedMotion ? 0 : p.age % 1;
      ctx.strokeStyle = rgba(p.color, 1 - k);
      ctx.lineWidth = 2 / z;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 10 + k * 40, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = p.color;
      ctx.font = `700 ${14 / z}px ${FONT}`;
      ctx.textAlign = 'center';
      const icon = p.kind === 'help' ? '?' : p.kind === 'mine' ? '✋' : p.kind === 'danger' ? '!' : '◎';
      ctx.fillText(icon, p.x, p.y - 18 / z);
      if (p.label) ctx.fillText(p.label, p.x, p.y + 30 / z);
    }
  }

  /** Labels drawn in screen space so text stays crisp and readable at any zoom. */
  private labels(sim: Sim, view: ViewState): void {
    const ctx = this.ctx;
    const cam = this.camera;
    const level = cam.level;
    const pal = this.pal;
    const ts = view.textScale;
    ctx.textAlign = 'center';
    // region names at overview
    if (level === 'overview') {
      ctx.font = `600 ${13 * ts}px ${FONT}`;
      ctx.fillStyle = rgba(pal.text, 0.5);
      for (const r of sim.def.regions) {
        const [sx, sy] = cam.toScreen(r.x + r.w / 2, r.y + 24);
        ctx.fillText(r.name.toUpperCase(), sx, sy);
      }
    }
    for (let i = 0; i < sim.nodes.length; i++) {
      const n = sim.nodes[i]!;
      const type = sim.types[i]!;
      const L = this.looks[i]!;
      const sel = view.selected === i || view.hover === i;
      const show =
        sel || L.root ||
        (level === 'detail') ||
        (level === 'ops' && (type.consumes || L.sev >= 2 || type.depot || cam.zoom > (sim.nodes.length > 30 ? 0.9 : 0.55))) ||
        (level === 'overview' && L.sev >= 2 && type.consumes);
      if (!show) continue;
      const r = type.r * Math.sqrt(n.scale) * cam.zoom;
      const [sx, sy] = cam.toScreen(n.x, n.y);
      if (sx < -100 || sy < -60 || sx > cam.w + 100 || sy > cam.h + 60) continue;
      const below = sy + r + (type.consumes ? 22 : 16) + (level === 'detail' && n.units.length ? 19 * cam.zoom : 0);
      ctx.font = `600 ${12 * ts}px ${FONT}`;
      const name = n.name;
      const tw = ctx.measureText(name).width;
      ctx.fillStyle = rgba(pal.bg, 0.7);
      ctx.fillRect(sx - tw / 2 - 4, below - 11 * ts, tw + 8, 15 * ts);
      ctx.fillStyle = L.sev >= 2 ? pal.fail : L.sev ? pal.warn : rgba(pal.text, 0.85);
      ctx.fillText(name, sx, below);
      // reason under the name
      if ((L.sev && !L.stale && (sel || level !== 'overview')) && L.kind) {
        ctx.font = `500 ${11 * ts}px ${FONT}`;
        ctx.fillStyle = rgba(L.root && view.hints === 'full' ? pal.root : pal.dim, 1);
        const label = REASON_LABEL[L.kind] ?? '';
        ctx.fillText(L.root && view.hints === 'full' ? `◆ ${label}` : label, sx, below + 13 * ts);
      }
      if (level === 'detail' && type.consumes) {
        ctx.font = `500 ${11 * ts}px ${FONT}`;
        ctx.fillStyle = rgba(pal.text, 0.6);
        ctx.fillText(`${Math.round(n.happy * 100)}% served`, sx, below + (L.sev ? 26 : 13) * ts);
      }
    }
    // link labels for selection and broken links
    for (let j = 0; j < sim.links.length; j++) {
      const sev = this.linkSev[j]!;
      const sel = view.selected === LINK_BASE + j;
      if (!sel && !(sev >= 2 && level !== 'overview') && !(level === 'detail' && sim.links[j]!.util > 0.6)) continue;
      const l = sim.links[j]!;
      const p = sim.refPos(LINK_BASE + j);
      const [sx, sy] = cam.toScreen(p.x, p.y);
      ctx.font = `600 ${11 * ts}px ${FONT}`;
      const txt = sev >= 2 ? `${sim.kinds[j]!.name}: ${REASON_LABEL[linkStatus(sim, j).kind]}` : `${Math.round(l.util * 100)}%`;
      const tw = ctx.measureText(txt).width;
      ctx.fillStyle = rgba(pal.bg, 0.75);
      ctx.fillRect(sx - tw / 2 - 4, sy - 24 * ts, tw + 8, 15 * ts);
      ctx.fillStyle = sev >= 2 ? pal.fail : l.util > 1 ? pal.fail : l.util > 0.85 ? pal.warn : pal.text;
      ctx.fillText(txt, sx, sy - 13 * ts);
    }
  }

  private spotlight(sim: Sim, view: ViewState, now: number): void {
    if (view.spotlight === NONE) return;
    const cam = this.camera;
    const p = sim.refPos(view.spotlight);
    const [sx, sy] = cam.toScreen(p.x, p.y);
    const ctx = this.ctx;
    const k = view.reducedMotion ? 0.5 : (now % 1.2) / 1.2;
    ctx.strokeStyle = rgba('#ffffff', 0.9 * (1 - k));
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(sx, sy, 30 + k * 30, 0, Math.PI * 2);
    ctx.stroke();
  }

  /** Arrows on the screen edge pointing at incidents outside the view. */
  private offscreen(sim: Sim, now: number): void {
    const cam = this.camera;
    const ctx = this.ctx;
    this.edgeMarkers = [];
    const seen = new Set<Ref>();
    const pad = 26;
    for (const inc of sim.incidents.values()) {
      const ref = this.roots.has(inc.root) ? inc.root : inc.target;
      if (seen.has(ref)) continue;
      seen.add(ref);
      const p = sim.refPos(ref);
      if (cam.visible(p.x, p.y, -10)) continue;
      const [sx, sy] = cam.toScreen(p.x, p.y);
      const cx = cam.w / 2;
      const cy = cam.h / 2;
      const dx = sx - cx;
      const dy = sy - cy;
      const k = Math.min((cam.w / 2 - pad) / Math.max(1e-3, Math.abs(dx)), (cam.h / 2 - pad) / Math.max(1e-3, Math.abs(dy)));
      const ex = cx + dx * k;
      const ey = cy + dy * k;
      const ang = Math.atan2(dy, dx);
      const color = inc.sev >= 2 ? this.pal.fail : this.pal.warn;
      const pulse = 0.7 + 0.3 * Math.sin(now * 5);
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(ang);
      ctx.fillStyle = rgba(color, pulse);
      ctx.beginPath();
      ctx.moveTo(12, 0);
      ctx.lineTo(-8, -9);
      ctx.lineTo(-4, 0);
      ctx.lineTo(-8, 9);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
      this.edgeMarkers.push([ex, ey, ref]);
    }
  }

  private cursorsDraw(view: ViewState): void {
    const ctx = this.ctx;
    const cam = this.camera;
    for (const c of view.cursors) {
      const [sx, sy] = cam.toScreen(c.x, c.y);
      ctx.fillStyle = c.color;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + 11, sy + 4);
      ctx.lineTo(sx + 4, sy + 11);
      ctx.closePath();
      ctx.fill();
      ctx.font = `600 11px ${FONT}`;
      ctx.textAlign = 'left';
      ctx.fillText(c.name, sx + 12, sy + 20);
    }
  }

  // ---------------------------------------------------------------- picking

  /** Entity under a screen point, using generous touch radii. */
  pick(sim: Sim, sx: number, sy: number, touch: boolean): Ref {
    const cam = this.camera;
    const [wx, wy] = cam.toWorld(sx, sy);
    const minPx = touch ? 26 : 16;
    let best = NONE;
    let bd = Infinity;
    for (let i = 0; i < sim.nodes.length; i++) {
      const n = sim.nodes[i]!;
      const r = Math.max(sim.types[i]!.r * Math.sqrt(n.scale), minPx / cam.zoom);
      const d = Math.hypot(n.x - wx, n.y - wy);
      if (d < r && d < bd) {
        bd = d;
        best = i;
      }
    }
    if (best !== NONE) return best;
    const lim = (touch ? 16 : 9) / cam.zoom;
    for (let j = 0; j < sim.links.length; j++) {
      const l = sim.links[j]!;
      if (!sim.kinds[j]!.physical) continue;
      const A = sim.nodes[l.a]!;
      const B = sim.nodes[l.b]!;
      const d = segDist(wx, wy, A.x, A.y, B.x, B.y);
      if (d < lim && d < bd) {
        bd = d;
        best = LINK_BASE + j;
      }
    }
    return best;
  }

  pickEdgeMarker(sx: number, sy: number): Ref {
    for (const [x, y, r] of this.edgeMarkers) if (Math.hypot(x - sx, y - sy) < 28) return r;
    return NONE;
  }

  /** Crew under a screen point (for drag-to-dispatch). */
  pickCrew(sim: Sim, sx: number, sy: number): number {
    const cam = this.camera;
    for (const c of sim.crews) {
      let x = c.x;
      let y = c.y;
      if (c.mode === CrewMode.Idle) {
        const ang = (c.i * Math.PI * 2) / Math.max(1, sim.crews.length) - Math.PI / 2;
        x += Math.cos(ang) * 26;
        y += Math.sin(ang) * 26;
      }
      const [px, py] = cam.toScreen(x, y);
      if (Math.hypot(px - sx, py - sy) < 22) return c.i;
    }
    return -1;
  }

  /** Effects hooks the client calls from simulation events. */
  onEvent(sim: Sim, type: string, ref: Ref | undefined, repairEffect = 'ring'): void {
    if (ref === undefined || ref === NONE) return;
    const p = sim.refPos(ref);
    const pal = this.pal;
    if (type === 'repaired' || type === 'resolved') {
      this.fx.ring(p.x, p.y, pal.ok, 50);
      if (repairEffect === 'echo') this.fx.ring(p.x, p.y, pal.ok, 92, 1);
      if (repairEffect === 'burst') this.fx.spark(p.x, p.y, pal.ok, 18);
    }
    else if (type === 'trip' || type === 'incident') {
      this.fx.ring(p.x, p.y, pal.fail, 70);
      this.fx.spark(p.x, p.y, pal.fail, 10);
    } else if (type === 'combo') {
      this.fx.ring(p.x, p.y, pal.root, 110);
      this.fx.spark(p.x, p.y, pal.ok, 24);
    } else if (type === 'crewArrived') this.fx.ring(p.x, p.y, '#ffffff', 30);
  }
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/** Path for a crew marker of size s centred on the origin. */
function crewShape(ctx: CanvasRenderingContext2D, shape: string, s: number): void {
  ctx.beginPath();
  const poly = (k: number, r: number, rot: number, inner = 0) => {
    const pts = inner ? k * 2 : k;
    for (let i = 0; i < pts; i++) {
      const rr = inner && i % 2 ? inner : r;
      const a = rot + (i * Math.PI * 2) / pts;
      if (i === 0) ctx.moveTo(Math.cos(a) * rr, Math.sin(a) * rr);
      else ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
    }
    ctx.closePath();
  };
  switch (shape) {
    case 'circle':
      ctx.arc(0, 0, s * 0.6, 0, Math.PI * 2);
      return;
    case 'triangle':
      poly(3, s * 0.75, -Math.PI / 2);
      return;
    case 'hex':
      poly(6, s * 0.65, 0);
      return;
    case 'star':
      poly(5, s * 0.85, -Math.PI / 2, s * 0.38);
      return;
    default:
      poly(4, s * 0.71, 0);
  }
}
