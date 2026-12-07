/**
 * Short-lived visual effects (rings, sparks). Cosmetic only: uses Math.random
 * because nothing here feeds back into the simulation.
 */
import { rgba } from './palette.ts';

interface Ring {
  x: number;
  y: number;
  r: number;
  t: number;
  life: number;
  color: string;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  t: number;
  life: number;
  color: string;
}

export class Fx {
  private rings: Ring[] = [];
  private sparks: Spark[] = [];
  /** screen shake amplitude in px, decays */
  shake = 0;

  ring(x: number, y: number, color: string, r = 60, life = 0.7): void {
    if (this.rings.length > 80) this.rings.shift();
    this.rings.push({ x, y, r, t: 0, life, color });
  }

  spark(x: number, y: number, color: string, n = 8): void {
    for (let i = 0; i < n; i++) {
      if (this.sparks.length > 400) this.sparks.shift();
      const a = Math.random() * Math.PI * 2;
      const v = 40 + Math.random() * 120;
      this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, t: 0, life: 0.3 + Math.random() * 0.4, color });
    }
  }

  update(dt: number): void {
    for (const r of this.rings) r.t += dt;
    this.rings = this.rings.filter((r) => r.t < r.life);
    for (const s of this.sparks) {
      s.t += dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vx *= 0.92;
      s.vy *= 0.92;
    }
    this.sparks = this.sparks.filter((s) => s.t < s.life);
    this.shake = Math.max(0, this.shake - dt * 30);
  }

  draw(ctx: CanvasRenderingContext2D, reducedMotion: boolean): void {
    for (const r of this.rings) {
      const k = r.t / r.life;
      ctx.strokeStyle = rgba(r.color, (1 - k) * 0.9);
      ctx.lineWidth = 3 * (1 - k) + 0.5;
      ctx.beginPath();
      ctx.arc(r.x, r.y, reducedMotion ? r.r * 0.6 : 8 + r.r * k, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (reducedMotion) return;
    for (const s of this.sparks) {
      ctx.fillStyle = rgba(s.color, 1 - s.t / s.life);
      ctx.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);
    }
  }
}
