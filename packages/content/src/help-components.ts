/**
 * Help text for node types and link kinds. See help.ts for the schema and
 * the rules: lines tagged with a mechanic only show once it is introduced.
 */
import type { ComponentHelp } from './help.ts';

export const COMPONENT_HELP: Record<string, ComponentHelp> = {
  exchange: {
    purpose: 'Switches telephone calls between the districts wired to it.',
    thinking: 'When several districts go quiet at once, check what they share before checking each one.',
    readings: [
      { title: 'Load', text: 'Calls in progress against capacity. Above 100%, new calls are refused.' },
    ],
    faults: [
      { title: 'Hardware failure', text: 'Every district behind it loses service at once.' },
      { title: 'Overload', text: 'Too many calls: service degrades for everyone, not just one district.' },
      { title: 'No power', text: 'Goes dark with the grid unless backup carries it.', mechanic: 'power' },
    ],
    recovery: [
      { title: 'Repair', text: 'Send a crew. Physical damage always needs one on site.' },
      { title: 'Reboot', text: 'Clears a stuck state remotely, but drops every call for a few seconds.' },
    ],
  },
};

export const LINK_HELP: Record<string, ComponentHelp> = {
  copper: {
    purpose: 'A telephone line between two points. Cheap, short range, sensitive to weather.',
    thinking: 'A quiet district with a healthy exchange usually means the line between them.',
    faults: [
      { title: 'Cut', text: 'Everything that only reached the network through this line loses service.' },
    ],
    recovery: [
      { title: 'Repair', text: 'Send a crew to the line; it is fixed where it broke.' },
    ],
  },
};
