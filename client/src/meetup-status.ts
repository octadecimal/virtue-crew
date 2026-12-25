// Where a meetup stands for the viewer. The meetups list, Home, and the meetup page share these rules.
import { addDays, dateRange, meetupDateTime, shortDate, zonedInput, zonedInstants } from './time.ts';

export type MeetupStatusSource = {
  startDate: string; endDate: string; durationMinutes: number; planningTimeZone: string; organizerId: number;
  meetupType: 'inPerson' | 'virtual'; confirmedStart: string | null; proposedStart: string | null;
  rsvp: 'yes' | 'maybe' | 'no' | null; freeTimeCounted?: boolean; seriesFrequency?: 'daily' | 'weekly';
};
export type MeetupFilter = 'all' | 'replyNeeded' | 'going';
export type MeetupChipTone = 'need' | 'go' | 'wait';

export const historyLabels = {
  completed: 'Completed',
  proposalPassed: 'Proposal Time Passed',
  expired: 'Expired',
};
export type HistoryStatus = keyof typeof historyLabels;

export const meetupStart = (meetup: MeetupStatusSource) => meetup.confirmedStart ?? meetup.proposedStart;

export function canReplyToMeetup(meetup: MeetupStatusSource, now: number) {
  const start = meetupStart(meetup);
  return start !== null && Date.parse(start) > now;
}

export function meetupHistoryStatus(meetup: MeetupStatusSource, now: number): HistoryStatus | null {
  const start = meetupStart(meetup);
  if (start) {
    if (Date.parse(start) + meetup.durationMinutes * 60_000 > now) return null;
    return meetup.confirmedStart ? 'completed' : 'proposalPassed';
  }
  return meetup.endDate < zonedInput(now, meetup.planningTimeZone).date ? 'expired' : null;
}

// The order of these checks is the rule: the first one that matches names the chip.
export function meetupStatusChip(meetup: MeetupStatusSource, now: number, viewerId: number): {
  label: string; tone: MeetupChipTone;
} {
  const history = meetupHistoryStatus(meetup, now);
  if (history) return { label: historyLabels[history], tone: 'wait' };
  if (meetupStart(meetup)) {
    if (!canReplyToMeetup(meetup, now)) {
      return meetup.confirmedStart ? { label: 'Happening now', tone: 'go' } : { label: 'Proposal time passed', tone: 'wait' };
    }
    if (meetup.rsvp === null) return { label: 'Reply needed', tone: 'need' };
    if (meetup.rsvp === 'no') return { label: 'Can’t make it', tone: 'wait' };
    return { label: meetup.rsvp === 'yes' ? 'Going' : 'Maybe', tone: 'go' };
  }
  if (meetup.organizerId === viewerId) return { label: 'Pick a time', tone: 'need' };
  return meetup.freeTimeCounted ? { label: 'Finding a time', tone: 'wait' } : { label: 'Add free time', tone: 'wait' };
}

export function matchesMeetupFilter(meetup: MeetupStatusSource, filter: MeetupFilter, now: number) {
  if (filter === 'all') return true;
  if (filter === 'replyNeeded') return meetup.rsvp === null && canReplyToMeetup(meetup, now);
  return (meetup.rsvp === 'yes' || meetup.rsvp === 'maybe') && !meetupHistoryStatus(meetup, now)
    && (meetup.confirmedStart !== null || canReplyToMeetup(meetup, now));
}

/** The calendar day a meetup is listed under: its start in the viewer's zone, or its first planned date. */
export function meetupDay(meetup: MeetupStatusSource, timeZone?: string) {
  const start = meetupStart(meetup);
  return start ? zonedInput(start, timeZone).date : meetup.startDate;
}

export function meetupTime(meetup: MeetupStatusSource) {
  return Date.parse(meetupStart(meetup)
    ?? zonedInstants(meetup.endDate, '23:59', meetup.planningTimeZone).at(-1) ?? `${meetup.endDate}T23:59:00Z`);
}

export function compareMeetupDates(a: MeetupStatusSource, b: MeetupStatusSource, timeZone?: string) {
  return meetupDay(a, timeZone).localeCompare(meetupDay(b, timeZone))
    || Number(!meetupStart(a)) - Number(!meetupStart(b))
    || meetupTime(a) - meetupTime(b);
}

/** This Week is the seven days counting today, plus anything already under way. */
export function groupMeetupsByWeek<T extends MeetupStatusSource>(meetups: T[], now: number, timeZone?: string) {
  const last = addDays(zonedInput(now, timeZone).date, 6);
  return {
    thisWeek: meetups.filter(meetup => meetupDay(meetup, timeZone) <= last),
    later: meetups.filter(meetup => meetupDay(meetup, timeZone) > last),
  };
}

export function meetupTimeLine(meetup: MeetupStatusSource, { now, timeZone, brief }: {
  now: number; timeZone?: string;
  // For a narrow column: today and tomorrow by name, and neither the type nor the series.
  brief?: boolean;
}) {
  const start = meetupStart(meetup);
  const { startDate, endDate } = meetup;
  const today = new Date(now);
  let when: string;
  if (start) {
    when = meetupDateTime(start, { timeZone, planningTimeZone: meetup.planningTimeZone, now: today, weekdayOnly: true });
  } else if (startDate !== endDate) {
    when = dateRange(startDate, endDate, { showWeekday: true, now: today });
  } else {
    const full = shortDate(startDate, { showWeekday: true, now: today });
    // The date block already shows the month and day.
    when = /\d{4}/.test(full) ? full : full.slice(0, full.indexOf(','));
  }
  if (brief && (start || startDate === endDate)) {
    const day = meetupDay(meetup, timeZone);
    const current = zonedInput(now, timeZone).date;
    const name = day === current ? 'Today' : day === addDays(current, 1) && 'Tomorrow';
    if (name) when = [name, ...when.split(' · ').slice(1)].join(' · ');
  }
  return [
    when,
    !start ? 'Time to come' : !meetup.confirmedStart && 'proposed',
    !brief && meetup.meetupType === 'virtual' && 'Virtual',
    !brief && meetup.seriesFrequency && `Recurs ${meetup.seriesFrequency === 'daily' ? 'Daily' : 'Weekly'}`,
  ].filter(Boolean).join(' · ');
}
