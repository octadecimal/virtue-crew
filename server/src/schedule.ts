import { BadRequestException } from '@nestjs/common';

export const minute = 60_000;
const hour = 60 * minute;
export const day = 24 * hour;
export const legacyTimeZone = 'America/Los_Angeles';
const offsetFormats = new Map<string, Intl.DateTimeFormat>();

export function parseTimeZone(value: unknown) {
  if (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_+.\/-]{0,79}$/.test(value)) {
    try {
      return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
    }
  }
  throw new BadRequestException('Choose a valid time zone.');
}

export function formatMeetupTime(instant: number, timeZone: string) {
  const time = new Intl.DateTimeFormat('en-US', {
    timeZone, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }).format(instant);
  return `${time} (${timeZone})`;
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

function offsetAt(instant: number, timeZone: string) {
  let format = offsetFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' });
    offsetFormats.set(timeZone, format);
  }
  const offset = format.formatToParts(instant).find(part => part.type === 'timeZoneName')?.value;
  if (offset === 'GMT') return 0;
  const match = offset?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new Error(`Time offset could not be determined for ${timeZone}.`);
  const [, sign, hours, minutes, seconds = '0'] = match;
  return (sign === '-' ? -1 : 1) * (Number(hours) * hour + Number(minutes) * minute + Number(seconds) * 1000);
}

export function zonedTime(wallTime: number, timeZone: string) {
  const first = wallTime - offsetAt(wallTime - day, timeZone);
  const second = wallTime - offsetAt(wallTime + day, timeZone);
  if (first === second) return first;
  // Choose the first occurrence in a fall overlap and shift forward across a spring gap.
  const earlier = Math.min(first, second);
  return earlier + offsetAt(earlier, timeZone) === wallTime ? earlier : Math.max(first, second);
}

export function zonedDate(instant: number, timeZone: string) {
  const wallTime = instant + offsetAt(instant, timeZone);
  return Math.floor(wallTime / day) * day;
}

export function optionalTimeZone(value: unknown) {
  return value === undefined ? undefined : parseTimeZone(value);
}

export function wallMinute(instant: number, timeZone: string) {
  return Math.floor((instant + offsetAt(instant, timeZone)) / minute) * minute;
}

export function clockMinute(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
}

export function localClockMinute(instant: number, timeZone: string) {
  return ((wallMinute(instant, timeZone) % day + day) % day) / minute;
}

export function inQuietHours(instant: number, timeZone: string, from: string | null, until: string | null) {
  if (from === null || until === null) return 0;
  const local = localClockMinute(instant, timeZone);
  const start = clockMinute(from);
  const end = clockMinute(until);
  return Number(start < end ? local >= start && local < end : local >= start || local < end);
}

export function dateBounds(startDate: unknown, endDate: unknown, timeZone: string) {
  const start = utcDate(startDate);
  const end = utcDate(endDate);
  if (end < start) throw new BadRequestException('End date must be on or after the start date.');
  return { start: zonedTime(start, timeZone), end: zonedTime(end + day, timeZone) };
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
