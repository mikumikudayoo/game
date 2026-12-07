/**
 * Short explanations for status reasons, objectives, mechanics, events and
 * glossary terms. See help.ts for the schema.
 */
import { Reason } from '@entropy/engine';
import type { EventKind, MechanicHelp, ObjectiveKind, ReasonHelp, TermHelp } from './help.ts';

export const REASON_HELP: Partial<Record<number, ReasonHelp>> = {
  [Reason.HwFailure]: {
    meaning: 'The equipment is broken or badly damaged and does nothing until it is repaired.',
    cause: 'This is usually a root cause. Storms, quakes, flares, heat and wear all end up here.',
    fix: 'Send a crew to repair it. If it is on a critical path, route or power around it meanwhile.',
  },
  [Reason.NoPower]: {
    meaning: 'The equipment has no electricity, or only a battery that is running down.',
    cause: 'Usually something upstream: a dead generator, a cut or open power line, or a plant that is off.',
    fix: 'Follow the power back to the first broken piece and fix that. The unit itself is fine.',
    mechanic: 'power',
  },
  [Reason.PowerDeficit]: {
    meaning: 'The grid cannot supply everything connected to it, so this load gets less than it needs.',
    cause: 'Generation is short of demand, often after a plant or line was lost.',
    fix: 'Add generation or battery output, or shed low-priority load so the important sites stay on.',
    mechanic: 'power',
  },
  [Reason.Tripped]: {
    meaning: 'A protective device switched this off to avoid damage, so it is out of service.',
    cause: 'Usually an overload, a surge or a scripted fault. The trip is the root cause for what depends on it.',
    fix: 'Send a crew to restore it, and ease whatever pushed it over its limit first so it does not trip again.',
  },
  [Reason.Overheat]: {
    meaning: 'The equipment is too hot. It throttles first, then shuts itself down.',
    cause: 'It makes more heat than its cooling removes: heavy load, a heatwave, or weak cooling.',
    fix: 'Reduce its load, restore or add cooling. A shut down host restarts by itself once it has cooled.',
    mechanic: 'cooling',
  },
  [Reason.NoCooling]: {
    meaning: 'The equipment is overheating because the cooling it depends on is not working.',
    cause: 'The chiller or its power failed. The hot machine is a symptom.',
    fix: 'Restore the chiller and its power. Move load off the hot host while it is down.',
    mechanic: 'cooling',
  },
  [Reason.Overload]: {
    meaning: 'It is being asked for more than it can handle, so it slows down and drops work.',
    cause: 'Demand is above capacity: a surge, lost neighbours sending their share over, or too few instances.',
    fix: 'Add capacity or instances, spread the load, or remove what is sending too much. On a power line, reduce the flow.',
  },
  [Reason.Congestion]: {
    meaning: 'A link or router is carrying more traffic than it can, so packets are dropped or delayed.',
    cause: 'Demand is high, or a failed path pushed its traffic onto this one.',
    fix: 'Open another route, reduce the traffic, or repair the failed path that is forcing traffic here.',
  },
  [Reason.LinkDown]: {
    meaning: 'The line is cut, broken, or its far end is dead; nothing crosses it.',
    cause: 'On a cut line this is the root cause. On a healthy line, the equipment at one end is down.',
    fix: 'Repair the line with a crew, or route around it. If an end is dead, fix that end instead.',
  },
  [Reason.NoRoute]: {
    meaning: 'There is no working path from the user to the service, so requests have nowhere to go.',
    cause: 'A break along the usual path: a cut line, a dead router, or a provider that is down.',
    fix: 'Follow the usual path to the first broken element and repair it, or open a different path.',
    mechanic: 'routing',
  },
  [Reason.DepFailure]: {
    meaning: 'This is working but something it needs is failing, so its service is poor.',
    cause: 'The cause is elsewhere: follow the blame line to the dependency that is actually broken.',
    fix: 'Do not treat this one. Fix the dependency it points to and this recovers by itself.',
  },
  [Reason.Deadlock]: {
    meaning: 'The database stopped making progress because writers are waiting on each other.',
    cause: 'Heavy write contention locked it up. It is stuck, not slow.',
    fix: 'Restart or kill the stuck work, and bring down the write load so it does not lock up again.',
    mechanic: 'deadlock',
  },
  [Reason.MemLeak]: {
    meaning: 'A program keeps using more memory and never gives it back, until the host runs short.',
    cause: 'Usually a bad software deploy or a leaking instance. Memory fills until it crashes.',
    fix: 'Restart the leaking instance, or move it. Restarting clears the memory; the leak will refill it.',
    mechanic: 'memory',
  },
  [Reason.Crashed]: {
    meaning: 'The program stopped. The machine under it may be fine.',
    cause: 'It ran out of memory or hit a fault. The crash is the root cause of what depends on it.',
    fix: 'Start it again, on this host or a free one. Check memory use so it does not crash again.',
    mechanic: 'compute',
  },
  [Reason.GcThrash]: {
    meaning: 'The host spends so much time cleaning up memory that it barely serves requests.',
    cause: 'Memory use is near its limit, often because queues have grown or something leaks.',
    fix: 'Free memory: shed load, shorten queues, restart or move an instance. More load only makes it worse.',
    mechanic: 'memory',
  },
  [Reason.CertExpired]: {
    meaning: 'The certificate ran out, so others refuse to trust this service.',
    cause: 'It was not renewed in time. Expiry is the root cause for every secure connection to it.',
    fix: 'Renew the certificate through its issuing CA. Check the CA and its clock are working.',
    mechanic: 'certs',
  },
  [Reason.CertExpiring]: {
    meaning: 'The certificate is about to expire, within seconds in game time.',
    cause: 'It has not been renewed yet. Nothing is broken at the moment.',
    fix: 'Renew it now through the issuing CA, before it expires and connections start failing.',
    mechanic: 'certs',
  },
  [Reason.ChainBroken]: {
    meaning: 'This certificate is valid, but the CA that signed it is expired or revoked, so it is not trusted.',
    cause: 'The problem is higher up the chain: the issuing CA, not this service.',
    fix: 'Fix the issuing CA. Renewing a CA certificate can need a crew on site. Renewing this one does not help.',
    mechanic: 'chain',
  },
  [Reason.ClockSkew]: {
    meaning: 'Two machines disagree about the time by more than secure connections tolerate, so they refuse each other.',
    cause: 'A clock drifted because it lost its time source, such as a time server or GPS.',
    fix: 'Restore the time source. The clocks pull back into step by themselves once it is reachable.',
    mechanic: 'time',
  },
  [Reason.KeyFatigue]: {
    meaning: 'The session key has seen too much traffic and must be rotated before connections fail.',
    cause: 'Keys wear with use. Heavy traffic wears them faster.',
    fix: 'Rotate the key. Rotation costs a burst of handshakes, so do it before the key is fully worn.',
    mechanic: 'keys',
  },
  [Reason.NoQuorum]: {
    meaning: 'Too few database replicas can see each other to agree on a leader, so writes are refused.',
    cause: 'Replicas are down or cut off, leaving less than a majority of the cluster.',
    fix: 'Bring enough replicas back, or reconnect the partition, to restore a majority.',
    mechanic: 'consensus',
  },
  [Reason.Election]: {
    meaning: 'The database cluster is choosing a new leader and accepts no writes until it has one.',
    cause: 'The old leader was lost. A majority is still present.',
    fix: 'Wait for the election to finish, and keep the remaining replicas up and connected.',
    mechanic: 'consensus',
  },
  [Reason.Stale]: {
    meaning: 'This replica is behind the leader and may return old data.',
    cause: 'It lost contact or cannot keep up with writes, so it fell behind.',
    fix: 'Reconnect it and reduce write load so it can catch up.',
    mechanic: 'replication',
  },
  [Reason.NoFuel]: {
    meaning: 'The generator ran out of fuel, or is nearly out, and stops producing power.',
    cause: 'It ran for a long time without a refill.',
    fix: 'Send a crew to refuel it. Meanwhile keep other generation and batteries covering the load.',
    mechanic: 'power',
  },
  [Reason.Fade]: {
    meaning: 'A wireless or satellite link is losing signal, so it carries less or nothing.',
    cause: 'Weather such as a storm, or a solar flare for satellite links.',
    fix: 'Wait for the weather to pass, or send traffic over another path in the meantime. Repair does not help.',
    mechanic: 'cells',
  },
  [Reason.Unmonitored]: {
    meaning: 'You cannot see this equipment live, so what is shown may be out of date.',
    cause: 'Its connection to the network operations center is down.',
    fix: 'Restore the path to the operations center. Treat the readings as old until then.',
    mechanic: 'monitoring',
  },
  [Reason.Rebooting]: {
    meaning: 'The equipment is restarting and is out of service for a short time.',
    cause: 'It was repaired, switched on again, or cooled down after a thermal shutdown.',
    fix: 'Wait. It comes back by itself. Avoid restarting it again.',
  },
  [Reason.SwitchedOff]: {
    meaning: 'The equipment was switched off, by you or by a script, and does nothing.',
    cause: 'This is the root cause: it was turned off, or a generator is not running.',
    fix: 'Switch it on again, if that is safe given what it depends on.',
  },
  [Reason.BreakerOpen]: {
    meaning: 'A breaker on this line is open, so no power passes.',
    cause: 'The line was opened deliberately, or protection opened it. This is the root cause.',
    fix: 'Close the breaker, if the line behind it is healthy and the grid can carry the load.',
    mechanic: 'power',
  },
  [Reason.ColdStart]: {
    meaning: 'Power came back after a long outage and demand is higher than normal for a short time.',
    cause: 'Everything restarts at once, and cold equipment draws extra current.',
    fix: 'Bring load back in steps instead of all at once, so the plants are not overwhelmed again.',
    mechanic: 'blackstart',
  },
  [Reason.StorageFull]: {
    meaning: 'The storage journal is nearly full. At capacity, existing reads continue but new writes fail.',
    cause: 'Writes leave old versions of blocks in the journal. Busy arrays fill faster.',
    fix: 'Select Scrub array. Keep the array powered while it verifies the blocks and reclaims their space.',
    mechanic: 'integrity',
  },
  [Reason.Corruption]: {
    meaning: 'Stored data has gone bad without any visible fault, and reads return wrong results.',
    cause: 'Silent corruption on the storage, from a fault event or a failing device.',
    fix: 'Run a scrub to check the data against replicas and repair it. Replace failing storage.',
    mechanic: 'integrity',
  },
  [Reason.NoControl]: {
    meaning: 'You cannot command this equipment remotely because its SCADA link is not working.',
    cause: 'The control network, or the power it runs on, is down.',
    fix: 'Send a crew to operate it on site, and restore the SCADA path.',
    mechanic: 'scada',
  },
  [Reason.Brownout]: {
    meaning: 'The grid is running below normal voltage and frequency and equipment performs worse.',
    cause: 'Generation is short of demand for a sustained time.',
    fix: 'Add generation or shed load. A long brownout can trip generators.',
    mechanic: 'power',
  },
  [Reason.Starting]: {
    meaning: 'A generator or program is starting up and is not producing or serving yet.',
    cause: 'It was just started, automatically or by you.',
    fix: 'Wait for it to finish. A generator that needs grid power to start will fail if there is none.',
  },
  [Reason.SignalLost]: {
    meaning: 'The GPS signal is not reaching this service, so it has nothing to give.',
    cause: 'A GPS outage event, or a solar flare.',
    fix: 'Wait for the signal to return. Clocks that depended on it keep time for a while.',
    mechanic: 'time',
  },
};

export const OBJECTIVE_HELP: Partial<Record<ObjectiveKind, string>> = {
  uptime: 'The share of demand you served over the whole shift, weighted by how much each place needs. Brief outages cost little; long ones add up. Judged at the end.',
  recover: 'Bring the named equipment or service to the condition shown. A check appears when the recovery takes effect.',
  restore: 'Everything must be back to normal before the deadline: power at nearly full for every place, or service good everywhere. Missing the time fails it.',
  protect: 'Keep the named sites above the stated service level. A running outage counts against a grace time, which drains slowly once service is back. Past the grace, it fails.',
  renew: 'Renew the listed certificates before the deadline. Each must have more than a minute of life left when checked.',
  budget: 'Spend no more than the stated credits on crews and actions. Going over fails it for good.',
  noRootLoss: 'Priority sites such as hospitals must not be badly served for long. More than 5 seconds below 70% in total fails it.',
  quorum: 'The named database cluster must always have a leader. Time without one adds up, and past the allowed limit it fails.',
};

export const MECHANIC_HELP: Record<string, MechanicHelp> = {
  basics: {
    idea: 'Districts need a working path to an exchange. A break anywhere on that path silences everyone behind it.',
    lookFor: 'Follow a quiet district back toward the exchange until you find the broken piece.',
  },
  trunks: {
    idea: 'Local calls stay inside an area. Calls to another area go through the toll switch, so that one box carries everyone\'s long-distance traffic.',
    lookFor: 'If local calls work but long-distance does not, check the toll switch and the lines to it.',
  },
  cells: {
    idea: 'A tower serves the districts in its range. Where two towers overlap, one can cover when the other fails.',
    lookFor: 'Look at which towers reach the quiet district, and whether their link back or their power is down.',
  },
  routing: {
    idea: 'Traffic takes the cheapest path that still works. Every link has a limit, and past it packets are lost and sent again, which adds load.',
    lookFor: 'Look for links drawn near full. A dead link elsewhere often pushes its traffic onto them.',
  },
  web: {
    idea: 'A server handles requests one after another. If it falls behind, answers arrive late, users give up and try again, and that makes the backlog worse.',
    lookFor: 'Look at servers with long queues or high utilisation, and at what is feeding them.',
  },
  dns: {
    idea: 'Name lookups are cached, so the system keeps working for a while after the source fails, then breaks all at once when the cache runs out.',
    lookFor: 'A failure with a delay: look at the root resolver, which went down earlier than the symptoms did.',
  },
  power: {
    idea: 'Electricity cannot be stored cheaply, so generation has to match demand at every moment. Anything physical with no power does nothing.',
    lookFor: 'Look at the frequency reading and at generators. Follow a dead site back along power lines to the first dead source or cut line.',
  },
  storage: {
    idea: 'A grid battery fills when there is spare power and gives it back in a shortage. It covers gaps for a while and the slow start of generators.',
    lookFor: 'Look at the battery charge. An empty battery means the shortage has lasted longer than it can cover.',
  },
  shedding: {
    idea: 'When there is not enough power for everyone, the grid cuts the least important loads on purpose so the rest keep running.',
    lookFor: 'Look at the shedding priority of the dark sites. A shed site is a sign of a power shortage, not a fault of its own.',
  },
  backup: {
    idea: 'A UPS holds a site up for seconds. A diesel generator takes longer to start, so the battery bridges the gap. Both need to be working.',
    lookFor: 'Look at the UPS reading and the generator state. Check the generator has fuel.',
  },
  flow: {
    idea: 'Power takes every available path, in proportion. When a line trips, its share moves to the others, which can overload and trip too.',
    lookFor: 'Look at line heat and utilisation on the lines next to a failure. They are the next to trip.',
  },
  blackstart: {
    idea: 'Large plants need power to start. After a total blackout the grid restarts from a few units that can start alone, adding load a piece at a time.',
    lookFor: 'Find the black-start units. Bring back the nearest loads first and do not reconnect everything at once.',
  },
  cooling: {
    idea: 'Computers turn power into heat. Chillers remove it. If cooling fails, a machine slows down, then shuts off.',
    lookFor: 'Look at temperature, and follow it back to the chiller and its power when a host is hot.',
  },
  compute: {
    idea: 'A host runs several programs that share its processor. Hosts need power, cooling and a network connection, and programs need their own dependencies.',
    lookFor: 'Look at CPU on the host and at the instances on it. A crashed instance can sit on a healthy host.',
  },
  queues: {
    idea: 'Waiting requests pile up when a server is slow. First in, first out serves old requests whose users already left. Last in, first out and throttling keep fresh work moving.',
    lookFor: 'Look at queue length and latency on the overloaded server, and at what retries add to the load.',
  },
  memory: {
    idea: 'Queues and programs use memory. As it fills, the host spends time on garbage collection and stalls. Past the limit, programs are killed.',
    lookFor: 'Look at the memory reading. Rising memory with no extra load points to a leak.',
  },
  virtualization: {
    idea: 'A program does not have to stay where it is. You can move it to another host, or start more copies in free space.',
    lookFor: 'Look at hosts with spare room, and check which hosts are sick before you move anything onto them.',
  },
  cache: {
    idea: 'A cache answers most reads without bothering the database. When it is empty after a restart, every request goes to the database at once.',
    lookFor: 'Look at the database behind a restarted cache. It is the one under load.',
  },
  lb: {
    idea: 'A load balancer sends each request to a healthy backend, judged by periodic checks. It skips dead servers but still sends work to slow ones.',
    lookFor: 'Look at the backends behind it. A slow one that passes the check keeps getting traffic.',
  },
  certs: {
    idea: 'A secure service proves who it is with a certificate. Certificates expire, and an expired one makes everyone refuse to connect.',
    lookFor: 'Look at the certificate reading on secure services and which authority issued it.',
  },
  auth: {
    idea: 'Apps ask an auth service whether a user is allowed in. It remembers answers for a short time, so a brief outage may go unnoticed.',
    lookFor: 'Look at the auth service when logins fail while the app itself looks healthy.',
  },
  keys: {
    idea: 'Session keys wear out with use and have to be replaced. Replacing them costs a burst of processing, so timing matters.',
    lookFor: 'Look at the key age on busy secure services, and the load on whoever does the handshakes.',
  },
  chain: {
    idea: 'Trust passes down from an offline root through issuing authorities. If a higher certificate fails, everything beneath it is distrusted.',
    lookFor: 'Look at the issuer of the failing certificate, not at the failing service.',
  },
  time: {
    idea: 'Machine clocks drift unless they sync to a time source. Secure connections compare clocks and refuse when they differ too much.',
    lookFor: 'Look at the clock offset on both ends and trace it to the time server or GPS they use.',
  },
  satellite: {
    idea: 'Satellite links work almost anywhere but are slow. Ground stations also supply GPS time to other systems.',
    lookFor: 'Look at the ground station and the weather. Fade comes with storms and flares.',
  },
  broadcast: {
    idea: 'During storms, districts need an alert from a broadcast tower, and the tower is fed from the operations center.',
    lookFor: 'Look at the broadcast tower and the path back to the operations center.',
  },
  priority: {
    idea: 'Hospitals are served first and count for much more in public trust. A priority site failing costs more than an ordinary one.',
    lookFor: 'Look at the priority sites first, even when more districts are dark elsewhere.',
  },
  consensus: {
    idea: 'Database replicas agree on writes by majority vote. With a majority they pick a leader; with a minority they stop accepting writes.',
    lookFor: 'Look at how many replicas are up and which side of a break each is on.',
  },
  replication: {
    idea: 'Followers copy the leader but lag behind. A follower that falls too far behind returns old data.',
    lookFor: 'Look at replica lag, and at link problems between a follower and its leader.',
  },
  deadlock: {
    idea: 'When many writes wait on each other, a database can lock up and stop, even though it is not busy.',
    lookFor: 'Look at a database that has a leader and low load but serves nothing.',
  },
  integrity: {
    idea: 'Storage can silently corrupt data without anything looking wrong. A scrub checks the data against replicas and repairs it.',
    lookFor: 'Look at the corruption reading on storage nodes, and whether a good replica is reachable.',
  },
  monitoring: {
    idea: 'You see equipment through the network operations center. If it is cut off, what you see may be old.',
    lookFor: 'Look at the telemetry reading. Stale readings mean the picture, not the equipment, may be wrong.',
  },
  scada: {
    idea: 'Remote switching travels over the SCADA network. Crews can switch on site and local under-frequency protection can shed load during a communications outage.',
    lookFor: 'Look at the control readings on grid equipment. Without them, you need a crew on site.',
  },
  international: {
    idea: 'Regions connect through exchanges over subsea cables. Cables laid together can be cut together.',
    lookFor: 'Look at which cables share a route, and at what each region depends on abroad.',
  },
  srlg: {
    idea: 'Two links that look independent can share a trench, tower or substation. One event then cuts both, and the backup is gone.',
    lookFor: 'Look at the shared route reading on links. Matching groups fail together.',
  },
  wear: {
    idea: 'Equipment that runs hot or overloaded wears faster and fails more often. A repair resets the wear.',
    lookFor: 'Look at the wear reading on equipment that has been running hard for a long time.',
  },
  water: {
    idea: 'Pumps keep mains pressure and need power and SCADA. Reservoirs keep water flowing for a while after a pump stops.',
    lookFor: 'Look at the reservoir level and the pump power. A slow loss of pressure means a reservoir is draining.',
  },
};

export const EVENT_HELP: Partial<Record<EventKind, string>> = {
  cut: 'A line is severed. Service behind it stops until a crew repairs it.',
  damage: 'A site is damaged and loses condition, possibly failing outright. A crew repairs it.',
  trip: 'Protection switches a site off. It stays off until it is restored.',
  storm: 'Bad weather over a region for a while. It damages towers, wind and solar plants and weather-exposed lines, and fades radio links.',
  heatwave: 'High temperatures in a region for a while. Cooling has to work harder and hosts overheat sooner.',
  surge: 'Demand rises in a region for a while, and servers and lines there carry more.',
  deploy: 'A bad software release starts a memory leak on a host. Restart it before it runs out of memory.',
  gpsLoss: 'The GPS signal is lost for a while. Clocks that depend on it drift once their holdover runs out.',
  flare: 'A solar flare strikes. It risks damage to satellites and hubs, cuts GPS, and fades satellite links for a while.',
  quake: 'An earthquake in a region damages several sites and severs some lines at once.',
  revoke: 'A signing key is revoked. Certificates it issued stop being trusted until the chain is repaired.',
  srlgCut: 'Everything sharing one trench or route is cut at once, including links that looked redundant.',
  corrupt: 'Storage data silently goes bad. Nothing fails visibly until it is read. A scrub repairs it.',
  leak: 'A program starts using memory without freeing it. It slows the host, then crashes, unless restarted.',
  message: 'A note from the scenario with information or a warning. It changes nothing in the simulation.',
};

export const GLOSSARY: TermHelp[] = [
  { id: 'root-cause', term: 'root cause', short: 'The failure that started a chain. Fix it and the symptoms downstream recover on their own.' },
  { id: 'symptom', term: 'symptom', aliases: ['symptoms'], short: 'Something failing only because something it depends on failed.' },
  { id: 'public-trust', term: 'public trust', aliases: ['trust'], short: 'A score from 0 to 100. It falls while people are badly served and recovers slowly above 90% service. At zero the shift is lost.' },
  { id: 'uptime', term: 'uptime', short: 'The share of demand served, averaged over time and weighted by how much each place needs.' },
  { id: 'served', term: 'served', aliases: ['service level'], short: 'How well a place is getting what it needs right now, from 0 to 100%.' },
  { id: 'objective', term: 'objective', aliases: ['objectives'], short: 'A goal for the shift. Primary objectives decide whether you win.' },
  { id: 'demand', term: 'demand', short: 'How much service people are asking for. It rises in surges and varies by place.' },
  { id: 'dependency', term: 'dependency', aliases: ['dependencies', 'depends on'], short: 'Something that equipment needs in order to work, such as power, cooling or a route to a server.' },
  { id: 'blame', term: 'blame', short: 'The line the game draws from a failing site back to the broken piece that caused it.' },
  { id: 'mttr', term: 'MTTR', aliases: ['mean time to repair'], short: 'Mean time to repair: the average time from a failure to its fix. Lower is better.' },
  { id: 'crew', term: 'crew', aliases: ['crews'], short: 'A repair team you send to a site. Travel takes time, and a crew can only be in one place.' },
  { id: 'redundancy', term: 'redundancy', aliases: ['redundant'], short: 'A spare path or unit that takes over when the main one fails. Shared parts can defeat it.' },
  { id: 'cascade', term: 'cascade', aliases: ['cascading failure', 'cascading'], short: 'One failure pushes load onto neighbours, which then fail too, and so on.' },
  { id: 'black-start', term: 'black start', aliases: ['black-start'], short: 'Restarting a dead grid from plants that can start without outside power.', mechanic: 'blackstart' },
  { id: 'load-shedding', term: 'load shedding', aliases: ['shed', 'shedding'], short: 'Deliberately cutting low-priority loads in a shortage so the important ones stay on.', mechanic: 'shedding' },
  { id: 'frequency', term: 'frequency', short: 'How fast the grid is cycling. It drops when demand exceeds supply, and equipment trips if it stays low.', mechanic: 'power' },
  { id: 'brownout', term: 'brownout', aliases: ['brownouts'], short: 'A long period of reduced voltage and frequency, not a full blackout.', mechanic: 'power' },
  { id: 'ups', term: 'UPS', aliases: ['uninterruptible power supply', 'battery backup'], short: 'A battery that keeps equipment running for seconds after the grid drops.', mechanic: 'backup' },
  { id: 'genset', term: 'generator', aliases: ['generators', 'genset', 'diesel generator'], short: 'A fuel-burning source of power. It takes time to start and stops when the fuel is gone.', mechanic: 'backup' },
  { id: 'failover', term: 'failover', aliases: ['fail over'], short: 'Switching to a standby path or unit when the main one fails.' },
  { id: 'scada', term: 'SCADA', aliases: ['supervisory control'], short: 'The network used to command grid and water equipment remotely. It needs power and links itself.', mechanic: 'scada' },
  { id: 'telemetry', term: 'telemetry', short: 'Live readings sent from equipment to the operations center. When it is cut, you see old data.', mechanic: 'monitoring' },
  { id: 'noc', term: 'NOC', aliases: ['network operations center', 'operations center'], short: 'The room your readings come from. If a site cannot reach it, you cannot see the site.', mechanic: 'monitoring' },
  { id: 'srlg', term: 'shared risk group', aliases: ['SRLG', 'shared route', 'shared risk'], short: 'Links that share a trench, tower or substation, so one event cuts all of them.', mechanic: 'srlg' },
  { id: 'load-balancer', term: 'load balancer', aliases: ['load balancers', 'balancer'], short: 'Spreads requests across several servers and skips the ones that fail a health check.', mechanic: 'lb' },
  { id: 'health-check', term: 'health check', aliases: ['health checks'], short: 'A periodic test that decides whether a server gets traffic. A slow server can still pass it.', mechanic: 'lb' },
  { id: 'cache', term: 'cache', aliases: ['caches', 'cached', 'caching'], short: 'A store of recent answers that spares the source. When it is cold, everything goes to the source.', mechanic: 'cache' },
  { id: 'garbage-collection', term: 'garbage collection', aliases: ['GC', 'garbage-collection'], short: 'A program pausing to free unused memory. Near full memory it pauses constantly and stops serving.', mechanic: 'memory' },
  { id: 'memory-leak', term: 'memory leak', aliases: ['leak'], short: 'A program that keeps taking memory and never returns it, until it crashes.', mechanic: 'memory' },
  { id: 'queue', term: 'queue', aliases: ['queues', 'queueing'], short: 'Requests waiting for a server. A long queue means long delays and wasted work.', mechanic: 'queues' },
  { id: 'throttling', term: 'throttling', aliases: ['throttle', 'throttles'], short: 'Slowing down on purpose: a hot machine to protect itself, or a service to refuse extra work.' },
  { id: 'replica', term: 'replica', aliases: ['replicas', 'follower', 'followers'], short: 'A copy of a database that can take over or serve reads.', mechanic: 'consensus' },
  { id: 'quorum', term: 'quorum', short: 'A majority of a cluster. Without it, the cluster refuses writes.', mechanic: 'consensus' },
  { id: 'leader-election', term: 'leader election', aliases: ['election'], short: 'The vote that picks which replica accepts writes. No writes happen while it runs.', mechanic: 'consensus' },
  { id: 'replication-lag', term: 'replication lag', aliases: ['lag'], short: 'How far a follower is behind its leader. A large lag means stale reads.', mechanic: 'replication' },
  { id: 'deadlock', term: 'deadlock', aliases: ['deadlocked'], short: 'Two or more writers each wait on the other, so none can continue.', mechanic: 'deadlock' },
  { id: 'scrub', term: 'scrub', aliases: ['scrubbing'], short: 'A check of stored data against hashes and replicas that repairs what is corrupt.', mechanic: 'integrity' },
  { id: 'certificate', term: 'certificate', aliases: ['certificates', 'cert', 'certs'], short: 'A signed proof of identity with an expiry date. An expired one makes others refuse the connection.', mechanic: 'certs' },
  { id: 'certificate-chain', term: 'certificate chain', aliases: ['trust chain', 'chain of trust'], short: 'The line of certificates from a service up to a root. A failure anywhere above breaks trust below.', mechanic: 'chain' },
  { id: 'intermediate-ca', term: 'intermediate CA', aliases: ['certificate authority', 'CA', 'issuing CA', 'issuer'], short: 'A certificate authority that signs service certificates on behalf of the root.', mechanic: 'chain' },
  { id: 'root-ca', term: 'root CA', aliases: ['root certificate'], short: 'The top of the chain, kept offline. Renewing under it needs a crew on site.', mechanic: 'chain' },
  { id: 'key-rotation', term: 'key rotation', aliases: ['rotate', 'rotation', 'session key', 'key age'], short: 'Replacing a session key before it wears out. It costs a burst of processing.', mechanic: 'keys' },
  { id: 'clock-skew', term: 'clock skew', aliases: ['clock offset', 'skew', 'clock drift', 'drift'], short: 'The difference between two clocks. Past a small limit, secure connections between them fail.', mechanic: 'time' },
  { id: 'holdover', term: 'holdover', short: 'How long a clock stays accurate after losing its time source, before it starts to drift.', mechanic: 'time' },
  { id: 'gps', term: 'GPS', short: 'Satellite timing signal. Time servers use it to stay accurate.', mechanic: 'time' },
  { id: 'handover', term: 'handover', short: 'A device switching from one tower to another. Overlapping coverage makes it possible.', mechanic: 'cells' },
  { id: 'fade', term: 'fade', aliases: ['signal fade'], short: 'Weather weakening a wireless or satellite link. Past a point, the link carries nothing.', mechanic: 'cells' },
  { id: 'subsea-cable', term: 'subsea cable', aliases: ['subsea cables', 'submarine cable'], short: 'A long cable between regions. Cables in one conduit fail together.', mechanic: 'international' },
  { id: 'wear', term: 'wear', short: 'Accumulated stress from heat and heavy load. Worn equipment fails more often until repaired.', mechanic: 'wear' },
  { id: 'cold-start', term: 'cold start', aliases: ['cold load'], short: 'The extra demand when power returns after a long outage and everything restarts at once.', mechanic: 'blackstart' },
  { id: 'utilisation', term: 'utilisation', aliases: ['utilization'], short: 'How much of its capacity something is using. Near or over 100%, it drops work.' },
];
