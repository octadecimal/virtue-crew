import { BadRequestException } from '@nestjs/common';
import { setImmediate } from 'node:timers/promises';
import type { EntityManager } from 'typeorm';
import { object } from './input';
import {
  bestSuggestion, day, isoWindow, mergeWindows, minute, pacificDate, pacificTime, suggestionSegments, timestamp,
  utcDate, type Suggestion, type Window,
} from './schedule';

interface Exception {
  date: string;
  start: string | null;
  end: string | null;
}

interface Rule {
  days: number[];
  start: string;
  end: string;
  exceptions: Exception[];
}

function clock(value: unknown) {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new BadRequestException('Enter a valid time of day.');
  }
  return value;
}

function hours(start: unknown, end: unknown) {
  const window = { start: clock(start), end: clock(end) };
  if (window.start === window.end) throw new BadRequestException('Start and end must be different.');
  return window;
}

export function parseWindows(raw: unknown) {
  if (!Array.isArray(raw)) throw new BadRequestException('Send a list of dated windows.');
  return raw.map(value => {
    const body = object(value);
    const start = timestamp(body.start);
    const end = timestamp(body.end);
    if (start >= end) throw new BadRequestException('End must be after start.');
    return { start, end };
  });
}

export function parseWeekly(raw: unknown): Rule[] {
  if (!Array.isArray(raw)) throw new BadRequestException('Send a list of weekly rules.');
  return raw.map(value => {
    const rule = object(value);
    const days = rule.days;
    if (!Array.isArray(days) || !days.length || new Set(days).size !== days.length ||
        days.some(day => typeof day !== 'number' || !Number.isInteger(day) || day < 0 || day > 6)) {
      throw new BadRequestException('Choose one or more distinct days of the week.');
    }
    if (!Array.isArray(rule.exceptions)) throw new BadRequestException('Send a list of rule exceptions.');
    const dates = new Set<number>();
    return {
      days,
      ...hours(rule.start, rule.end),
      exceptions: rule.exceptions.map(value => {
        const { date, start, end } = object(value);
        const instant = utcDate(date);
        if (!days.includes(new Date(instant).getUTCDay()) || dates.has(instant)) {
          throw new BadRequestException('Choose a distinct date on a selected weekday for each exception.');
        }
        dates.add(instant);
        return { date: date as string, ...(start === null && end === null ? { start, end } : hours(start, end)) };
      }),
    };
  });
}

export function partitionWeeklyRules(rules: Rule[], comparison: Rule[]) {
  const key = ({ days, start, end, exceptions }: Rule) => JSON.stringify([
    [...days].sort(), start, end, [...exceptions].sort((a, b) => a.date.localeCompare(b.date)),
  ]);
  const keys = comparison.map(key);
  const matched: Rule[] = [];
  const unmatched: Rule[] = [];
  for (const rule of rules) {
    const index = keys.indexOf(key(rule));
    if (index === -1) {
      unmatched.push(rule);
    } else {
      keys.splice(index, 1);
      matched.push(rule);
    }
  }
  return { matched, unmatched };
}

interface WeeklyRecord {
  id: number;
  weekly_availability: string;
}

function clockOffset(clock: string) {
  return (Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3))) * minute;
}

function ruleHours({ start, end }: Pick<Rule, 'start' | 'end'> | Exception) {
  if (start === null || end === null) return null;
  return { start: clockOffset(start), end: clockOffset(end) + (end < start ? day : 0) };
}

function compileRule(rule: Rule) {
  const hours = ruleHours(rule);
  const days = new Map(rule.days.map(day => [day, { day, hours, exceptions: new Map<number, Window | null>() }]));
  for (const exception of rule.exceptions) {
    const date = utcDate(exception.date);
    days.get(new Date(date).getUTCDay())?.exceptions.set(date, ruleHours(exception));
  }
  return [...days.values()];
}

type CompiledRule = ReturnType<typeof compileRule>[number];
type Schedules = Map<number, { dated: Window[]; weekly: CompiledRule[] }>;

function* weeklyWindows(weekly: CompiledRule[], bounds: Window) {
  const first = pacificDate(bounds.start) - day;
  const last = pacificDate(bounds.end - 1);
  const weekday = new Date(first).getUTCDay();
  for (const rule of weekly) {
    for (let date = first + ((rule.day - weekday + 7) % 7) * day; date <= last; date += 7 * day) {
      const hours = rule.exceptions.get(date);
      const occurrence = hours === undefined ? rule.hours : hours;
      if (occurrence === null) continue;
      const start = Math.max(bounds.start, pacificTime(date + occurrence.start));
      const end = Math.min(bounds.end, pacificTime(date + occurrence.end));
      if (start < end) yield { start, end };
    }
  }
}

export async function activeAvailability(db: EntityManager, members: WeeklyRecord[], bounds: Window): Promise<Schedules> {
  const rows = await db.query<(Window & { member_id: number })[]>(`
    SELECT a.member_id, a.start, a.end
    FROM member_availability a JOIN members m ON m.id = a.member_id
    WHERE m.active = 1 AND a.start < ? AND a.end > ?
  `, [bounds.end, bounds.start]);
  const schedules: Schedules = new Map(members.map(({ id, weekly_availability }) =>
    [id, { dated: [], weekly: (JSON.parse(weekly_availability) as Rule[]).flatMap(compileRule) }]));
  for (const { member_id, start, end } of rows) {
    schedules.get(member_id)?.dated.push({ start, end });
  }
  return schedules;
}

export async function proposalScheduleFits(db: EntityManager, member: WeeklyRecord, proposals: (Window & { id: number })[]) {
  const ordered = proposals.sort((a, b) => a.start - b.start);
  const fits = new Map<number, boolean>();
  if (!ordered.length) return fits;

  const first = ordered[0].start;
  const last = ordered.reduce((end, proposal) => Math.max(end, proposal.end), first);
  const dated = mergeWindows(await db.query<Window[]>(`
    SELECT start, end FROM member_availability WHERE member_id = ? AND start < ? AND end > ?
  `, [member.id, last, first]));
  const weekly = (JSON.parse(member.weekly_availability) as Rule[]).flatMap(compileRule);

  let firstDated = 0;
  for (const proposal of ordered) {
    while (firstDated < dated.length && dated[firstDated].end <= proposal.start) firstDated++;
    const windows = [...weeklyWindows(weekly, proposal)];
    for (let index = firstDated; index < dated.length && dated[index].start < proposal.end; index++) {
      windows.push(dated[index]);
    }
    fits.set(proposal.id, mergeWindows(windows).some(window =>
      window.start <= proposal.start && window.end >= proposal.end,
    ));
  }
  return fits;
}

export function availableMembers(schedules: Schedules, bounds: Window) {
  const available = new Set<number>();
  for (const [id, { dated, weekly }] of schedules) {
    if (dated.some(window => window.start < bounds.end && window.end > bounds.start) ||
      (weekly.length && !weeklyWindows(weekly, bounds).next().done)) {
      available.add(id);
    }
  }
  return available;
}

function windowsDuring(schedules: Schedules, bounds: Window) {
  const windows = new Map<number, Window[]>();
  for (const [id, { dated, weekly }] of schedules) {
    const entries = weekly.length ? [...weeklyWindows(weekly, bounds)] : [];
    for (const window of dated) {
      const start = Math.max(window.start, bounds.start);
      const end = Math.min(window.end, bounds.end);
      if (start < end) entries.push({ start, end });
    }
    if (entries.length) windows.set(id, entries);
  }
  return windows;
}

export function bestDailySuggestion(schedules: Schedules, bounds: Window, organizer: number, duration: number, now: number) {
  const segments = suggestionSegments(windowsDuring(schedules, bounds), organizer, duration, now)
    .filter(segment => segment.includesMe);
  return bestSuggestion(segments, [], duration, bounds.end);
}

export function suggestionDetails({ start, end, count, includesMe }: Suggestion) {
  return { ...isoWindow({ start, end }), count, includesMe };
}

function suggestionCeiling(schedules: Schedules, bounds: Window, organizer: number, duration: number) {
  const week = 7 * day;
  const repeating = new Map<number, Window[]>();
  let datedCount = 0;
  for (const [id, { dated, weekly }] of schedules) {
    if (dated.some(window => window.start < bounds.end && window.end > bounds.start)) {
      datedCount++;
      continue;
    }
    const entries: Window[] = [];
    for (const rule of weekly) {
      for (const hours of [rule.hours, ...rule.exceptions.values()]) {
        if (!hours) continue;
        const start = rule.day * day + hours.start;
        // Pacific offsets range from UTC−8 to UTC−7, so this also covers DST transitions.
        const end = rule.day * day + hours.end + 60 * minute;
        entries.push({ start, end }, { start: start + week, end: end + week });
        if (end > week) entries.push({ start: 0, end: end - week });
      }
    }
    if (entries.length) repeating.set(id, entries);
  }
  const needsWeeklyOrganizer = repeating.has(organizer);
  const overlap = suggestionSegments(repeating, organizer, duration, -minute)
    .filter(segment => !needsWeeklyOrganizer || segment.includesMe)
    .reduce((most, segment) => Math.max(most, segment.count), 0);
  return needsWeeklyOrganizer && !overlap ? 0 : datedCount + overlap;
}

export async function meetupSuggestions(schedules: Schedules, bounds: Window, organizer: number, duration: number, now: number) {
  const schedule = schedules.get(organizer);
  if (!schedule?.weekly.length && !schedule?.dated.length) return [];
  if (!schedule.weekly.length) {
    bounds = schedule.dated.reduce(({ start, end }, window) => ({
      start: Math.min(start, Math.max(bounds.start, window.start)),
      end: Math.max(end, Math.min(bounds.end, window.end)),
    }), { start: bounds.end, end: bounds.start });
  }
  const first = Math.max(bounds.start, now);
  const last = bounds.end - duration + 1;
  if (first >= last) return [];

  const choices: Suggestion[] = [];
  const chunkDuration = 28 * day;
  const useChunks = [...schedules.values()].some(schedule => schedule.weekly.length > 0);
  const firstStop = useChunks ? Math.min(first + chunkDuration, last) : last;
  const limit = firstStop < last ? suggestionCeiling(schedules, { start: first, end: bounds.end }, organizer, duration) : 0;
  if (firstStop < last && !limit) return [];
  const segments = (start: number, stop: number) => suggestionSegments(
    windowsDuring(schedules, { start, end: Math.min(stop + duration, bounds.end) }), organizer, duration, now,
  ).filter(segment => segment.includesMe);
  const firstSegments = segments(first, firstStop);
  while (choices.length < 3) {
    const taken = [...choices].sort((a, b) => a.start - b.start);
    let best = bestSuggestion(firstSegments, taken, duration, firstStop);
    for (let start = firstStop; start < last && best?.count !== limit; start += chunkDuration) {
      // Keep memory bounded and let other requests run while unusually long spans are scanned.
      await setImmediate();
      const stop = Math.min(start + chunkDuration, last);
      const candidate = bestSuggestion(segments(start, stop), taken, duration, stop);
      if (candidate && (!best || candidate.count > best.count)) best = candidate;
    }
    if (!best) break;
    choices.push(best);
  }
  return choices.map(suggestionDetails);
}
