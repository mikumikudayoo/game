/**
 * Short explanations for status reasons, objectives, mechanics, events and
 * glossary terms. See help.ts for the schema.
 */
import { Reason } from '@entropy/engine';
import type { EventKind, MechanicHelp, ObjectiveKind, ReasonHelp, TermHelp } from './help.ts';

export const REASON_HELP: Partial<Record<number, ReasonHelp>> = {
  [Reason.LinkDown]: {
    meaning: 'The line is cut or switched open; nothing crosses it.',
    cause: 'This is usually the root cause for whatever sits behind it.',
    fix: 'Repair it with a crew, or route around it if there is another path.',
  },
};

export const OBJECTIVE_HELP: Partial<Record<ObjectiveKind, string>> = {
  uptime: 'The share of demand you served over the whole shift, weighted by how much each place needs. Brief outages cost little; long ones add up.',
};

export const MECHANIC_HELP: Record<string, MechanicHelp> = {
  basics: {
    idea: 'Districts need a working path to an exchange. A break anywhere on that path silences everyone behind it.',
    lookFor: 'Follow a quiet district back toward the exchange until you find the broken piece.',
  },
};

export const EVENT_HELP: Partial<Record<EventKind, string>> = {
  cut: 'A line is severed. Service behind it stops until a crew repairs it.',
};

export const GLOSSARY: TermHelp[] = [
  { id: 'root-cause', term: 'root cause', aliases: ['root'], short: 'The failure that started a chain. Fix it and the symptoms downstream recover on their own.' },
  { id: 'symptom', term: 'symptom', aliases: ['symptoms'], short: 'Something failing only because something it depends on failed.' },
];
