import { BadRequestException } from '@nestjs/common';

export const minute = 60_000;
const hour = 60 * minute;
export const day = 24 * hour;
export const pacificZone = 'America/Los_Angeles';
const pacificOffset = new Intl.DateTimeFormat('en-US', {
  timeZone: pacificZone,
  timeZoneName: 'longOffset',
});
const meetupTime = new Intl.DateTimeFormat('en-US', {
  timeZone: pacificZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});

export function formatMeetupTime(instant: number) {
  return meetupTime.format(instant);
}

export function utcDate(value: unknown) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const instant = new Date(value + 'T00:00:00.000Z');
    if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value) {
      return instant.getTime();
    }
  }
  throw new BadRequestException('Enter a valid date.');
}

function offsetAt(instant: number) {
  const offset = pacificOffset.formatToParts(instant).find(part => part.type === 'timeZoneName')?.value;
  const match = offset?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new Error('Pacific time offset could not be determined.');
  const [, sign, hours, minutes, seconds = '0'] = match;
  return (sign === '-' ? -1 : 1) * (Number(hours) * hour + Number(minutes) * minute + Number(seconds) * 1000);
}

export function pacificTime(wallTime: number) {
  const first = wallTime - offsetAt(wallTime);
  const second = wallTime - offsetAt(wallTime + day);
  if (first === second) return first;
  // Choose the first occurrence in a fall overlap and shift forward across a spring gap.
  const earlier = Math.min(first, second);
  return earlier + offsetAt(earlier) === wallTime ? earlier : Math.max(first, second);
}

export function pacificDate(instant: number) {
  const wallTime = instant + offsetAt(instant);
  return Math.floor(wallTime / day) * day;
}

export function optionalTimeZone(value: unknown) {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && value.length <= 64 && /^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
    } catch {
      // Intl rejects unknown IANA identifiers.
    }
  }
  throw new BadRequestException('Choose a valid time zone.');
}

export function wallMinute(instant: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23',
  }).formatToParts(instant);
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(({ type, value }) => [type, Number(value)]));
  return Date.UTC(year, month - 1, day, hour, minute);
}

export function dateBounds(startDate: unknown, endDate: unknown) {
  const start = utcDate(startDate);
  const end = utcDate(endDate);
  if (end < start) throw new BadRequestException('End date must be on or after the start date.');
  return { start: pacificTime(start), end: pacificTime(end + day) };
}

export function timestamp(value: unknown) {
  const match = typeof value === 'string' ? value.match(
    /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,3}))?Z$/,
  ) : null;
  if (match) {
    const iso = `${match[1]}.${(match[2] ?? '').padEnd(3, '0')}Z`;
    const date = new Date(iso);
    if (Number.isFinite(date.getTime()) && date.toISOString() === iso) return date.getTime();
  }
  throw new BadRequestException('Enter a valid UTC time.');
}

export interface Window {
  start: number;
  end: number;
}

export function isoWindow({ start, end }: Window) {
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
}

export function mergeWindows(windows: Window[]) {
  const merged: Window[] = [];
  for (const window of [...windows].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else merged.push({ ...window });
  }
  return merged;
}

export interface Suggestion extends Window {
  count: number;
  includesMe: boolean;
}

export function suggestionSegments(windowsByMember: Map<number, Window[]>, memberId: number, duration: number, now: number) {
  const nextMinute = (Math.floor(now / minute) + 1) * minute;
  const events = new Map<number, { count: number; mine: number }>();
  for (const [id, windows] of windowsByMember) {
    for (const window of mergeWindows(windows)) {
      const { end } = window;
      const start = window.start <= now ? nextMinute : window.start;
      const latestStart = end - duration;
      if (latestStart < start) continue;
      // A start exactly one duration before a window closes is still valid.
      for (const [time, delta] of [[start, 1], [latestStart + 1, -1]]) {
        const event = events.get(time) ?? { count: 0, mine: 0 };
        event.count += delta;
        if (id === memberId) event.mine += delta;
        events.set(time, event);
      }
    }
  }

  const segments: Suggestion[] = [];
  let count = 0;
  let mine = 0;
  let previous = 0;
  for (const [time, change] of [...events].sort(([a], [b]) => a - b)) {
    if (count) segments.push({ start: previous, end: time, count, includesMe: mine > 0 });
    count += change.count;
    mine += change.mine;
    previous = time;
  }

  return segments;
}

export function bestSuggestion(segments: Suggestion[], taken: Suggestion[], duration: number, stop: number) {
  let best: Suggestion | undefined;
  for (const segment of segments) {
    if (segment.start >= stop) break;
    if (best && segment.count <= best.count) continue;
    let start = segment.start;
    for (const choice of taken) {
      if (start + duration <= choice.start) break;
      if (start < choice.end) start = choice.end;
    }
    if (start < Math.min(segment.end, stop)) best = { ...segment, start, end: start + duration };
  }
  return best;
}
