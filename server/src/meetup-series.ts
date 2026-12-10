import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import type { MeetupType } from './meetup-limits';
import { day, minute, utcDate, wallMinute, zonedDate, zonedTime } from './schedule';

const week = 7 * day;
const horizon = 8 * week;
export const seriesDate = (wall: number) => new Date(wall).toISOString().slice(0, 10);
export const seriesWallTime = (start: number, zone: string) =>
  wallMinute(start, zone) + ((start % minute + minute) % minute);

export type SeriesFrequency = 'daily' | 'weekly';

const seriesInterval = (frequency: SeriesFrequency) => frequency === 'daily' ? day : week;

export interface MeetupSeries {
  id: number;
  organizer_id: number;
  creation_hash: string;
  creation_result: string | null;
  revision: number;
  title: string;
  description: string | null;
  welcome_note: string | null;
  meetup_type: MeetupType;
  meeting_spot: string | null;
  meeting_address: string | null;
  planning_time_zone: string;
  duration_minutes: number;
  frequency: SeriesFrequency;
  first_date: string;
  anchor_wall: number;
  anchor_ordinal: number;
  end_date: string | null;
  next_ordinal: number;
  stop_before_ordinal: number | null;
}

type SeriesRule = Pick<MeetupSeries, 'frequency' | 'anchor_wall' | 'anchor_ordinal' | 'planning_time_zone' | 'duration_minutes' | 'end_date'>;

export function seriesSlot(rule: SeriesRule, ordinal: number) {
  const wall = rule.anchor_wall + (ordinal - rule.anchor_ordinal) * seriesInterval(rule.frequency);
  if (Math.abs(wall) > 8.64e15 - 2 * day) return null;
  const date = seriesDate(wall);
  if (rule.end_date !== null && date > rule.end_date) return null;
  const zone = rule.planning_time_zone;
  const start = zonedTime(wall, zone);
  const end = start + rule.duration_minutes * minute;
  return {
    start, end, date, ordinal, adjusted: seriesWallTime(start, zone) !== wall,
    start_date: seriesDate(zonedDate(start, zone)),
    end_date: seriesDate(zonedDate(end - 1, zone)),
  };
}

type GenerationRule = SeriesRule & Pick<MeetupSeries, 'first_date' | 'next_ordinal' | 'stop_before_ordinal'>;

export function upcomingSlots(rule: GenerationRule, now: number) {
  const today = zonedDate(now, rule.planning_time_zone);
  const anchorDate = utcDate(seriesDate(rule.anchor_wall));
  const limit = seriesDate(Math.max(utcDate(rule.first_date), today) + horizon);
  // Use local dates to jump past elapsed slots without enumerating a backlog.
  const interval = seriesInterval(rule.frequency);
  let ordinal = Math.max(rule.next_ordinal, rule.anchor_ordinal + Math.ceil((today - anchorDate) / interval));
  const slots: NonNullable<ReturnType<typeof seriesSlot>>[] = [];
  for (; rule.stop_before_ordinal === null || ordinal < rule.stop_before_ordinal; ordinal++) {
    // A re-anchor can put the original horizon well beyond the next eight weeks.
    if (slots.length === horizon / interval) break;
    const slot = seriesSlot(rule, ordinal);
    if (!slot || slot.date >= limit) break;
    if (slot.start > now) slots.push(slot);
  }
  return { slots, nextOrdinal: ordinal };
}

function slotOrdinals(rule: SeriesRule, start: number) {
  const localDay = zonedDate(start, rule.planning_time_zone);
  const anchorDay = utcDate(seriesDate(rule.anchor_wall));
  const ordinal = rule.anchor_ordinal + Math.floor((localDay - anchorDay) / seriesInterval(rule.frequency));
  // A clock change can move a late-night start to the following local date.
  return [ordinal, ordinal - 1];
}

export function isUngeneratedSlot(rule: GenerationRule, start: number, reserved?: ReadonlySet<number>) {
  return slotOrdinals(rule, start).some(candidate => candidate >= rule.next_ordinal
    && (rule.stop_before_ordinal === null || candidate < rule.stop_before_ordinal)
    && !reserved?.has(candidate)
    && seriesSlot(rule, candidate)?.start === start);
}

type Slot = NonNullable<ReturnType<typeof seriesSlot>>;
type SeriesTemplate = Pick<MeetupSeries, 'title' | 'description' | 'welcome_note' | 'meeting_spot' | 'meeting_address'
  | 'end_date' | 'anchor_wall' | 'anchor_ordinal' | 'duration_minutes'>;

async function savedRanges(db: EntityManager, series: MeetupSeries) {
  const rows = await db.query<{ before_ordinal: number; template: string }[]>(`
    SELECT before_ordinal, template FROM meetup_series_rules WHERE series_id = ? ORDER BY before_ordinal
  `, [series.id]);
  return rows.map(row => ({ before: row.before_ordinal, template: JSON.parse(row.template) as SeriesTemplate }));
}

export async function seriesTemplateAt(db: EntityManager, series: MeetupSeries, ordinal: number) {
  const range = (await savedRanges(db, series)).find(range => ordinal < range.before);
  return range ? { ...series, ...range.template } : series;
}

export async function updateSeriesSuffix(db: EntityManager, series: MeetupSeries, ordinal: number, patch: Partial<SeriesTemplate>) {
  const ranges = await savedRanges(db, series);
  const entries = Object.entries(patch) as [keyof SeriesTemplate, SeriesTemplate[keyof SeriesTemplate]][];
  const changes = (template: SeriesTemplate) => entries.some(([field, value]) => template[field] !== value);
  if (!changes(series) && !ranges.some(range => range.before > ordinal && changes(range.template))) return false;
  const save = (before: number, template: SeriesTemplate) => db.query(`
    INSERT INTO meetup_series_rules(series_id, before_ordinal, template) VALUES (?, ?, ?)
    ON CONFLICT(series_id, before_ordinal) DO UPDATE SET template = excluded.template
  `, [series.id, before, JSON.stringify(template)]);
  const old = { ...series, ...ranges.find(range => ordinal < range.before)?.template };
  const previous = ranges.filter(range => range.before <= ordinal).at(-1);
  if (ordinal > Math.max(previous?.before ?? 0, series.next_ordinal)) {
    const { title, description, welcome_note, meeting_spot, meeting_address, end_date, anchor_wall, anchor_ordinal, duration_minutes } = old;
    await save(ordinal, { title, description, welcome_note, meeting_spot, meeting_address, end_date, anchor_wall, anchor_ordinal, duration_minutes });
  }
  for (const range of ranges) {
    if (range.before > ordinal && changes(range.template)) await save(range.before, { ...range.template, ...patch });
  }
  await db.query(`UPDATE meetup_series SET ${entries.map(([field]) => `${field} = ?`).join(', ')},
    revision = revision + 1 WHERE id = ?`, [...entries.map(([, value]) => value), series.id]);
  return true;
}

async function generationRanges(db: EntityManager, series: MeetupSeries) {
  const rows = await savedRanges(db, series);
  let next = series.next_ordinal;
  return [...rows, { before: null, template: series }].flatMap(range => {
    const limit = series.stop_before_ordinal === null ? range.before : Math.min(range.before ?? Infinity, series.stop_before_ordinal);
    if (limit !== null && next >= limit) return [];
    const rule = { ...series, ...range.template, next_ordinal: next, stop_before_ordinal: limit };
    if (limit !== null) next = limit;
    return [rule];
  });
}

export async function reservedOrdinals(db: EntityManager, series: MeetupSeries) {
  const rows = await db.query<{ ordinal: number }[]>(`
    SELECT series_ordinal AS ordinal FROM meetups WHERE series_id = ? AND series_ordinal >= ?
    UNION ALL SELECT ordinal FROM meetup_series_cancellations WHERE series_id = ? AND ordinal >= ?
  `, [series.id, series.next_ordinal, series.id, series.next_ordinal]);
  return new Set(rows.map(row => row.ordinal));
}

export async function projectedSeriesDates(db: EntityManager, series: MeetupSeries, now: number,
  reschedule?: Pick<SeriesTemplate, 'anchor_ordinal' | 'anchor_wall' | 'duration_minutes'>) {
  const reserved = await reservedOrdinals(db, series);
  const dates = (await generationRanges(db, series)).flatMap(saved => {
    const rule = reschedule ? { ...saved, ...reschedule, first_date: seriesDate(reschedule.anchor_wall),
      next_ordinal: Math.max(saved.next_ordinal, reschedule.anchor_ordinal) } : saved;
    return upcomingSlots(rule, now).slots.filter(slot => !reserved.has(slot.ordinal)).map(slot => ({ rule, slot }));
  });
  return dates.sort((a, b) => a.slot.start - b.slot.start);
}

export async function hasProjectedStart(db: EntityManager, series: MeetupSeries, starts: number[], options: { title?: string; before?: number } = {}) {
  const reserved = await reservedOrdinals(db, series);
  return (await generationRanges(db, series)).some(rule => {
    if (options.title !== undefined && rule.title.toLowerCase() !== options.title.toLowerCase()) return false;
    const cutoff = Math.min(rule.stop_before_ordinal ?? Infinity, options.before ?? Infinity);
    return starts.some(start => slotOrdinals(rule, start).some(ordinal => ordinal >= rule.next_ordinal && ordinal < cutoff
      && !reserved.has(ordinal) && seriesSlot(rule, ordinal)?.start === start));
  });
}

// The caller owns the transaction, so an occurrence and its first action commit together.
export async function insertSeriesSlot(db: EntityManager, series: MeetupSeries, slot: Slot) {
  const [row] = await db.query<{ id: number }[]>(`
      INSERT INTO meetups(title, description, welcome_note, start_date, end_date, duration_minutes, organizer_id, meeting_spot, meeting_address,
        meetup_type, planning_time_zone, proposed_start, proposal_version, daily_room_name, series_id, series_ordinal, series_adjusted, photos_open)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1) RETURNING id
  `, [series.title, series.description, series.welcome_note, slot.start_date, slot.end_date, series.duration_minutes, series.organizer_id,
    series.meeting_spot, series.meeting_address, series.meetup_type, series.planning_time_zone, slot.start,
    series.meetup_type === 'virtual' ? randomUUID() : null, series.id, slot.ordinal, Number(slot.adjusted)]);
  return row.id;
}

export async function materializeSeries(db: EntityManager, series: MeetupSeries, now: number) {
  const [{ start: activeStart }] = await db.query<{ start: number | null }[]>(`
    SELECT MIN(COALESCE(confirmed_start, proposed_start)) AS start FROM meetups WHERE series_id = ?
      AND COALESCE(confirmed_start, proposed_start) + duration_minutes * ? > ?
  `, [series.id, minute, now]);
  const reserved = await reservedOrdinals(db, series);
  let selected: { rule: MeetupSeries; slot: Slot } | undefined;
  let firstOrdinal = Infinity;
  for (const rule of await generationRanges(db, series)) {
    const interval = seriesInterval(rule.frequency);
    // Jump over downtime, allowing a cross-midnight occurrence still in progress.
    const earliest = zonedDate(now - rule.duration_minutes * minute, rule.planning_time_zone) - day;
    const anchorDay = utcDate(seriesDate(rule.anchor_wall));
    let ordinal = Math.max(rule.next_ordinal, rule.anchor_ordinal + Math.ceil((earliest - anchorDay) / interval));
    for (; rule.stop_before_ordinal === null || ordinal < rule.stop_before_ordinal; ordinal++) {
      const slot = seriesSlot(rule, ordinal);
      if (!slot) break;
      if (slot.end <= now || reserved.has(ordinal)) continue;
      firstOrdinal = Math.min(firstOrdinal, ordinal);
      if (!selected || slot.start < selected.slot.start) selected = { rule, slot };
      break;
    }
  }
  // An individually moved or booked date only blocks slots that start at or after it.
  if (!selected || (activeStart !== null && activeStart <= selected.slot.start)) return [];
  const { rule, slot } = selected;
  const id = await insertSeriesSlot(db, rule, slot);
  const next = slot.ordinal === firstOrdinal ? slot.ordinal + 1 : firstOrdinal;
  const [updated] = await db.query<{ id: number }[]>('UPDATE meetup_series SET next_ordinal = ? WHERE id = ? AND next_ordinal = ? RETURNING id',
    [next, series.id, series.next_ordinal]);
  if (!updated) throw new Error('The meetup series cursor changed during generation.');
  await db.query('DELETE FROM meetup_series_rules WHERE series_id = ? AND before_ordinal <= ?', [series.id, next]);
  await db.query('DELETE FROM meetup_series_cancellations WHERE series_id = ? AND ordinal < ?', [series.id, next]);
  return [id];
}

export async function refillSeries(db: EntityManager, now = Date.now()) {
  const candidates = await db.query<{ id: number }[]>(`
    SELECT s.id FROM meetup_series s JOIN members m ON m.id = s.organizer_id
    WHERE m.active = 1 AND (s.stop_before_ordinal IS NULL OR s.next_ordinal < s.stop_before_ordinal)
      AND (s.end_date IS NULL OR s.end_date >= ? OR EXISTS (SELECT 1 FROM meetup_series_rules r WHERE r.series_id = s.id))
  `, [seriesDate(now - 3 * day)]);
  const ids: number[] = [];
  for (const { id } of candidates) {
    try {
      ids.push(...await db.transaction(async tx => {
        const [series] = await tx.query<MeetupSeries[]>(`
          SELECT s.* FROM meetup_series s JOIN members m ON m.id = s.organizer_id
          WHERE s.id = ? AND m.active = 1
        `, [id]);
        return series ? materializeSeries(tx, series, now) : [];
      }));
    } catch {
      console.error(`Meetup series ${id} refill failed.`);
    }
  }
  return ids;
}
