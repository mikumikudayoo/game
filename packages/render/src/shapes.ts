/**
 * Geometric node icons. Each draws a closed outline (filled with a dark body)
 * and a few inner strokes, centred on the origin with radius r. The outline
 * alone must identify the type at small sizes; inner details only show when
 * zoomed in.
 */
import type { Shape } from '@entropy/engine';

type Ctx = CanvasRenderingContext2D;

function poly(ctx: Ctx, n: number, r: number, rot = -Math.PI / 2): void {
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function rr(ctx: Ctx, x: number, y: number, w: number, h: number, rad: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, rad);
}

/** Outline path for hit-glow and body fill. */
export function outline(ctx: Ctx, shape: Shape, r: number): void {
  switch (shape) {
    case 'district':
      poly(ctx, 6, r, 0);
      return;
    case 'hospital':
      ctx.beginPath();
      {
        const a = r * 0.36;
        ctx.moveTo(-a, -r);
        ctx.lineTo(a, -r);
        ctx.lineTo(a, -a);
        ctx.lineTo(r, -a);
        ctx.lineTo(r, a);
        ctx.lineTo(a, a);
        ctx.lineTo(a, r);
        ctx.lineTo(-a, r);
        ctx.lineTo(-a, a);
        ctx.lineTo(-r, a);
        ctx.lineTo(-r, -a);
        ctx.lineTo(-a, -a);
        ctx.closePath();
      }
      return;
    case 'exchange':
    case 'toll':
      rr(ctx, -r, -r * 0.8, r * 2, r * 1.6, r * 0.25);
      return;
    case 'tower':
    case 'broadcast':
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r * 0.8, r);
      ctx.lineTo(-r * 0.8, r);
      ctx.closePath();
      return;
    case 'dish':
      ctx.beginPath();
      ctx.arc(0, -r * 0.1, r, Math.PI * 0.05, Math.PI * 0.95);
      ctx.closePath();
      return;
    case 'eoc':
      poly(ctx, 8, r, Math.PI / 8);
      return;
    case 'router':
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      return;
    case 'ixp':
      poly(ctx, 8, r, Math.PI / 8);
      return;
    case 'dns':
    case 'rootdns':
      poly(ctx, 4, r * 1.1, 0);
      return;
    case 'lb':
      ctx.beginPath();
      ctx.moveTo(-r, -r * 0.7);
      ctx.lineTo(r, 0);
      ctx.lineTo(-r, r * 0.7);
      ctx.closePath();
      return;
    case 'plant':
    case 'hydro':
      rr(ctx, -r, -r * 0.7, r * 2, r * 1.4, r * 0.15);
      return;
    case 'solar':
      ctx.beginPath();
      ctx.moveTo(-r, r * 0.6);
      ctx.lineTo(-r * 0.6, -r * 0.6);
      ctx.lineTo(r, -r * 0.6);
      ctx.lineTo(r * 0.6, r * 0.6);
      ctx.closePath();
      return;
    case 'wind':
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      return;
    case 'battery':
      rr(ctx, -r * 0.65, -r, r * 1.3, r * 2, r * 0.2);
      return;
    case 'genset':
      rr(ctx, -r, -r * 0.7, r * 2, r * 1.4, r * 0.3);
      return;
    case 'substation':
      poly(ctx, 3, r * 1.15, -Math.PI / 2);
      return;
    case 'scada':
      poly(ctx, 6, r, Math.PI / 6);
      return;
    case 'server':
      rr(ctx, -r * 0.75, -r, r * 1.5, r * 2, r * 0.15);
      return;
    case 'chiller':
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      return;
    case 'storage':
      rr(ctx, -r * 0.85, -r, r * 1.7, r * 2, r * 0.5);
      return;
    case 'ca':
    case 'rootca':
      ctx.beginPath();
      ctx.moveTo(0, -r);
      ctx.lineTo(r * 0.9, -r * 0.55);
      ctx.lineTo(r * 0.75, r * 0.45);
      ctx.lineTo(0, r);
      ctx.lineTo(-r * 0.75, r * 0.45);
      ctx.lineTo(-r * 0.9, -r * 0.55);
      ctx.closePath();
      return;
    case 'timesrv':
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      return;
    case 'depot':
      ctx.beginPath();
      ctx.moveTo(-r, r * 0.7);
      ctx.lineTo(-r, -r * 0.2);
      ctx.lineTo(0, -r * 0.9);
      ctx.lineTo(r, -r * 0.2);
      ctx.lineTo(r, r * 0.7);
      ctx.closePath();
      return;
    case 'noc':
      rr(ctx, -r, -r * 0.75, r * 2, r * 1.5, r * 0.4);
      return;
    case 'pump':
      poly(ctx, 5, r, -Math.PI / 2);
      return;
    case 'reservoir':
      ctx.beginPath();
      ctx.ellipse(0, 0, r, r * 0.65, 0, 0, Math.PI * 2);
      return;
  }
}

/** Inner details, stroked with the current stroke style. */
export function details(ctx: Ctx, shape: Shape, r: number, phase: number): void {
  ctx.beginPath();
  switch (shape) {
    case 'district': {
      // little skyline
      const w = r * 0.22;
      ctx.rect(-w * 2.2, -r * 0.1, w, r * 0.5);
      ctx.rect(-w * 0.5, -r * 0.45, w, r * 0.85);
      ctx.rect(w * 1.2, -r * 0.25, w, r * 0.65);
      break;
    }
    case 'hospital':
      ctx.moveTo(0, -r * 0.45);
      ctx.lineTo(0, r * 0.45);
      ctx.moveTo(-r * 0.45, 0);
      ctx.lineTo(r * 0.45, 0);
      break;
    case 'exchange':
    case 'toll':
      for (let i = -1; i <= 1; i++) {
        ctx.moveTo(-r * 0.6, i * r * 0.35);
        ctx.lineTo(r * 0.6, i * r * 0.35);
      }
      if (shape === 'toll') {
        ctx.moveTo(-r * 0.6, -r * 0.5);
        ctx.lineTo(r * 0.6, r * 0.5);
      }
      break;
    case 'tower':
    case 'broadcast':
      ctx.moveTo(0, -r * 0.4);
      ctx.lineTo(0, r * 0.8);
      ctx.moveTo(-r * 0.3, r * 0.2);
      ctx.lineTo(r * 0.3, r * 0.2);
      break;
    case 'dish':
      ctx.moveTo(0, -r * 0.1);
      ctx.lineTo(r * 0.5, -r * 0.7);
      ctx.moveTo(-r * 0.3, r * 0.6);
      ctx.lineTo(r * 0.3, r * 0.6);
      break;
    case 'eoc':
      ctx.arc(0, 0, r * 0.45, 0, Math.PI * 2);
      ctx.moveTo(0, -r * 0.45);
      ctx.lineTo(0, r * 0.45);
      break;
    case 'router':
    case 'ixp':
      for (let i = 0; i < 4; i++) {
        const a = phase * 0.4 + (i * Math.PI) / 2;
        ctx.moveTo(Math.cos(a) * r * 0.25, Math.sin(a) * r * 0.25);
        ctx.lineTo(Math.cos(a) * r * 0.7, Math.sin(a) * r * 0.7);
      }
      break;
    case 'dns':
    case 'rootdns':
      ctx.arc(0, 0, r * 0.38, 0, Math.PI * 2);
      ctx.moveTo(-r * 0.38, 0);
      ctx.lineTo(r * 0.38, 0);
      if (shape === 'rootdns') {
        ctx.moveTo(0, -r * 0.6);
        ctx.lineTo(0, r * 0.6);
      }
      break;
    case 'lb':
      ctx.moveTo(-r * 0.4, 0);
      ctx.lineTo(r * 0.3, 0);
      ctx.moveTo(-r * 0.4, 0);
      ctx.lineTo(r * 0.1, -r * 0.3);
      ctx.moveTo(-r * 0.4, 0);
      ctx.lineTo(r * 0.1, r * 0.3);
      break;
    case 'plant':
      ctx.rect(-r * 0.6, -r * 1.15, r * 0.3, r * 0.45);
      ctx.rect(r * 0.2, -r * 1.05, r * 0.3, r * 0.35);
      ctx.moveTo(-r * 0.6, r * 0.2);
      ctx.lineTo(r * 0.6, r * 0.2);
      break;
    case 'hydro':
      for (let i = 0; i < 3; i++) {
        const y = -r * 0.3 + i * r * 0.3;
        ctx.moveTo(-r * 0.6, y);
        ctx.quadraticCurveTo(-r * 0.3, y - r * 0.15, 0, y);
        ctx.quadraticCurveTo(r * 0.3, y + r * 0.15, r * 0.6, y);
      }
      break;
    case 'solar':
      ctx.moveTo(-r * 0.8, 0);
      ctx.lineTo(r * 0.8, 0);
      ctx.moveTo(-r * 0.2, -r * 0.6);
      ctx.lineTo(-r * 0.4, r * 0.6);
      ctx.moveTo(r * 0.4, -r * 0.6);
      ctx.lineTo(r * 0.2, r * 0.6);
      break;
    case 'wind':
      for (let i = 0; i < 3; i++) {
        const a = phase * 2.2 + (i * Math.PI * 2) / 3;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8);
      }
      break;
    case 'battery':
      ctx.rect(-r * 0.25, -r * 1.2, r * 0.5, r * 0.2);
      break;
    case 'genset':
      ctx.arc(-r * 0.35, 0, r * 0.3, 0, Math.PI * 2);
      ctx.moveTo(r * 0.15, -r * 0.3);
      ctx.lineTo(r * 0.65, -r * 0.3);
      ctx.moveTo(r * 0.15, r * 0.3);
      ctx.lineTo(r * 0.65, r * 0.3);
      break;
    case 'substation':
      ctx.moveTo(-r * 0.35, r * 0.25);
      ctx.lineTo(r * 0.35, r * 0.25);
      ctx.moveTo(0, -r * 0.35);
      ctx.lineTo(0, r * 0.25);
      break;
    case 'scada':
      ctx.rect(-r * 0.5, -r * 0.35, r, r * 0.6);
      ctx.moveTo(-r * 0.3, r * 0.45);
      ctx.lineTo(r * 0.3, r * 0.45);
      break;
    case 'server':
      for (let i = 0; i < 4; i++) {
        const y = -r * 0.65 + i * r * 0.42;
        ctx.moveTo(-r * 0.45, y);
        ctx.lineTo(r * 0.45, y);
      }
      break;
    case 'chiller':
      for (let i = 0; i < 6; i++) {
        const a = (i * Math.PI) / 3;
        ctx.moveTo(0, 0);
        ctx.lineTo(Math.cos(a) * r * 0.65, Math.sin(a) * r * 0.65);
      }
      break;
    case 'storage':
      ctx.ellipse(0, -r * 0.45, r * 0.6, r * 0.18, 0, 0, Math.PI * 2);
      ctx.moveTo(-r * 0.6, 0.05 * r);
      ctx.ellipse(0, 0.05 * r, r * 0.6, r * 0.18, 0, Math.PI, 0, true);
      break;
    case 'ca':
    case 'rootca':
      ctx.arc(0, -r * 0.1, r * 0.25, 0, Math.PI * 2);
      ctx.moveTo(0, r * 0.15);
      ctx.lineTo(0, r * 0.55);
      if (shape === 'rootca') {
        ctx.moveTo(-r * 0.15, r * 0.4);
        ctx.lineTo(r * 0.15, r * 0.4);
      }
      break;
    case 'timesrv': {
      const a = phase * 0.6;
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * r * 0.7, Math.sin(a) * r * 0.7);
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a / 12) * r * 0.45, Math.sin(a / 12) * r * 0.45);
      break;
    }
    case 'depot':
      ctx.rect(-r * 0.4, -r * 0.05, r * 0.8, r * 0.75);
      break;
    case 'noc':
      ctx.rect(-r * 0.6, -r * 0.4, r * 0.5, r * 0.4);
      ctx.rect(r * 0.1, -r * 0.4, r * 0.5, r * 0.4);
      ctx.moveTo(-r * 0.5, r * 0.3);
      ctx.lineTo(r * 0.5, r * 0.3);
      break;
    case 'pump':
      ctx.arc(0, 0, r * 0.4, 0, Math.PI * 1.5);
      break;
    case 'reservoir':
      ctx.moveTo(-r * 0.6, 0);
      ctx.quadraticCurveTo(-r * 0.3, -r * 0.2, 0, 0);
      ctx.quadraticCurveTo(r * 0.3, r * 0.2, r * 0.6, 0);
      break;
  }
  ctx.stroke();
}
