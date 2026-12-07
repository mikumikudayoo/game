/**
 * Clocks, certificate renewal, integrity scrubs.
 *
 * Game abstraction, not real cryptography: certificates are expiry times,
 * issuing CAs are a validity chain to an offline root, keys "wear out" after a
 * volume of traffic, and clocks must agree within a replay window.
 */
import type { Sim } from '../sim.ts';
import { approach } from '../math.ts';
import { Reason } from '../types.ts';

export function trustSystem(s: Sim): void {
  const dt = s.dt;
  const now = s.time;
  const timeOn = s.has('time');
  for (let i = 0; i < s.nodes.length; i++) {
    const n = s.nodes[i]!;
    const t = s.types[i]!;
    if (timeOn && t.clock) {
      const timeUnit = n.units.find((u) => s.units[u]!.svc === 'time');
      if (timeUnit !== undefined) {
        // stratum-1 server: disciplined by GPS, holds over for a while without it
        const u = s.units[timeUnit]!;
        const gpsOk = u.depQ[0]! >= 0.6 || u.grace[0]! > 0;
        if (gpsOk && n.alive) n.skew = approach(n.skew, 0, dt, 1);
        else n.skew += n.drift * 4 * s.params.driftMult * dt;
        if (!gpsOk) {
          n.blame = i;
          n.reason = Reason.ClockSkew;
        }
      } else if (n.timeQ > 0.5 && n.tsrc >= 0 && n.alive) {
        n.skew = approach(n.skew, s.nodes[n.tsrc]!.skew, dt, 1.5);
      } else {
        n.skew += n.drift * s.params.driftMult * dt;
      }
    }
    if (n.renew > 0) {
      n.renew -= dt;
      if (n.renew <= 0) {
        n.renew = 0;
        const iss = n.issuer >= 0 ? s.nodes[n.issuer]! : null;
        if (!iss || (iss.alive && !iss.revoked && iss.certExp > now)) {
          n.certExp = now + s.params.certLifetime;
          s.emit({ type: 'repaired', ref: i, text: `${n.name} certificate renewed` });
        } else {
          s.emit({ type: 'reject', ref: i, text: `${n.name}: renewal failed, issuing CA unusable` });
        }
      }
    }
    if (n.scrub > 0 && n.alive) {
      n.scrub -= dt;
      if (n.scrub <= 0) {
        n.scrub = 0;
        n.corrupt = 0;
        n.journalFill = 0;
        s.emit({ type: 'repaired', ref: i, text: `${n.name} scrub complete` });
      }
    }
    if (s.has('integrity') && t.builtin?.some((b) => b.svc === 'storage') && n.alive) {
      n.corrupt += dt * 0.0012 * s.params.hazardMult;
      // A full array has room to read existing blocks but cannot journal new writes.
      // Maintenance compacts old block versions. At rated traffic the journal lasts 90 s.
      for (const id of n.units) {
        const u = s.units[id]!;
        if (u.svc === 'storage' && u.capBase > 0) {
          n.journalFill = Math.min(1, n.journalFill + dt * u.served / (90 * u.capBase));
        }
      }
    }
  }
}
