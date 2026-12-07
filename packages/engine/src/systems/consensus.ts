/**
 * Database clusters: majority quorum, leader election, replication lag.
 * A leader keeps writing only while a majority of the configured members are
 * alive, reachable, and agree on time within the lease. Without a majority
 * the cluster serves reads but refuses writes; partitions cannot split-brain.
 */
import type { Sim } from '../sim.ts';
import { approach } from '../math.ts';
import { NONE, Reason, UnitRun } from '../types.ts';
import { unitUp } from './routing.ts';

const LEASE_SKEW = 1.5;

export function consensusSystem(s: Sim): void {
  const dt = s.dt;
  if (!s.has('consensus')) {
    for (const u of s.units) if (u.svc === 'db') u.wq = 1;
    return;
  }
  const comp = s.routing.comp;
  for (const [cid, members] of s.clusters) {
    const n = members.length;
    const quorum = Math.floor(n / 2) + 1;
    let leader = -1;
    for (const m of members) if (s.units[m]!.role === 1) leader = m;
    const up = (m: number): boolean => unitUp(s, m) && s.units[m]!.state === UnitRun.Running;
    const inGroup = (m: number, ref: number): boolean => {
      if (!up(m)) return false;
      const a = s.units[m]!.node;
      const b = s.units[ref]!.node;
      if (comp[a] !== comp[b]) return false;
      if (s.has('time') && Math.abs(s.nodes[a]!.skew - s.nodes[b]!.skew) > LEASE_SKEW) return false;
      return true;
    };
    let leaderOk = false;
    if (leader >= 0 && up(leader)) {
      let c = 0;
      for (const m of members) if (inGroup(m, leader)) c++;
      leaderOk = c >= quorum;
    }
    if (!leaderOk) {
      if (leader >= 0) {
        s.units[leader]!.role = 0;
        s.emit({ type: 'trip', ref: s.units[leader]!.node, text: `cluster ${cid} lost its leader` });
        leader = -1;
      }
      const el = (s.elections[cid] ?? 0) + dt;
      s.elections[cid] = el;
      if (el >= s.params.electionTime || s.tick === 0) {
        // the largest connected majority elects its most up-to-date member
        let best = -1;
        let bestSize = 0;
        for (const m of members) {
          if (!up(m)) continue;
          let c = 0;
          for (const o of members) if (inGroup(o, m)) c++;
          if (c < quorum) continue;
          const cand = s.units[m]!;
          if (best < 0 || c > bestSize || (c === bestSize && cand.lag < s.units[best]!.lag)) {
            best = m;
            bestSize = c;
          }
        }
        if (best >= 0) {
          s.units[best]!.role = 1;
          leader = best;
          leaderOk = true;
          s.elections[cid] = 0;
          if (s.tick > 0) s.emit({ type: 'repaired', ref: s.units[best]!.node, text: `cluster ${cid}: new leader elected` });
        }
      }
    } else s.elections[cid] = 0;

    const electing = !leaderOk && (s.elections[cid] ?? 0) > 0;
    // find something to blame for a lost majority: the first member that is down
    let lossBlame = NONE;
    for (const m of members) {
      if (!up(m)) {
        const node = s.nodes[s.units[m]!.node]!;
        lossBlame = !node.alive && node.blame >= 0 ? node.blame : s.units[m]!.node;
        break;
      }
    }
    for (const m of members) {
      const u = s.units[m]!;
      if (leaderOk && leader >= 0 && (m === leader || inGroup(m, leader))) {
        const lu = s.units[leader]!;
        const util = u.cap > 0 ? u.served / u.cap : 1;
        u.lag = approach(u.lag, m === leader ? 0 : 0.1 + 2 * Math.max(0, util - 0.7), dt, 2);
        u.wq = Math.min(1, s.flows.usefulN[leader] ?? 1) * (lu.deadlock ? 0 : 1);
      } else {
        if (up(m)) u.lag += dt;
        u.wq = 0;
        if (u.blame < 0 || u.reason === Reason.None || u.reason === Reason.NoQuorum || u.reason === Reason.Election) {
          u.blame = electing && lossBlame < 0 ? u.node : lossBlame >= 0 ? lossBlame : u.node;
          u.reason = electing ? Reason.Election : Reason.NoQuorum;
        }
      }
    }
  }
}

export function clusterStatus(s: Sim, cid: string): { members: number; quorum: number; up: number; leader: number; electing: boolean } {
  const members = s.clusters.get(cid) ?? [];
  let up = 0;
  let leader = -1;
  for (const m of members) {
    if (unitUp(s, m) && s.units[m]!.state === UnitRun.Running) up++;
    if (s.units[m]!.role === 1) leader = m;
  }
  return { members: members.length, quorum: Math.floor(members.length / 2) + 1, up, leader, electing: (s.elections[cid] ?? 0) > 0 };
}
