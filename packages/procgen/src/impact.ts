/**
 * Static impact analysis: how many consumers lose a medium if one link or one
 * node goes away. The scheduler weights incidents by it, so most of a level's
 * trouble lands on single points of failure, where it is felt, instead of on
 * redundant equipment, where nothing happens.
 *
 * "Lose" is judged per medium: a consumer that ends up in a component with no
 * source of that medium (a plant for power, a core exchange or router for
 * data, a pump or reservoir for water) counts as cut off.
 */
import { registry, type ScenarioDef } from '@entropy/engine';

/** [medium, what counts as a source]. Data is checked twice: phone service ends at exchanges, web service at routers. */
const SOURCES: [string, Set<string>][] = [
  ['power', new Set(['plant', 'hydro', 'battery', 'solar', 'wind'])],
  ['data', new Set(['exchange'])],
  ['data', new Set(['toll', 'router', 'ixp'])],
  ['water', new Set(['reservoir', 'pump'])],
];

export interface Impact {
  link: Map<string, number>;
  node: Map<string, number>;
}

export function analyseImpact(def: ScenarioDef): Impact {
  const reg = registry();
  const N = def.nodes.length;
  const index = new Map(def.nodes.map((n, i) => [n.id, i]));
  const consumer = def.nodes.map((n) => !!reg.type(n.type).consumes);
  const linkImpact = new Map<string, number>();
  const nodeImpact = new Map<string, number>();
  for (const [medium, src] of SOURCES) {
    const edges: [number, number, string][] = [];
    for (const l of def.links) {
      const k = reg.links.get(l.kind);
      if (!k || k.medium !== medium) continue;
      const a = index.get(l.a);
      const b = index.get(l.b);
      if (a === undefined || b === undefined) continue;
      edges.push([a, b, l.id ?? '']);
    }
    if (!edges.length) continue;
    const adj: [number, number][][] = Array.from({ length: N }, () => []);
    edges.forEach(([a, b], e) => {
      adj[a]!.push([b, e]);
      adj[b]!.push([a, e]);
    });
    const isSrc = def.nodes.map((n) => src.has(n.type));
    // consumers fed in the intact network: only they can lose anything
    const fed = reach(N, adj, isSrc, -1, -1);
    const baseline = countFed(fed, consumer);
    if (!baseline) continue;
    edges.forEach(([, , id], e) => {
      if (!id) return;
      const lost = baseline - countFed(reach(N, adj, isSrc, e, -1), consumer);
      if (lost > 0) linkImpact.set(id, (linkImpact.get(id) ?? 0) + lost);
    });
    for (let v = 0; v < N; v++) {
      if (!adj[v]!.length) continue;
      let lost = baseline - countFed(reach(N, adj, isSrc, -1, v), consumer);
      if (consumer[v] && fed[v]) lost -= 1; // losing yourself is not a cascade
      if (lost > 0) nodeImpact.set(def.nodes[v]!.id, (nodeImpact.get(def.nodes[v]!.id) ?? 0) + lost);
    }
  }
  return { link: linkImpact, node: nodeImpact };
}

function reach(N: number, adj: [number, number][][], isSrc: boolean[], skipEdge: number, skipNode: number): Uint8Array {
  const seen = new Uint8Array(N);
  const stack: number[] = [];
  for (let i = 0; i < N; i++) {
    if (isSrc[i] && i !== skipNode) {
      seen[i] = 1;
      stack.push(i);
    }
  }
  while (stack.length) {
    const v = stack.pop()!;
    for (const [w, e] of adj[v]!) {
      if (e === skipEdge || w === skipNode || seen[w]) continue;
      seen[w] = 1;
      stack.push(w);
    }
  }
  return seen;
}

function countFed(seen: Uint8Array, consumer: boolean[]): number {
  let k = 0;
  for (let i = 0; i < seen.length; i++) if (seen[i] && consumer[i]) k++;
  return k;
}
