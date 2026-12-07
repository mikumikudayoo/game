/**
 * Deterministic math helpers.
 *
 * The simulation never calls Math.sin/cos/exp/log/pow: their precision is
 * implementation-defined and differs between JavaScript engines, which would
 * break lockstep multiplayer and replay verification. Everything here uses only
 * + - * /, Math.sqrt (correctly rounded by spec), floor, min, max and abs.
 */

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
}

/** Exponential-like approach toward target with time constant tau (seconds), rational approximation. */
export function approach(cur: number, target: number, dt: number, tau: number): number {
  const k = dt / (tau + dt);
  return cur + (target - cur) * k;
}

export function dist(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Smooth periodic curve in [0, 1] with period 1, peak at phase 0.5.
 * Piecewise polynomial stand-in for (1 - cos(2πx)) / 2 with matching value and slope at 0, 0.5, 1.
 */
export function wave01(phase: number): number {
  let x = phase - Math.floor(phase);
  if (x > 0.5) x = 1 - x;
  const t = x * 2;
  return t * t * (3 - 2 * t);
}

/**
 * Daily demand curve for an hour-of-day (0..24). Two humps: morning and evening peak,
 * low at night. Returns roughly 0.45 .. 1.15.
 */
export function dayDemand(hour: number, businessBias: number): number {
  const h = ((hour % 24) + 24) % 24;
  const morning = bump(h, 9.5, 4);
  const evening = bump(h, 19, 4.5);
  const night = 0.45;
  const biz = businessBias;
  return night + 0.55 * (morning * (0.6 + 0.6 * biz) + evening * (1.0 - 0.5 * biz));
}

/** Bump centered at c with half-width w; smooth polynomial, 0 outside. */
export function bump(x: number, c: number, w: number): number {
  const t = clamp01(1 - Math.abs(x - c) / w);
  return t * t * (3 - 2 * t);
}

/** Solar output for hour-of-day: zero at night, peak at noon. */
export function solarCurve(hour: number): number {
  const h = ((hour % 24) + 24) % 24;
  return bump(h, 12.5, 6.5);
}

/** Integer power with non-negative integer exponent. */
export function ipow(x: number, n: number): number {
  let r = 1;
  for (let i = 0; i < n; i++) r *= x;
  return r;
}

/** Quantize for hashing / stable comparisons. */
export const q6 = (v: number): number => Math.round(v * 1e6);

export const fmtPct = (v: number): string => `${Math.round(v * 100)}%`;
