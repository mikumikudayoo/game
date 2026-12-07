/**
 * Small authoring helper for handcrafted scenarios and generators.
 */
import type { EventDef, HintLevel, LinkDef, NodeDef, ObjectiveDef, RegionDef, ScenarioDef, TutorialStep } from '@entropy/engine';

export class ScenarioBuilder {
  readonly def: ScenarioDef;
  private linkSeq = 0;

  constructor(id: string, title: string, opts: Partial<ScenarioDef> = {}) {
    this.def = {
      format: 1, id, title, brief: '', seed: 1, contentVersion: 1, world: { w: 1600, h: 900 }, regions: [],
      nodes: [], links: [], crews: 2, budget: 200, duration: 120, dayLength: 480, startHour: 9,
      mechanics: ['basics'], automation: [], events: [], objectives: [], hints: 'full' as HintLevel,
      ...opts,
    };
  }

  region(id: number, name: string, x: number, y: number, w: number, h: number): this {
    this.def.regions.push({ id, name, x, y, w, h } satisfies RegionDef);
    return this;
  }

  node(id: string, type: string, x: number, y: number, extra: Partial<NodeDef> = {}): this {
    this.def.nodes.push({ id, type, x: Math.round(x), y: Math.round(y), ...extra });
    return this;
  }

  link(a: string, b: string, kind: string, extra: Partial<LinkDef> = {}): string {
    const id = extra.id ?? `${kind}-${a}-${b}${this.def.links.some((l) => l.a === a && l.b === b && l.kind === kind) ? `-${++this.linkSeq}` : ''}`;
    this.def.links.push({ a, b, kind, ...extra, id });
    return id;
  }

  event(e: EventDef): this {
    this.def.events.push(e);
    return this;
  }

  objective(o: ObjectiveDef): this {
    this.def.objectives.push(o);
    return this;
  }

  tutorial(steps: TutorialStep[]): this {
    this.def.tutorial = steps;
    return this;
  }

  mechanics(...m: string[]): this {
    this.def.mechanics = [...new Set([...this.def.mechanics, ...m])];
    return this;
  }

  automation(...a: string[]): this {
    this.def.automation = [...new Set([...this.def.automation, ...a])];
    return this;
  }

  build(): ScenarioDef {
    this.def.events.sort((a, b) => a.t - b.t);
    return this.def;
  }
}
