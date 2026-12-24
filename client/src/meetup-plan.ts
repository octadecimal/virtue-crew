import type { MeetupType } from '../../server/src/meetup-limits.ts';

export const meetupLengths = [[30, '30 min'], [60, '1 hour'], [120, '2 hours']] as const;

// The time picked in the planning form: one from a list, or one the member typed.
export type TimePick =
  | { kind: 'listed'; start: string; nearby: boolean }
  // `acknowledged` names the preview the member said they are available for.
  | { kind: 'other'; date?: string; time: string; occurrence: string; acknowledged?: string };

export type MeetupForm = {
  title: string;
  description: string;
  welcomeNote: string;
  meetingSpot: string;
  meetingAddress: string;
  meetupType: MeetupType;
  date: string;
  durationMinutes: string;
};

export type MeetupDraftValues = {
  form: MeetupForm; otherLength: boolean; repeat: 'none' | 'daily' | 'weekly'; ends: 'never' | 'date'; endDate: string;
  pick?: TimePick; more: boolean;
};

// Held in memory by the signed-in part of the app, so it goes when the session ends or the page reloads.
export type MeetupDrafts = Map<string, MeetupDraftValues>;

export function meetupDraftKey(memberId: number, source: { duplicate?: number; idea?: number } = {}) {
  return `${memberId}:${source.idea ? `idea:${source.idea}` : source.duplicate ? `duplicate:${source.duplicate}` : 'new'}`;
}

export type PlanState = {
  review?: 'dates' | 'meetup';
  hasDate: boolean;
  validLength: boolean;
  // Absent until a time is chosen.
  start?: string;
  checking: boolean;
  failed: boolean;
  needsOccurrence: boolean;
  needsAcknowledgment: boolean;
};

export type PlanQuestion = 'day' | 'length' | 'time' | 'occurrence' | 'acknowledgment' | 'retry';

export type PlanStep = { label: string } & (
  | { kind: 'ask'; question: PlanQuestion }
  | { kind: 'wait' | 'review' | 'propose' }
);

// What the form's one button says, and what pressing it does next.
export function planStep(state: PlanState, name: (start: string) => string): PlanStep {
  const missing = !state.hasDate ? 'day' : !state.validLength ? 'length' : !state.start ? 'time' : undefined;
  if (missing) return { label: 'Pick a Time to Continue', kind: 'ask', question: missing };
  const label = state.review === 'dates' ? 'Review Dates' : state.review === 'meetup' ? 'Review Meetup'
    : `Propose ${name(state.start!)}`;
  if (state.needsOccurrence) return { label, kind: 'ask', question: 'occurrence' };
  if (state.failed) return { label, kind: 'ask', question: 'retry' };
  if (state.checking) return { label, kind: 'wait' };
  if (state.needsAcknowledgment) return { label, kind: 'ask', question: 'acknowledgment' };
  return { label, kind: state.review ? 'review' : 'propose' };
}
