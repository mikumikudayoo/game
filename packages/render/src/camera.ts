/**
 * 2D camera: world units to CSS pixels. Zoom drives the semantic level of
 * detail: overview (regions and alarms), operations (nodes, names) and detail
 * (service instances, meters, link loads).
 */
export type ZoomLevel = 'overview' | 'ops' | 'detail';

export class Camera {
  x = 0;
  y = 0;
  zoom = 1;
  /** viewport size in CSS pixels */
  w = 1;
  h = 1;
  minZoom = 0.15;
  maxZoom = 3.5;
  private tx: number | null = null;
  private ty = 0;
  private tz = 1;

  get level(): ZoomLevel {
    if (this.zoom < 0.42) return 'overview';
    if (this.zoom > 1.25) return 'detail';
    return 'ops';
  }

  toScreen(wx: number, wy: number): [number, number] {
    return [(wx - this.x) * this.zoom + this.w / 2, (wy - this.y) * this.zoom + this.h / 2];
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [(sx - this.w / 2) / this.zoom + this.x, (sy - this.h / 2) / this.zoom + this.y];
  }

  pan(dx: number, dy: number): void {
    this.x -= dx / this.zoom;
    this.y -= dy / this.zoom;
    this.tx = null;
  }

  /** Zoom keeping the world point under (sx, sy) fixed. */
  zoomAt(sx: number, sy: number, factor: number): void {
    const [wx, wy] = this.toWorld(sx, sy);
    this.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, this.zoom * factor));
    const [nx, ny] = this.toWorld(sx, sy);
    this.x += wx - nx;
    this.y += wy - ny;
    this.tx = null;
  }

  /** Smoothly fly to a world point (and optionally a zoom). */
  flyTo(wx: number, wy: number, zoom = this.zoom): void {
    this.tx = wx;
    this.ty = wy;
    this.tz = Math.max(this.minZoom, Math.min(this.maxZoom, zoom));
  }

  /** Screen-space margins covered by HUD panels; fit() keeps content out of them. */
  insets = { l: 0, t: 0, r: 0, b: 0 };

  fit(x: number, y: number, w: number, h: number, pad = 60, instant = true): void {
    const ins = this.insets;
    const aw = Math.max(80, this.w - pad * 2 - ins.l - ins.r);
    const ah = Math.max(80, this.h - pad * 2 - ins.t - ins.b);
    const z = Math.min(aw / Math.max(1, w), ah / Math.max(1, h));
    const cz = Math.max(this.minZoom, Math.min(this.maxZoom, z));
    // shift the centre so the content sits in the free area between the panels
    const cx = x + w / 2 - (ins.l - ins.r) / 2 / cz;
    const cy = y + h / 2 - (ins.t - ins.b) / 2 / cz;
    if (instant) {
      this.x = cx;
      this.y = cy;
      this.zoom = cz;
      this.tx = null;
    } else this.flyTo(cx, cy, cz);
  }

  /** Advance the fly-to animation. `instant` for reduced motion. */
  update(dt: number, instant: boolean): void {
    if (this.tx === null) return;
    const k = instant ? 1 : 1 - Math.exp(-dt * 7);
    this.x += (this.tx - this.x) * k;
    this.y += (this.ty - this.y) * k;
    this.zoom += (this.tz - this.zoom) * k;
    if (Math.abs(this.tx - this.x) < 0.5 && Math.abs(this.ty - this.y) < 0.5 && Math.abs(this.tz - this.zoom) < 0.002) this.tx = null;
  }

  get moving(): boolean {
    return this.tx !== null;
  }

  visible(wx: number, wy: number, margin = 0): boolean {
    const [sx, sy] = this.toScreen(wx, wy);
    return sx >= -margin && sy >= -margin && sx <= this.w + margin && sy <= this.h + margin;
  }
}
