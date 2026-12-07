/**
 * The reference manual. Hand-written sections explain how to play; the
 * equipment and mechanic pages are generated from the engine registry, so
 * they always match what the simulation actually does.
 */
import { registry, REASON_LABEL, MODIFIERS } from '@entropy/engine';
import { h, clear } from './dom.ts';

interface Section {
  id: string;
  title: string;
  body: () => HTMLElement[];
}

const DOMAIN_COLOR: Record<string, string> = {
  telecom: '#3cffa0', network: '#2de2e6', power: '#ffb000', compute: '#ff4fd8', trust: '#b388ff',
  distributed: '#ff7aa8', water: '#4da3ff', ops: '#9fb3c8',
};

const p = (t: string) => h('p', null, t);
const li = (t: string) => h('li', null, t);

const SECTIONS: Section[] = [
  {
    id: 'play',
    title: 'How to play',
    body: () => [
      h('h2', null, 'How to play'),
      p('You run the infrastructure of a city during a bad shift. Things break on their own: cables get cut, plants trip, servers overheat, certificates expire. Your job is to find what actually broke and fix that, before public trust runs out.'),
      h('h3', null, 'Touch'),
      h('ul', null,
        li('Tap anything to select it. Its actions appear in a ring around it, and the inspector explains what is wrong.'),
        li('Drag the empty map to pan. Pinch to zoom. Zooming in shows more detail: service instances, meters, link loads.'),
        li('Drag a crew marker onto damaged equipment to dispatch that crew.'),
        li('On a phone, tap Goals to see the shift objectives. Tap the crosshairs beside a named goal to locate it.'),
        li('Hold on anything to see what it is connected to and what it is waiting on.'),
        li('Double tap to zoom in on a spot. Arrows on the screen edge point at incidents you cannot see; tap one to fly there.'),
      ),
      h('h3', null, 'Keyboard and mouse'),
      h('ul', null,
        li('Space pauses. Comma and period change speed. Tab jumps to the next incident.'),
        li('R jumps to the root cause of the selection. Keys 1 to 6 run the selection\'s actions.'),
        li('WASD or the arrow keys pan, + and − zoom, F shows the whole map, M mutes, Esc deselects or opens the menu.'),
        li('Right click works like hold.'),
      ),
    ],
  },
  {
    id: 'help',
    title: 'Help and hints',
    body: () => [
      h('h2', null, 'Help and hints'),
      p('The game does not explain itself unless you ask. Help is optional, and the board can point you at a problem.'),
      h('ul', null,
        li('Select something and press ? or H, or the ? beside its name, to open its help. Press again to close it.'),
        li('Some words and status labels are buttons. Tap one to read a short explanation.'),
        li('If you wait without acting on a problem, the board points at it: a light runs from the symptom back to the root cause, then a ring closes on the root cause. Select the root cause and wait, and its suggested action pulses.'),
        li('The Diagnosis hints setting in Settings controls this. Level default follows the level. Show root causes gives the light, ring and pulse. Only for the selection rings the broken thing, never its cause. Off turns it off. Pausing never triggers it.'),
        li('A small white star marks a part you have not met yet. Select it, or finish the shift, and the star goes away.'),
        li('In early levels and introduction levels, a lost shift offers Rewind 15 s (key R) and Restart (key Enter). Rewind puts the shift back about 15 seconds and pauses it.'),
        li('Modes unlock as the campaign introduces their systems. A locked mode tells you which campaign level to win first.'),
      ),
    ],
  },
  {
    id: 'board',
    title: 'Reading the board',
    body: () => [
      h('h2', null, 'Reading the board'),
      p('Colour tells you the domain when things are fine and the severity when they are not. Every status also has a shape, so the board reads without colour.'),
      h('ul', null,
        li('Glowing in its domain colour: working normally.'),
        li('▲ Yellow: degraded. It still works, but worse, or it is about to fail.'),
        li('✕ Red with an expanding ring: failed.'),
        li('◆ Orange rotating brackets: a root cause. Fixing it should clear the symptoms that point at it.'),
        li('○ Dim: switched off. ? Grey: no telemetry, so you cannot see its state.'),
      ),
      p('Districts and hospitals have a ring showing how well they are served. Generators show their output on an arc; batteries show their charge. Particles moving along a line show traffic or power flow: faster and brighter means busier, yellow or red means near or over capacity.'),
      p('When you select something broken, an orange dashed trail leads from it to whatever caused it. Follow the trail to the ◆.'),
    ],
  },
  {
    id: 'causes',
    title: 'Root causes and chains',
    body: () => [
      h('h2', null, 'Root causes and chain repairs'),
      p('Most of what turns red is a symptom. A district loses phone service because its exchange lost power because the substation tripped because a line overloaded. Every impaired thing records what it is waiting on, and the game follows those links to a root.'),
      p('Fixing a root resolves every symptom downstream of it. Resolving several incidents with one fix is a chain repair: it scores a combo and raises your diagnostic accuracy. Fixing a symptom directly (rebooting a server that only lacks power) usually does nothing, and it counts against accuracy.'),
      p('Some causes hide for a while. Resolvers cache answers, auth caches tokens, time servers hold over without GPS, and UPS batteries carry equipment for a few seconds. The root can fail well before anything downstream notices. Grace periods are shown in the inspector.'),
      h('h3', null, 'Incident labels'),
      h('ul', null, ...Object.values(REASON_LABEL).filter((v) => v !== 'nominal').map((v) => li(v))),
    ],
  },
  {
    id: 'crews',
    title: 'Crews and commands',
    body: () => [
      h('h2', null, 'Crews and remote commands'),
      p('Physical damage needs a crew: cut cables, failed hardware, empty fuel tanks, tripped equipment without remote control. Crews drive from their depot, work on site, then drive back. They are your scarcest resource, so send them to roots, not symptoms.'),
      p('Remote commands are instant to issue: reboot, reset a breaker, start a generator, restart a process, renew a certificate, rotate keys. They need a working management path. Grid equipment needs SCADA; everything else needs telemetry from the NOC. When the path is down, the action asks for a crew instead.'),
      p('Some actions are mitigations rather than fixes: lowering a district\'s shedding priority, throttling a service, switching a queue to LIFO, opening a breaker. They buy time and keep cascades from spreading.'),
    ],
  },
  {
    id: 'trust',
    title: 'Trust and scoring',
    body: () => [
      h('h2', null, 'Trust, objectives and score'),
      p('Public trust falls while people are badly served and recovers slowly when service is above 90%. If it reaches zero, the shift is over. Hospitals and other priority sites weigh more.'),
      p('Meet every primary objective and keep public trust above zero to win a campaign shift. Optional objectives track additional targets. The score breakdown shows which parts of your performance earned points.'),
      h('ul', null,
        li('Service uptime: weighted share of demand served over the shift.'),
        li('Fast recovery: shorter average time to resolve incidents.'),
        li('Diagnostic accuracy: share of fixes aimed at root causes.'),
        li('Resource efficiency: budget and crew trips you did not need.'),
        li('Failures prevented: warnings you fixed before they became failures.'),
        li('Chain repairs: combos from fixing roots with many symptoms.'),
        li('Perfect recovery: win with no outages and no failures.'),
        li('Priority breaches: time hospitals and other priority sites spent badly served (subtracted).'),
      ),
      p('Modifiers multiply the final score. Practice modifiers make a run unranked.'),
    ],
  },
  {
    id: 'equipment',
    title: 'Equipment',
    body: () => {
      const reg = registry();
      const out: HTMLElement[] = [h('h2', null, 'Equipment')];
      for (const t of reg.types.values()) {
        out.push(h('div', { class: 'entry' },
          h('span', { class: 'sw', style: `background:${DOMAIN_COLOR[t.domain] ?? '#fff'}` }),
          h('div', null, h('b', null, t.name), h('div', null, t.desc), h('small', { class: 'note' }, `Domain: ${t.domain}${t.physical ? ' · physical: crews can repair it' : ''}${t.power ? ` · draws ${t.power.demand} MW` : ''}${t.power?.ups ? ` · ${t.power.ups}s UPS` : ''}`)),
        ));
      }
      out.push(h('h2', null, 'Connections'));
      for (const k of reg.links.values()) {
        out.push(h('div', { class: 'entry' }, h('span', { class: 'sw', style: `background:${k.medium === 'power' ? '#ffb000' : k.medium === 'data' ? '#2de2e6' : '#7fe7ff'}` }),
          h('div', null, h('b', null, k.name), h('div', null, `Carries ${k.medium}. Capacity ${k.cap}.${k.physical ? ' Can be cut and repaired.' : ' Wireless: cannot be cut, but can fade.'}`))));
      }
      return out;
    },
  },
  {
    id: 'systems',
    title: 'Systems',
    body: () => {
      const reg = registry();
      const out: HTMLElement[] = [h('h2', null, 'Systems'), p('Levels introduce these one or two at a time. The registry is extensible: new domains such as water already plug into the same dependency graph.')];
      for (const m of reg.mechanics.values()) {
        out.push(h('div', { class: 'entry' }, h('span', { class: 'sw', style: `background:${DOMAIN_COLOR[m.domain] ?? '#fff'}` }), h('div', null, h('b', null, m.name), h('div', null, m.summary))));
      }
      out.push(h('h2', null, 'Services'));
      for (const s of reg.services.values()) {
        const deps = s.deps.map((d) => reg.service(d.svc).name).join(', ');
        out.push(h('div', { class: 'entry' }, h('span', { class: 'sw', style: `background:${s.color}` }), h('div', null, h('b', null, s.name), h('div', null, `${s.kind === 'request' ? 'Request/response' : 'Circuit'} service.${deps ? ` Depends on: ${deps}.` : ''}${s.secure ? ' Needs a valid certificate.' : ''}`))));
      }
      return out;
    },
  },
  {
    id: 'modifiers',
    title: 'Modifiers',
    body: () => [
      h('h2', null, 'Modifiers'),
      p('Modifiers change the rules of a run. They stack; some pairs are incompatible, and the game warns you when a combination looks infeasible. Leaderboards keep a separate table for each modifier set.'),
      ...MODIFIERS.map((m) => h('div', { class: 'entry' }, h('span', { class: 'sw', style: `background:${m.ranked ? '#ff6b2c' : '#6c7aa0'}` }),
        h('div', null, h('b', null, `${m.name} `), h('small', { class: 'note' }, `score ×${m.mult}${m.ranked ? '' : ' · practice'}`), h('div', null, m.desc)))),
    ],
  },
  {
    id: 'realism',
    title: 'What is simulated',
    body: () => [
      h('h2', null, 'What is simulated, and what is not'),
      p('Everything here is fictional and simplified. The city, its equipment and its failures are generated by a game simulation. Nothing in the game connects to real networks or systems, and nothing you do in it works on a real one.'),
      p('The systems borrow real ideas so that the cause-and-effect feels right: power flows split across parallel lines, generation has to match demand, queues build up under load, caches go cold, databases need a quorum to elect a leader, certificates expire and chain to a root, clocks drift without a time source.'),
      p('The security mechanics are abstractions. A "certificate" is an expiry time and a link to its issuer. A "key" is a counter that wears out with traffic. "Replay protection" is a check that two clocks agree within a window. There is no real cryptography, no exploit, and no technique here that applies to real systems.'),
      p('Numbers are tuned for play, not measured from real infrastructure.'),
    ],
  },
];

export function manualScreen(onBack: () => void, start = 'play'): HTMLElement {
  const nav = h('nav', { class: 'panel', role: 'tablist', 'aria-label': 'Manual sections' });
  const article = h('article', { class: 'panel', role: 'tabpanel' });
  const buttons: HTMLButtonElement[] = [];
  const show = (id: string) => {
    const s = SECTIONS.find((x) => x.id === id) ?? SECTIONS[0]!;
    clear(article);
    article.append(...s.body());
    for (const b of buttons) b.setAttribute('aria-selected', b.dataset.id === s.id ? 'true' : 'false');
    article.scrollTop = 0;
  };
  for (const s of SECTIONS) {
    const b = h('button', { role: 'tab', onclick: () => show(s.id) }, s.title);
    b.dataset.id = s.id;
    buttons.push(b);
    nav.append(b);
  }
  show(start);
  return h('div', { class: 'screen opaque' },
    h('div', { class: 'screen-head' }, h('button', { class: 'btn', onclick: onBack }, '← Back'), h('h1', null, 'Reference manual')),
    h('div', { class: 'manual' }, nav, article),
  );
}
