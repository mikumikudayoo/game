/**
 * Synthesised audio. Every sound is generated with WebAudio oscillators and
 * noise: no sample files, so the game stays small and works offline.
 *
 * Buses: sfx (repairs, dispatches), alerts (incidents, trips), ambience (a
 * drone that tracks how stressed the system is) and ui (clicks). Each has an
 * independent volume; master scales everything.
 */
export interface Volumes {
  master: number;
  sfx: number;
  alerts: number;
  ambience: number;
  ui: number;
}

type Bus = 'sfx' | 'alerts' | 'ambience' | 'ui';

export class Audio {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private buses = new Map<Bus, GainNode>();
  private noise!: AudioBuffer;
  private drone: { osc: OscillatorNode[]; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private last = new Map<string, number>();
  private vol: Volumes = { master: 0.8, sfx: 0.8, alerts: 0.7, ambience: 0.35, ui: 0.5 };
  private muted = false;
  soundPack = 'radio';

  /** Must be called from a user gesture (browser autoplay rules). */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    comp.connect(ctx.destination);
    this.master = ctx.createGain();
    this.master.connect(comp);
    for (const b of ['sfx', 'alerts', 'ambience', 'ui'] as Bus[]) {
      const g = ctx.createGain();
      g.connect(this.master);
      this.buses.set(b, g);
    }
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.apply();
  }

  setVolumes(v: Volumes): void {
    this.vol = { ...v };
    this.apply();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.apply();
  }

  private apply(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.muted ? 0 : this.vol.master, t, 0.05);
    for (const [b, g] of this.buses) g.gain.setTargetAtTime(this.vol[b], t, 0.05);
  }

  private ok(key: string, gapMs: number): boolean {
    if (!this.ctx || this.muted) return false;
    const now = performance.now();
    if ((this.last.get(key) ?? 0) + gapMs > now) return false;
    this.last.set(key, now);
    return true;
  }

  private tone(bus: Bus, type: OscillatorType, f0: number, f1: number, dur: number, gain: number, delay = 0, attack = 0.005): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    const glass = this.soundPack === 'glass' && bus === 'sfx';
    o.type = glass ? 'sine' : type;
    if (glass) { f0 *= 1.5; f1 *= 1.5; dur *= 1.35; }
    o.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g);
    g.connect(this.buses.get(bus)!);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private hiss(bus: Bus, dur: number, gain: number, freq: number, q = 1, delay = 0): void {
    const ctx = this.ctx!;
    const t = ctx.currentTime + delay;
    const s = ctx.createBufferSource();
    s.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(this.buses.get(bus)!);
    s.start(t);
    s.stop(t + dur + 0.05);
  }

  click(): void {
    if (!this.ok('click', 40)) return;
    this.tone('ui', 'triangle', 1800, 1200, 0.04, 0.12);
  }

  select(): void {
    if (!this.ok('select', 50)) return;
    this.tone('ui', 'sine', 660, 880, 0.07, 0.14);
  }

  dispatch(): void {
    if (!this.ok('dispatch', 80)) return;
    this.tone('sfx', 'square', 440, 440, 0.06, 0.06);
    this.tone('sfx', 'square', 660, 660, 0.08, 0.06, 0.07);
  }

  command(): void {
    if (!this.ok('command', 80)) return;
    this.tone('sfx', 'sawtooth', 300, 900, 0.12, 0.05);
  }

  reject(): void {
    if (!this.ok('reject', 200)) return;
    this.tone('ui', 'square', 160, 140, 0.16, 0.08);
    this.tone('ui', 'square', 120, 110, 0.16, 0.08, 0.1);
  }

  incident(sev: number): void {
    if (!this.ok(`incident${sev}`, sev >= 2 ? 350 : 600)) return;
    if (sev >= 2) {
      this.tone('alerts', 'square', 880, 880, 0.09, 0.09);
      this.tone('alerts', 'square', 622, 622, 0.14, 0.09, 0.11);
    } else {
      this.tone('alerts', 'triangle', 740, 700, 0.12, 0.1);
    }
  }

  trip(): void {
    if (!this.ok('trip', 250)) return;
    this.tone('alerts', 'sine', 120, 40, 0.4, 0.4);
    this.hiss('alerts', 0.25, 0.25, 900, 0.7);
  }

  repaired(): void {
    if (!this.ok('repaired', 120)) return;
    this.tone('sfx', 'sine', 523, 523, 0.12, 0.16);
    this.tone('sfx', 'sine', 784, 784, 0.2, 0.16, 0.08);
  }

  /** Rising arpeggio, longer for bigger chains. */
  combo(n: number): void {
    if (!this.ok('combo', 150)) return;
    const scale = [523, 659, 784, 1047, 1319, 1568, 2093];
    const k = Math.min(scale.length, 2 + n);
    for (let i = 0; i < k; i++) this.tone('sfx', 'triangle', scale[i]!, scale[i]!, 0.16, 0.13, i * 0.06);
  }

  forecast(): void {
    if (!this.ok('forecast', 500)) return;
    for (let i = 0; i < 3; i++) this.tone('alerts', 'sine', 1175, 1175, 0.07, 0.07, i * 0.12);
  }

  event(): void {
    if (!this.ok('event', 400)) return;
    this.tone('alerts', 'sawtooth', 220, 110, 0.5, 0.08);
    this.hiss('alerts', 0.5, 0.08, 400, 0.5);
  }

  won(): void {
    if (!this.ctx) return;
    const ch = [523, 659, 784, 1047];
    ch.forEach((f, i) => this.tone('sfx', 'triangle', f, f, 0.9, 0.14, i * 0.09, 0.02));
  }

  lost(): void {
    if (!this.ctx) return;
    [440, 415, 392, 330].forEach((f, i) => this.tone('sfx', 'sawtooth', f, f * 0.98, 0.5, 0.07, i * 0.22, 0.02));
  }

  capsule(rarity: number): void {
    if (!this.ctx) return;
    this.hiss('sfx', 0.5, 0.1, 2000, 0.4);
    const base = [523, 587, 659, 784][rarity] ?? 523;
    for (let i = 0; i < 3 + rarity; i++) this.tone('sfx', 'triangle', base * (1 + i * 0.25), base * (1 + i * 0.25), 0.25, 0.12, 0.45 + i * 0.07);
  }

  /** Continuous drone. stress 0..1 opens the filter and detunes the voices. */
  ambience(stress: number, on: boolean): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    if (!on) {
      if (this.drone) {
        this.drone.gain.gain.setTargetAtTime(0, ctx.currentTime, 0.4);
        const d = this.drone;
        this.drone = null;
        setTimeout(() => d.osc.forEach((o) => o.stop()), 1500);
      }
      return;
    }
    if (!this.drone) {
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 300;
      filter.Q.value = 6;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      filter.connect(gain);
      gain.connect(this.buses.get('ambience')!);
      const osc = [55, 82.5, 110.3].map((f, i) => {
        const o = ctx.createOscillator();
        o.type = i === 0 ? 'sawtooth' : 'triangle';
        o.frequency.value = f;
        o.connect(filter);
        o.start();
        return o;
      });
      this.drone = { osc, filter, gain };
      gain.gain.setTargetAtTime(0.12, ctx.currentTime, 1.2);
    }
    const t = ctx.currentTime;
    const s = Math.max(0, Math.min(1, stress));
    this.drone.filter.frequency.setTargetAtTime(220 + s * 1400, t, 0.8);
    this.drone.osc[2]!.detune.setTargetAtTime(s * 35, t, 0.8);
    this.drone.gain.gain.setTargetAtTime(0.08 + s * 0.12, t, 0.8);
  }
}

export const audio = new Audio();
