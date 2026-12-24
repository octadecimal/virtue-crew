// Which meetup Home shows first, and which sit under it (decision 4 of the design refresh plan).
import { day, minute, utcDate, zonedDate, zonedTime } from './schedule';

export type HomeReason = 'today' | 'replyNeeded' | 'upNext' | 'findingTime';

type HomeCandidate = {
  id: number | null; startDate: string; endDate: string; durationMinutes: number; planningTimeZone: string;
  confirmedStart: string | null; proposedStart: string | null; rsvp: 'yes' | 'maybe' | 'no' | null; seriesId?: number;
};

const calendarDate = (instant: number, zone: string) => new Date(zonedDate(instant, zone)).toISOString().slice(0, 10);

export function orderHomeMeetups<T extends HomeCandidate>(rows: T[], now: number, timeZone: string) {
  const timed = rows.map(meetup => {
    const value = meetup.confirmedStart ?? meetup.proposedStart;
    const start = value === null ? null : Date.parse(value);
    const going = meetup.rsvp === 'yes' || meetup.rsvp === 'maybe';
    const underWay = meetup.confirmedStart !== null && start! <= now && start! + meetup.durationMinutes * minute > now;
    // Steps (a) to (d) are 0 to 3. A call under way that was never answered is only listed, so it can be joined.
    let step: number | null = null;
    if (start === null) {
      if (meetup.endDate >= calendarDate(now, meetup.planningTimeZone)) step = 3;
    } else if (underWay) {
      if (going) step = 0;
      else if (meetup.rsvp === null) step = 4;
    } else if (start > now) {
      if (going) step = start - now <= day ? 0 : 2;
      else if (meetup.rsvp === null) step = 1;
    }
    return {
      meetup, step, start, underWay, time: start ?? zonedTime(utcDate(meetup.startDate), timeZone),
      date: start === null ? meetup.startDate : calendarDate(start, timeZone),
    };
  }).sort((a, b) => a.time - b.time || (a.meetup.id ?? 0) - (b.meetup.id ?? 0));

  // A series counts once: by a date under way that the member is going to, or else by its next date.
  // With no next date, an unanswered call under way stays listed.
  const ahead = new Set(timed.flatMap(row => row.start !== null && row.start > now ? row.meetup.seriesId ?? [] : []));
  const attending = new Map(timed.filter(row => row.underWay && row.step === 0 && row.meetup.seriesId)
    .map(row => [row.meetup.seriesId!, row]));
  const seen = new Set<number>();
  const candidates = timed.filter(row => {
    const series = row.meetup.seriesId;
    if (!series) return row.step !== null;
    if (seen.has(series)) return false;
    const chosen = attending.get(series);
    if (chosen ? chosen !== row : row.start === null || (row.start <= now && (row.step !== 4 || ahead.has(series)))) return false;
    seen.add(series);
    return row.step !== null;
  });

  const first = [0, 1, 2, 3].flatMap(step => candidates.filter(row => row.step === step))[0];
  const reason: HomeReason = first?.step === 1 ? 'replyNeeded' : first?.step === 3 ? 'findingTime'
    : first?.step === 0 && (first.underWay || first.date === calendarDate(now, timeZone)) ? 'today' : 'upNext';
  return {
    featured: first ? {
      meetup: first.meetup, reason,
      replyNeeded: first.step === 0 ? candidates.filter(row => row.step === 1).length : 0,
    } : null,
    // In the order Meetups lists them: by day, with timed meetups first.
    others: candidates.filter(row => row !== first)
      .sort((a, b) => a.date.localeCompare(b.date) || Number(a.start === null) - Number(b.start === null) || a.time - b.time)
      .map(row => row.meetup),
  };
}
