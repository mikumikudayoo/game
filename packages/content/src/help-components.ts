/**
 * Help text for node types and link kinds. See help.ts for the schema and
 * the rules: lines tagged with a mechanic only show once it is introduced.
 *
 * Titles in `readings` match the labels the inspector shows. Everything here
 * was written against the engine systems; keep it in step when they change.
 */
import type { ComponentHelp, HelpItem } from './help.ts';

const CONDITION: HelpItem = { title: 'Condition', text: 'Physical health. Below 90% it is damaged; at zero it has failed and needs a crew.' };
const TRAFFIC: HelpItem = { title: 'Traffic', text: 'Packets or calls passing through against what it can forward. Above 100% it drops traffic; above 85% is a warning.' };
const TELEMETRY: HelpItem = { title: 'Telemetry', text: 'Live means the NOC can see it. Stale means you see its last known state, and remote commands may not reach it.', mechanic: 'monitoring' };
const WEAR: HelpItem = { title: 'Wear', text: 'Accumulated stress. The higher it is, the more likely a random hardware failure. A repair resets most of it.', mechanic: 'wear' };
const POWER: HelpItem = { title: 'Power', text: 'Share of its electricity demand being met. Below about 85% it stops working unless a battery carries it.', mechanic: 'power' };
const UPS: HelpItem = { title: 'UPS', text: 'Seconds of battery left while the grid is down. It recharges once power returns.', mechanic: 'backup' };
const TEMP: HelpItem = { title: 'Temperature', text: 'Heat against the shutdown point. Above 85% is critical; at the limit it shuts down until it cools.', mechanic: 'cooling' };
const REPAIR: HelpItem = { title: 'Repair', text: 'Send a crew. Physical damage always needs someone on site, and travel time counts.' };
const REBOOT: HelpItem = { title: 'Reboot', text: 'Clears a stuck state remotely. It is down until it finishes starting.' };
const CREW_ONLY: HelpItem = { title: 'No remote path', text: 'When the NOC cannot see it, remote commands become crew jobs.', mechanic: 'monitoring' };
const HW: HelpItem = { title: 'Hardware failure', text: 'Damage from an event or a random failure. It stops working until a crew repairs it.' };
const NOPOWER: HelpItem = { title: 'No power', text: 'Without grid power or a working battery it stops. Follow the supply upstream to find the break.', mechanic: 'power' };
const WEARFAIL: HelpItem = { title: 'Worn out', text: 'Heavy wear makes random failures far more likely. Repair before it fails, not after.', mechanic: 'wear' };

/** Rows a generator shows. */
const GEN_READINGS: HelpItem[] = [
  { title: 'State', text: 'Off, starting, running or tripped. Only running generators supply the grid.' },
  { title: 'Output', text: 'Megawatts now against its capacity. Generators ramp toward demand at a limited rate.' },
  { title: 'Frequency', text: 'Grid balance. Near 50 Hz is healthy; below 49.5 Hz supply is falling short of demand.', mechanic: 'power' },
];

export const COMPONENT_HELP: Record<string, ComponentHelp> = {
  district: {
    purpose: 'Homes and businesses that use the network. How well they are served is what you are scored on.',
    thinking: 'A district is only a symptom. Find what it consumes, then follow each service back to the first thing that is broken.',
    readings: [
      { title: 'Served', text: 'Overall share of demand met. Below 80% is a warning, below 50% counts as an outage.' },
      { title: 'Phone calls', text: 'Quality of phone service reaching this district.' },
      { title: 'Web access', text: 'Quality of web service. Low while phone calls are fine points at web or name resolution, not the line.', mechanic: 'web' },
      { title: 'Emergency alerts', text: 'Only wanted during a storm. Low means no broadcast tower reaches it.', mechanic: 'broadcast' },
      { title: 'Shedding priority', text: 'Low loses power first in a shortage. Critical is kept until last.', mechanic: 'shedding' },
      { title: 'Power', text: 'Share of its electricity demand met.', mechanic: 'power' },
    ],
    faults: [
      { title: 'No service', text: 'A district has no hardware of its own to fail. Every outage here comes from something it depends on.' },
      { title: 'Falling trust', text: 'Districts left unhappy drain public trust, which can end the level.' },
      { title: 'Shed for power', text: 'A shortage can cut it off on purpose, lowest priority first.', mechanic: 'shedding' },
    ],
    recovery: [
      { title: 'Fix the cause', text: 'Open the status reason and follow it to the root. Repairs elsewhere restore the district.' },
      { title: 'Change priority', text: 'Mark it low so scarce power goes to places that matter more.', mechanic: 'shedding' },
    ],
  },

  hospital: {
    purpose: 'A critical consumer. Its service counts several times more than a district.',
    thinking: 'When resources run short, decide who loses first. Protect the places where an outage costs the most.',
    readings: [
      { title: 'Served', text: 'Share of demand met. Below 70% counts as a priority breach, which is tracked separately.' },
      { title: 'Phone calls', text: 'Quality of phone service reaching it.' },
      { title: 'Shedding priority', text: 'Critical hospitals are cut last in a power shortage.', mechanic: 'shedding' },
      { title: 'UPS', text: 'Seconds of its own battery left. A long outage still empties it.', mechanic: 'backup' },
    ],
    faults: [
      { title: 'Priority breach', text: 'Time spent below 70% served is counted against you, on top of ordinary outage time.' },
      { title: 'Cut off', text: 'Like any consumer it fails only because something upstream failed.' },
    ],
    recovery: [
      { title: 'Restore its feed first', text: 'When several things are broken, fix the path serving the hospital before the districts.' },
      { title: 'Keep it critical', text: 'Raise its priority so shedding spares it.', mechanic: 'shedding' },
    ],
  },

  exchange: {
    purpose: 'Switches telephone calls between the districts wired to it.',
    thinking: 'When several districts go quiet at once, check what they share before checking each one.',
    readings: [TRAFFIC, CONDITION],
    faults: [
      HW,
      { title: 'Overload', text: 'More traffic than it can forward. Service degrades for everyone behind it, not just one district.' },
      { title: 'Cut off from the toll switch', text: 'Local calls still work but calls to other areas fail.', mechanic: 'trunks' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Spread the load', text: 'Add a second route or exchange so one box does not carry every call.' }],
  },

  toll: {
    purpose: 'Long-distance switch. Exchanges need it for calls that leave their own area.',
    thinking: 'A partial failure points at a shared dependency. Local calls fine and long-distance calls dead means look at the trunk path.',
    readings: [TRAFFIC, CONDITION],
    faults: [HW, { title: 'Trunk calls fail', text: 'Calls between areas fail while calls within one exchange keep working.' }, NOPOWER],
    recovery: [REPAIR, REBOOT, { title: 'Check the links', text: 'A cut line to the toll switch looks the same as a dead switch. Confirm which before dispatching.' }],
  },

  tower: {
    purpose: 'Radio access for every district in range. It needs a backhaul link to the rest of the network.',
    thinking: 'Radio service depends on both the air and the wire behind it. A healthy tower with a dead backhaul serves nobody.',
    readings: [TRAFFIC, CONDITION],
    faults: [
      HW,
      { title: 'Backhaul lost', text: 'The tower is fine but its data link is cut or down, so districts it covers lose service.' },
      { title: 'Congestion', text: 'When a neighbouring tower fails its districts move here until this one fills up too.' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Restore the backhaul', text: 'Repair or reroute the link behind it first; the tower itself may be healthy.' }],
  },

  satgs: {
    purpose: 'Satellite uplink between distant stations. Also the GPS time reference for time servers.',
    thinking: 'A slow path is better than none, but it has limits. Know which traffic can tolerate the delay.',
    readings: [TRAFFIC, CONDITION],
    faults: [
      HW,
      { title: 'Weak link', text: 'The satellite hop has low capacity and a long delay, so it congests easily.' },
      { title: 'Signal lost', text: 'A solar flare or GPS outage blanks the signal until it passes. Nothing on the ground is broken.', mechanic: 'time' },
      NOPOWER,
    ],
    recovery: [
      REPAIR,
      REBOOT,
      { title: 'Wait it out', text: 'If the cause is space weather, repairs do nothing. Time servers keep time for a while, then drift.', mechanic: 'time' },
    ],
  },

  broadcast: {
    purpose: 'Sends emergency alerts by radio to every district in range.',
    thinking: 'It only repeats what it receives. When alerts stop, check the feed behind it as well as the tower.',
    dependsOn: [{ title: 'Alert feed', text: 'Airs the feed made by an operations center, reaching it over the data network. It keeps airing for a few seconds after the feed drops.' }],
    readings: [CONDITION],
    faults: [
      HW,
      { title: 'No feed', text: 'The tower works but nothing reaches it from the operations center.' },
      NOPOWER,
      { title: 'Clock drift', text: 'Simulcast needs accurate time. A drifting clock degrades the broadcast.', mechanic: 'time' },
    ],
    recovery: [REPAIR, REBOOT, { title: 'Trace the feed', text: 'Fix the operations center or the path to it.' }],
  },

  eoc: {
    purpose: 'Produces the alert feed that broadcast towers air.',
    thinking: 'A source with no visible consumers is easy to forget. Check it when alerts fail during a storm.',
    readings: [CONDITION],
    faults: [HW, { title: 'Feed stops', text: 'Broadcast towers go silent, though they may show no fault themselves.' }, NOPOWER],
    recovery: [REPAIR, REBOOT],
  },

  router: {
    purpose: 'Forwards packets between links. Past its throughput it drops packets.',
    thinking: 'Dropped packets get resent, which adds load. A small overload can snowball, so relieve it early.',
    readings: [TRAFFIC, CONDITION, TELEMETRY, WEAR],
    faults: [
      HW,
      { title: 'Overload', text: 'Over 100% traffic. Packets are dropped, retried, and everything routed through it slows.' },
      { title: 'Single path', text: 'If every route passes through one router, its failure splits the network.' },
      NOPOWER,
      WEARFAIL,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Add a route', text: 'A second path lets traffic move around a failed or full router.' }, CREW_ONLY],
  },

  ixp: {
    purpose: 'Where regional networks interconnect. Very high throughput, so a lot depends on it.',
    thinking: 'Big shared pieces fail rarely and matter hugely. Ask what else would carry the traffic if this went down.',
    readings: [TRAFFIC, CONDITION, TELEMETRY],
    faults: [
      HW,
      { title: 'Single point of failure', text: 'If it is the only link between regions, its loss isolates them all at once.' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Build around it', text: 'A second interconnect or a subsea path gives traffic somewhere else to go.' }],
  },

  dns: {
    purpose: 'Turns names into addresses so clients can find web servers.',
    thinking: 'Healthy servers are useless if nobody can find them. A web outage with working hosts can be a lookup problem.',
    dependsOn: [{ title: 'Root name server', text: 'Asks the root for answers it does not know. It keeps answering from cache for about 40 seconds after the root disappears.' }],
    readings: [CONDITION, TELEMETRY],
    faults: [
      HW,
      { title: 'Lookups fail', text: 'Web access falls even though the web servers are fine, because clients cannot resolve them.' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Use a second resolver', text: 'Clients can fall back to another resolver in reach.' }],
  },

  rootdns: {
    purpose: 'Authoritative source that resolvers ask for answers.',
    thinking: 'Caches hide an outage, then expose it. A failure that stays quiet for a minute can still be the cause.',
    readings: [CONDITION],
    faults: [
      HW,
      { title: 'Delayed failure', text: 'Resolvers keep working from cache at first. Lookups fail only once cached answers run out.' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT],
  },

  webhost: {
    purpose: 'A single machine serving web pages. Simple, and alone.',
    thinking: 'One machine means no spare. Watch how much is asked of it, not only whether it is up.',
    readings: [
      { title: 'Temperature', text: 'Heat against the shutdown point. It works harder, so it runs hotter. At the limit it shuts down.', mechanic: 'cooling' },
      CONDITION,
    ],
    faults: [
      HW,
      { title: 'Overload', text: 'More requests than it can answer. Requests time out and the service bar drops.' },
      { title: 'Overheating', text: 'Without cooling it throttles, then shuts down, then restarts itself once cool.', mechanic: 'cooling' },
      NOPOWER,
    ],
    recovery: [
      REPAIR,
      REBOOT,
      { title: 'Throttle requests', text: 'Admit fewer requests so the rest are answered in time.', mechanic: 'queues' },
      { title: 'Change queue order', text: 'Newest-first answers fresh requests when the line is long; oldest-first is fairer.', mechanic: 'queues' },
    ],
  },

  lb: {
    purpose: 'Spreads web traffic across the application servers behind it, based on health checks.',
    thinking: 'Health checks lag behind reality. A server can be broken for a few seconds before the balancer notices.',
    readings: [CONDITION],
    faults: [
      HW,
      { title: 'Lagging checks', text: 'Checks refresh only every few seconds, so traffic keeps going to a failed server for a moment.' },
      { title: 'Single entry point', text: 'Every request passes through it, so its failure takes all backends offline together.' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Throttle requests', text: 'Limit how many requests it admits while backends recover.', mechanic: 'queues' }],
  },

  plant: {
    purpose: 'Large, slow generator. The backbone of the grid.',
    thinking: 'Supply must match demand all the time. A big source ramps slowly, so plan for the gap before it catches up.',
    readings: GEN_READINGS,
    faults: [
      HW,
      { title: 'Slow ramp', text: 'It climbs gradually. A sudden jump in demand is met late, so frequency dips.' },
      { title: 'Tripped', text: 'A shortage that lasts too long trips every generator in the island, and the grid goes dark.', mechanic: 'shedding' },
      { title: 'Cannot self-start', text: 'It needs grid power to restart, so a dead grid cannot be revived by plants alone.', mechanic: 'blackstart' },
    ],
    recovery: [
      { title: 'Start', text: 'Restart it after a trip or repair. Remote if SCADA reaches it; otherwise send a crew.' },
      REPAIR,
      { title: 'Shed load first', text: 'Cut low-priority consumers during a shortage so the plant does not trip.', mechanic: 'shedding' },
      { title: 'Black start', text: 'Energise the dead grid from a hydro station or battery, then bring plants back in.', mechanic: 'blackstart' },
    ],
  },

  hydro: {
    purpose: 'Fast-ramping generator that can start a dead grid by itself.',
    thinking: 'When everything is dark, order matters. Restart the parts that can start alone, then bring the rest up from them.',
    readings: GEN_READINGS,
    faults: [
      HW,
      { title: 'Tripped', text: 'Trips with the rest of the island if a shortage lasts too long.', mechanic: 'shedding' },
      { title: 'Limited size', text: 'It is much smaller than a plant, so it cannot carry the whole grid on its own.' },
    ],
    recovery: [
      { title: 'Start', text: 'Restart after a trip. Remote if SCADA reaches it; otherwise send a crew.' },
      REPAIR,
      { title: 'Black start', text: 'Use it first after a blackout, then connect plants and loads in steps.', mechanic: 'blackstart' },
    ],
  },

  solar: {
    purpose: 'Generates power from sunlight. Output follows the sun and is zero at night.',
    thinking: 'Cheap power can vanish on a schedule. Plan what covers the gaps before they arrive.',
    readings: [
      { title: 'State', text: 'Running or off. It follows the sun, not a command.' },
      { title: 'Output', text: 'Megawatts now against its capacity. Low at night and in storms.' },
      CONDITION,
    ],
    faults: [HW, { title: 'Night and storms', text: 'No output at night and less in storms. The farm is fine but the grid loses supply.' }],
    recovery: [
      REPAIR,
      { title: 'Cover the gap', text: 'Batteries or a thermal plant take over when output falls.', mechanic: 'storage' },
      { title: 'Switch', text: 'Take it off the grid or put it back.' },
    ],
  },

  wind: {
    purpose: 'Generates power from wind. Output varies with the weather.',
    thinking: 'More of a good thing can be a hazard. Strong wind lifts output right up to the point where the turbines stop.',
    readings: [
      { title: 'State', text: 'Running or off.' },
      { title: 'Output', text: 'Megawatts now against its capacity. It changes as the wind changes.' },
      CONDITION,
    ],
    faults: [
      HW,
      { title: 'Storm cut-out', text: 'Storms raise output until the turbines shut down. Supply then drops when it is needed most.' },
      { title: 'Calm', text: 'Little wind means little output, and nothing is broken.' },
    ],
    recovery: [
      REPAIR,
      { title: 'Keep a reserve', text: 'Keep other generation or a battery ready to cover when wind drops or cuts out.', mechanic: 'storage' },
    ],
  },

  battery: {
    purpose: 'Charges from surplus power and discharges instantly to cover shortfalls.',
    thinking: 'A battery buys time, not energy. Use the time it gives you to fix the real shortage.',
    readings: [
      { title: 'State', text: 'Whether it is available to the grid.' },
      { title: 'Output', text: 'Megawatts it is delivering now.' },
      { title: 'Charge', text: 'Stored energy. Below 20% it is nearly empty and will not hold a long outage.' },
      CONDITION,
    ],
    faults: [
      HW,
      { title: 'Empty', text: 'Once drained it cannot cover a shortage. Supply and demand must balance again without it.' },
    ],
    recovery: [
      REPAIR,
      { title: 'Recharge', text: 'It refills from surplus. Restore generation or shed load so a surplus exists.', mechanic: 'shedding' },
      { title: 'Switch', text: 'Take it off the grid or put it back.' },
    ],
  },

  genset: {
    purpose: 'Diesel backup for the equipment wired to it. It starts when that equipment loses power.',
    thinking: 'Backup power runs out. Know how long the fuel lasts and who refills it.',
    readings: [
      { title: 'State', text: 'Off, starting, running or tripped. It takes a few seconds to start.' },
      { title: 'Output', text: 'Megawatts it is supplying now.' },
      { title: 'Fuel', text: 'Seconds of running left. Below a quarter it is critical.' },
      CONDITION,
    ],
    faults: [
      HW,
      { title: 'Out of fuel', text: 'It stops when the tank is empty, and the equipment behind it loses power again.' },
      { title: 'Start delay', text: 'The equipment goes dark for a few seconds until the generator is running.' },
    ],
    recovery: [
      { title: 'Refuel', text: 'Only a crew can refill it, so send one before the tank runs dry.' },
      { title: 'Start', text: 'Start it by hand, or by crew when remote control cannot reach it.' },
      REPAIR,
    ],
  },

  substation: {
    purpose: 'Distributes power between lines. It trips if pushed past its rating for too long.',
    thinking: 'When a path fails, its load moves to what remains. A neighbour can then overload in turn, so look one step ahead.',
    readings: [
      { title: 'Load', text: 'Power passing through against its rating. Above 100% it heats up and will trip if it stays there.' },
      CONDITION,
      WEAR,
    ],
    faults: [
      HW,
      { title: 'Tripped', text: 'It sat above its rating too long and shut itself off. Everything beyond it loses supply.' },
      { title: 'Cascade', text: 'A trip pushes its load onto neighbouring paths, which may overload and trip too.', mechanic: 'flow' },
    ],
    recovery: [
      { title: 'Reset', text: 'Closes it again after a trip. Remote with SCADA, otherwise a crew must do it.', mechanic: 'scada' },
      REPAIR,
      { title: 'Relieve it first', text: 'Reset into the same overload and it trips again. Shed load or add a parallel path before resetting.', mechanic: 'shedding' },
    ],
  },

  scada: {
    purpose: 'Control center for the grid. Remote control of substations, plants and pumps runs through it.',
    thinking: 'Controls are infrastructure too. When it fails, nothing breaks at once, but every fix gets slower.',
    readings: [CONDITION, POWER, UPS],
    faults: [
      HW,
      NOPOWER,
      { title: 'Control lost', text: 'Equipment that depends on it stops accepting remote commands, so every action needs a crew.' },
    ],
    recovery: [REPAIR, REBOOT, { title: 'Send crews', text: 'While it is down, crews operate equipment by hand. Keep one near the grid.' }],
  },

  server: {
    purpose: 'Runs software instances that share its CPU and memory, and makes heat in proportion to its load.',
    thinking: 'Share what is finite. A host can fail because of what is on it, not because it is broken.',
    readings: [
      { title: 'CPU', text: 'Processing used by its instances. Above 80% is a warning; above 95% requests start to time out.', mechanic: 'compute' },
      { title: 'Memory', text: 'Memory used. Above 70% is a warning; above 86% instances start to crash or stall.', mechanic: 'memory' },
      TEMP,
      CONDITION,
      WEAR,
    ],
    faults: [
      HW,
      { title: 'Overload', text: 'Too many instances or too much traffic for its CPU. Every instance on it slows.', mechanic: 'compute' },
      { title: 'Crashed instance', text: 'One instance stops while the host stays healthy. The service bar for it falls to zero.', mechanic: 'memory' },
      { title: 'Memory leak', text: 'An instance grows until memory runs out, then crashes or drags down the whole host.', mechanic: 'memory' },
      { title: 'Thermal shutdown', text: 'Without enough cooling it shuts down, then restarts by itself once it has cooled.', mechanic: 'cooling' },
      { title: 'Deadlock', text: 'An instance hangs waiting on another and does no work. The host itself looks fine.', mechanic: 'deadlock' },
    ],
    recovery: [
      REPAIR,
      REBOOT,
      { title: 'Restart the instance', text: 'Restart just the crashed software. It is faster than rebooting the host.', mechanic: 'memory' },
      { title: 'Break the deadlock', text: 'Kill the stuck instance so it restarts clean.', mechanic: 'deadlock' },
      { title: 'Fix the cooling', text: 'Restore the chiller; restarting the server does nothing while it is still too hot.', mechanic: 'cooling' },
    ],
  },

  chiller: {
    purpose: 'Removes heat from the servers it is piped to. Draws a lot of power.',
    thinking: 'Cooling is a hidden dependency. When servers overheat, check the chiller and what feeds it, not only the servers.',
    readings: [
      { title: 'Cooling', text: 'On means it is running and removing heat. Off means it is stopped or has failed.' },
      CONDITION,
    ],
    faults: [
      HW,
      NOPOWER,
      { title: 'Too much to cool', text: 'It has a fixed capacity. When servers need more, each gets only part of the cooling it needs.' },
      { title: 'Loop cut', text: 'A broken coolant loop leaves the servers on it uncooled even though the chiller runs.' },
    ],
    recovery: [REPAIR, REBOOT, { title: 'Restore the loop', text: 'Repair the coolant line, then let the servers cool before restarting load.' }],
  },

  storage: {
    purpose: 'Persistent storage that databases read and write.',
    thinking: 'Slow damage you cannot see is still damage. Check data health on a schedule rather than waiting for an error.',
    readings: [
      { title: 'Journal used', text: 'Old block versions take space as traffic arrives. At 85% the array gives a warning.', mechanic: 'integrity' },
      { title: 'Corruption', text: 'Share of data with silent errors. Above 30% storage quality drops. Shown once it passes 1%.', mechanic: 'integrity' },
      CONDITION,
    ],
    faults: [
      HW,
      { title: 'Journal full', text: 'Reads still work at 100%. Writes must wait for free journal space.', mechanic: 'integrity' },
      { title: 'Silent corruption', text: 'Errors build up slowly while the array looks healthy, then reads begin to fail.', mechanic: 'integrity' },
      NOPOWER,
    ],
    recovery: [
      REPAIR,
      REBOOT,
      { title: 'Scrub array', text: 'Checks hashes and reclaims space from old versions. The scrub needs six seconds of powered operation.', mechanic: 'integrity' },
    ],
  },

  ica: {
    purpose: 'Issues and renews certificates for the servers that use them, while its own certificate is valid.',
    thinking: 'Trust expires on a clock. Act before the timer runs out, and find out who vouches for whom.',
    readings: [
      { title: 'Certificate', text: 'Time until its own certificate expires. Under 30 seconds is a warning; expired or revoked is a failure.' },
      { title: 'Clock offset', text: 'How far its clock is from true time. Past the allowed window, others reject it.', mechanic: 'time' },
    ],
    faults: [
      HW,
      { title: 'Certificate expired', text: 'It cannot renew anything and the servers it vouched for become untrusted.' },
      { title: 'Revoked', text: 'Its certificate is withdrawn. Everything it issued stops being trusted.', mechanic: 'chain' },
      { title: 'Clock skew', text: 'A clock that is off makes valid certificates look expired or not yet valid.', mechanic: 'time' },
    ],
    recovery: [
      { title: 'Renew', text: 'Renew leaf certificates now, over the network, while it is still valid.' },
      REPAIR,
      REBOOT,
      { title: 'Key ceremony', text: 'Only the offline root can re-sign a lapsed or revoked issuing CA. It needs a crew on site.', mechanic: 'chain' },
    ],
  },

  rootca: {
    purpose: 'Air-gapped root of trust. Only a crew on site can sign a new issuing-CA certificate.',
    thinking: 'The safest thing is also the slowest to reach. Plan the trip before the problem is urgent.',
    readings: [CONDITION],
    faults: [
      { title: 'Issuing CAs lapse', text: 'It does nothing until needed. When issuing CA certificates expire, only it can restore them.' },
      HW,
    ],
    recovery: [
      { title: 'Key ceremony', text: 'Send a crew to re-sign every issuing CA. It takes a while on site and cannot be done remotely.' },
      REPAIR,
    ],
  },

  timesrv: {
    purpose: 'Keeps clocks in the network in sync, disciplined by GPS.',
    thinking: 'Failures that wait before they bite are the hardest to trace. A time fault shows up later, as something else failing.',
    dependsOn: [{ title: 'GPS reference', text: 'Corrects itself from a ground station GPS signal. It keeps time for about a minute without it, then drifts.' }],
    readings: [
      { title: 'Clock offset', text: 'How far its clock is from true time. Past the allowed window, others stop trusting it.' },
      CONDITION,
    ],
    faults: [
      HW,
      { title: 'GPS lost', text: 'After the grace period its clock drifts and every clock synced to it drifts with it.' },
      { title: 'Clock skew', text: 'Services that check timestamps reject requests from skewed clocks, though nothing else is broken.' },
      NOPOWER,
    ],
    recovery: [REPAIR, REBOOT, { title: 'Restore GPS', text: 'Fix the ground station, or wait out a flare. Clocks pull back once GPS returns.' }],
  },

  depot: {
    purpose: 'Where repair crews start and where they return between jobs.',
    thinking: 'Repairs cost travel time. The distance from depot to fault is part of every outage.',
    faults: [
      { title: 'Distance', text: 'Crews drive in straight lines. A far fault is repaired late, and storms slow them.' },
      { title: 'Few crews', text: 'Crews are scarce. Two urgent jobs at once means one waits.' },
    ],
    recovery: [
      { title: 'Prioritise', text: 'Send crews to what blocks the most service first. Cheap fixes can wait.' },
      { title: 'Remote first', text: 'Use remote commands where they work, and save crews for physical damage.', mechanic: 'monitoring' },
    ],
  },

  noc: {
    purpose: 'Collects telemetry. Equipment that cannot reach a NOC shows its last known state, greyed out.',
    thinking: 'You can only manage what you can see. Loss of visibility looks like calm, so treat grey as a warning.',
    readings: [CONDITION],
    faults: [
      HW,
      NOPOWER,
      { title: 'Blind spot', text: 'Equipment cut off from it shows stale data, and remote commands to it may be unavailable.' },
    ],
    recovery: [REPAIR, REBOOT, { title: 'Restore the path', text: 'Repair the links to the dark area. Nothing is wrong with the equipment itself.' }],
  },

  pump: {
    purpose: 'Pumps water into the water network.',
    thinking: 'Water needs electricity and control. A dry district may be an electrical or control fault, not a pipe fault.',
    readings: [CONDITION],
    faults: [
      HW,
      NOPOWER,
      { title: 'Control lost', text: 'Without SCADA it cannot be commanded remotely and needs a crew.', mechanic: 'scada' },
      { title: 'Pipe cut', text: 'Districts behind a cut main get no water, though the pump runs.' },
    ],
    recovery: [REPAIR, REBOOT, { title: 'Reroute', text: 'A second main or another source lets water arrive another way.' }],
  },

  reservoir: {
    purpose: 'Gravity-fed water source that needs no power.',
    thinking: 'A source with no inputs is a good fallback. Connect it so it can cover when pumps fail.',
    readings: [CONDITION],
    faults: [
      HW,
      { title: 'Small supply', text: 'It gives less than a pump, so on its own it may not cover every district.' },
      { title: 'Cut off', text: 'A broken main isolates it from the districts it feeds.' },
    ],
    recovery: [REPAIR, { title: 'Reconnect', text: 'Repair the main so its water reaches the network again.' }],
  },
};

const STATUS: HelpItem = { title: 'Status', text: 'Open means a breaker is open, down means it cannot carry anything, in service means it is carrying traffic.' };
const UTIL: HelpItem = { title: 'Utilisation', text: 'Load against capacity. Above 85% is a warning; above 100% traffic is lost.' };
const CAP: HelpItem = { title: 'Capacity', text: 'The most it can carry. Higher capacity links absorb more rerouted traffic.' };
const LAT: HelpItem = { title: 'Latency', text: 'Delay across the link. Services with short timeouts suffer first when it is high.' };
const LOSS: HelpItem = { title: 'Loss', text: 'Share of packets dropped. Above 5% is bad. Services see this as slowness. Shown only when loss is present.' };
const LHEAT: HelpItem = { title: 'Line heat', text: 'Builds up while the line is over capacity. At 100% the line trips and its load moves elsewhere.', mechanic: 'flow' };
const SRLG: HelpItem = { title: 'Shared route', text: 'Cables with the same name run in one trench. One dig can cut them all.', mechanic: 'srlg' };
const CUT: HelpItem = { title: 'Cut', text: 'Broken by an event or storm. Everything that only reached the network through it loses service.' };
const LREPAIR: HelpItem = { title: 'Repair', text: 'Send a crew to the line. It is fixed where it broke, so travel time is the cost.' };
const DISABLE: HelpItem = { title: 'Disable', text: 'Switch it off or on without a crew. Use it to push traffic onto another path.', mechanic: 'routing' };
const CONGEST: HelpItem = { title: 'Congestion', text: 'Over capacity, it drops packets and adds delay. The line works; it is just full.' };
const FADE: HelpItem = { title: 'Signal fade', text: 'Storms weaken the link. Above half strength it is flagged; near total it goes down.' };
const BREAKER: HelpItem = { title: 'Breaker', text: 'Open or close the line. With SCADA this is remote; otherwise a crew does it on site.', mechanic: 'scada' };
const TRIPPED: HelpItem = { title: 'Tripped', text: 'Overloaded for too long, so protection opened it. Load moves to parallel paths, which may overload too.', mechanic: 'flow' };

export const LINK_HELP: Record<string, ComponentHelp> = {
  power: {
    purpose: 'Carries electricity between a source, substations and the equipment that uses it.',
    thinking: 'Power takes the paths that exist. Losing one line shifts its flow onto the others.',
    readings: [STATUS, UTIL, CAP, LHEAT, CONDITION, SRLG],
    faults: [CUT, { title: 'Open breaker', text: 'It is intact but switched open, so nothing flows.' }, TRIPPED],
    recovery: [LREPAIR, { title: 'Close the breaker', text: 'Closing it again restores flow, or resets it after a trip.' }, BREAKER],
  },

  hv: {
    purpose: 'High-capacity, long-range power line for moving bulk power between regions.',
    thinking: 'Big lines carry big loads. If one trips, check whether the paths left can take what it carried.',
    readings: [STATUS, UTIL, CAP, LHEAT, CONDITION, SRLG],
    faults: [CUT, TRIPPED, { title: 'Open breaker', text: 'Switched open, so nothing flows.' }],
    recovery: [LREPAIR, { title: 'Reset the breaker', text: 'Close it again after a trip, once the overload that caused it is gone.' }, BREAKER],
  },

  coolant: {
    purpose: 'Pipe that carries cooling from a chiller to the servers it serves.',
    thinking: 'A passive link can still be the cause. If a server overheats with the chiller running, check the pipe.',
    readings: [STATUS, UTIL, CONDITION],
    faults: [CUT, { title: 'Too many servers', text: 'A chiller has a fixed capacity. Servers on its loops each get a smaller share when it is overused.' }],
    recovery: [LREPAIR],
  },

  pipe: {
    purpose: 'Water main from a source to the districts it feeds.',
    thinking: 'Cut the pipe and downstream goes dry while the source looks fine. Follow supply to the break.',
    readings: [STATUS, CONDITION],
    faults: [CUT, { title: 'No source', text: 'The main is whole but the pump or reservoir behind it is out.' }],
    recovery: [LREPAIR],
  },

  copper: {
    purpose: 'A telephone line between two points. Cheap, short range, low capacity.',
    thinking: 'A quiet district with a healthy exchange usually means the line between them.',
    readings: [STATUS, UTIL, CAP, LAT, LOSS, CONDITION],
    faults: [CUT, CONGEST, { title: 'Fade', text: 'Storms weaken it, less than radio. Heavy weather can still take it down.' }],
    recovery: [LREPAIR, DISABLE],
  },

  fiber: {
    purpose: 'High-capacity data cable with low delay, for the busy routes.',
    thinking: 'Capacity is only useful where traffic goes. Check for a bottleneck at the ends of a fast link.',
    readings: [STATUS, UTIL, CAP, LAT, LOSS, CONDITION, SRLG],
    faults: [CUT, CONGEST],
    recovery: [LREPAIR, DISABLE],
  },

  microwave: {
    purpose: 'Radio link between two fixed points. Quick to build and moderate in capacity.',
    thinking: 'Wireless is easy to place and easy to disturb. Weather changes it without anything breaking.',
    readings: [STATUS, UTIL, CAP, LAT, LOSS, CONDITION],
    faults: [FADE, CUT, CONGEST],
    recovery: [{ title: 'Wait for the weather', text: 'A faded link comes back when the storm passes. Physical damage still needs a crew.' }, LREPAIR, DISABLE],
  },

  subsea: {
    purpose: 'Very high-capacity cable for international routes.',
    thinking: 'Long routes concentrate risk. Many connections can share one trench, so one cut may remove them all.',
    readings: [STATUS, UTIL, CAP, LAT, LOSS, CONDITION, SRLG],
    faults: [CUT, { title: 'Shared trench', text: 'One cut can take down every cable on the same route at once.', mechanic: 'srlg' }],
    recovery: [LREPAIR, { title: 'Use a different route', text: 'A path through another trench or by satellite keeps some service while the cable is repaired.', mechanic: 'srlg' }],
  },

  radio: {
    purpose: 'Wireless access from a cell tower to the districts in range. It is made automatically from the tower.',
    thinking: 'You cannot dig up the air. Fix the tower or move the demand.',
    readings: [STATUS, UTIL, CAP, LAT, LOSS],
    faults: [FADE, CONGEST],
    recovery: [
      { title: 'Fix the tower', text: 'The link follows its tower. Restore the tower and its backhaul.' },
      { title: 'Add a tower', text: 'A second tower in range shares the load.' },
    ],
  },

  sat: {
    purpose: 'Satellite hop between ground stations. Slow, but it does not depend on cables.',
    thinking: 'Know what a link is good for. Delay of over half a second suits some traffic and breaks other traffic.',
    readings: [STATUS, UTIL, CAP, LAT, LOSS],
    faults: [FADE, CONGEST, { title: 'Space weather', text: 'A solar flare can block the hop entirely for a while.', mechanic: 'time' }],
    recovery: [
      { title: 'Wait it out', text: 'The link returns when the weather clears.' },
      { title: 'Use it as backup', text: 'Keep a ground path as the main route and the satellite hop for when it fails.' },
    ],
  },

  air: {
    purpose: 'One-way broadcast from a tower to every district in range.',
    thinking: 'Broadcast reaches everyone at once, but only if the signal and the feed behind it are there.',
    readings: [STATUS, UTIL, CAP, LAT],
    faults: [FADE, { title: 'Tower down', text: 'It disappears with its tower or its feed.' }],
    recovery: [{ title: 'Fix the tower', text: 'The link follows the broadcast tower and its alert feed.' }],
  },
};
