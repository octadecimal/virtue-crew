import { BadRequestException } from '@nestjs/common';

export const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const pacificOffset = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  timeZoneName: 'longOffset',
});

function utcDate(value: unknown) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const instant = new Date(value + 'T00:00:00.000Z');
    if (Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === value) {
      return instant.getTime();
    }
  }
  throw new BadRequestException('Enter a valid date.');
}

function localMidnight(utc: number) {
  const offset = pacificOffset.formatToParts(utc + 8 * hour).find(part => part.type === 'timeZoneName')?.value;
  const match = offset?.match(/^GMT([+-])(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) throw new Error('Pacific time offset could not be determined.');
  const [, sign, hours, minutes, seconds = '0'] = match;
  return utc - (sign === '-' ? -1 : 1) * (Number(hours) * hour + Number(minutes) * minute + Number(seconds) * 1000);
}

export function dateBounds(startDate: unknown, endDate: unknown) {
  const start = utcDate(startDate);
  const end = utcDate(endDate);
  if (end < start) throw new BadRequestException('End date must be on or after the start date.');
  return { start: localMidnight(start), end: localMidnight(end + day) };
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

function mergeWindows(windows: Window[]) {
  const merged: Window[] = [];
  for (const window of [...windows].sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && window.start <= last.end) last.end = Math.max(last.end, window.end);
    else merged.push({ ...window });
  }
  return merged;
}

interface Suggestion extends Window {
  count: number;
  includesMe: boolean;
}

export function suggest(windowsByMember: Map<number, Window[]>, memberId: number, duration: number, now: number) {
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

  const choices: Suggestion[] = [];
  while (choices.length < 3) {
    let best: Suggestion | undefined;
    const taken = [...choices].sort((a, b) => a.start - b.start);
    for (const segment of segments) {
      if (best && segment.count <= best.count) continue;
      let start = segment.start;
      for (const choice of taken) {
        if (start + duration <= choice.start) break;
        if (start < choice.end) start = choice.end;
      }
      if (start < segment.end) best = { ...segment, start, end: start + duration };
    }
    if (!best) break;
    choices.push(best);
  }
  return choices.map(choice => ({ ...isoWindow(choice), count: choice.count, includesMe: choice.includesMe }));
}
