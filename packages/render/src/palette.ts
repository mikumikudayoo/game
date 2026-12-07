/**
 * Colours and status glyphs. Every status colour has a matching shape so the
 * board reads without colour (colour-blind palettes swap hues but keep glyphs).
 */
import type { Domain, Medium } from '@entropy/engine';

export interface Palette {
  bg: string;
  bg2: string;
  grid: string;
  text: string;
  dim: string;
  ok: string;
  warn: string;
  fail: string;
  root: string;
  off: string;
  select: string;
  domain: Record<Domain, string>;
  medium: Record<Medium, string>;
}

export const NEON: Palette = {
  bg: '#05070f',
  bg2: '#0b1024',
  grid: 'rgba(120,150,255,0.07)',
  text: '#e8f1ff',
  dim: '#6c7aa0',
  ok: '#3cffa0',
  warn: '#ffd23f',
  fail: '#ff3860',
  root: '#ff6b2c',
  off: '#3a4366',
  select: '#ffffff',
  domain: {
    telecom: '#3cffa0',
    network: '#2de2e6',
    power: '#ffb000',
    compute: '#ff4fd8',
    trust: '#b388ff',
    distributed: '#ff7aa8',
    water: '#4da3ff',
    ops: '#9fb3c8',
  },
  medium: {
    power: '#ffb000',
    data: '#2de2e6',
    coolant: '#7fe7ff',
    water: '#4da3ff',
  },
};

/** Okabe-Ito based: distinguishable under the common colour-vision deficiencies. */
export const COLORBLIND: Palette = {
  ...NEON,
  ok: '#56b4e9',
  warn: '#f0e442',
  fail: '#d55e00',
  root: '#e69f00',
  domain: {
    telecom: '#56b4e9',
    network: '#009e73',
    power: '#e69f00',
    compute: '#cc79a7',
    trust: '#b9a6ff',
    distributed: '#f0a0c0',
    water: '#0072b2',
    ops: '#9fb3c8',
  },
  medium: {
    power: '#e69f00',
    data: '#56b4e9',
    coolant: '#a0e0ff',
    water: '#0072b2',
  },
};

/** Status glyphs drawn next to impaired things. */
export const GLYPH = {
  warn: '▲',
  fail: '✕',
  root: '◆',
  stale: '?',
  off: '○',
} as const;

const cache = new Map<string, [number, number, number]>();
export function rgb(hex: string): [number, number, number] {
  let v = cache.get(hex);
  if (!v) {
    const h = hex.replace('#', '');
    v = [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
    cache.set(hex, v);
  }
  return v;
}

export function rgba(hex: string, a: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${a.toFixed(3)})`;
}

export function mix(a: string, b: string, t: number): string {
  const A = rgb(a);
  const B = rgb(b);
  const c = (i: number) => Math.round(A[i]! + (B[i]! - A[i]!) * t).toString(16).padStart(2, '0');
  return `#${c(0)}${c(1)}${c(2)}`;
}
