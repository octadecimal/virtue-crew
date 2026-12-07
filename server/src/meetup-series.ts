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

export function isUngeneratedSlot(rule: GenerationRule, start: number) {
  if (rule.stop_before_ordinal !== null) return false;
  const localDay = zonedDate(start, rule.planning_time_zone);
  const anchorDay = utcDate(seriesDate(rule.anchor_wall));
  const ordinal = rule.anchor_ordinal + Math.floor((localDay - anchorDay) / seriesInterval(rule.frequency));
  return ordinal >= rule.next_ordinal && seriesSlot(rule, ordinal)?.start === start;
}

// The caller owns the transaction for both initial creation and each refill.
export async function materializeSeries(db: EntityManager, series: MeetupSeries, now: number) {
  const { slots, nextOrdinal } = upcomingSlots(series, now);
  const ids: number[] = [];
  for (const slot of slots) {
    const [row] = await db.query<{ id: number }[]>(`
      INSERT INTO meetups(title, description, welcome_note, start_date, end_date, duration_minutes, organizer_id, meeting_spot, meeting_address,
        meetup_type, planning_time_zone, proposed_start, proposal_version, daily_room_name, series_id, series_ordinal, series_adjusted, photos_open)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 1) RETURNING id
    `, [series.title, series.description, series.welcome_note, slot.start_date, slot.end_date, series.duration_minutes, series.organizer_id,
      series.meeting_spot, series.meeting_address, series.meetup_type, series.planning_time_zone, slot.start,
      series.meetup_type === 'virtual' ? randomUUID() : null, series.id, slot.ordinal, Number(slot.adjusted)]);
    ids.push(row.id);
  }
  if (nextOrdinal > series.next_ordinal) {
    const [updated] = await db.query<{ id: number }[]>('UPDATE meetup_series SET next_ordinal = ? WHERE id = ? AND next_ordinal = ? RETURNING id',
      [nextOrdinal, series.id, series.next_ordinal]);
    if (!updated) throw new Error('The meetup series cursor changed during generation.');
  }
  return ids;
}

export async function refillSeries(db: EntityManager, now = Date.now()) {
  const candidates = await db.query<{ id: number }[]>(`
    SELECT s.id FROM meetup_series s JOIN members m ON m.id = s.organizer_id
    WHERE m.active = 1 AND s.stop_before_ordinal IS NULL
      AND (s.end_date IS NULL OR s.end_date >= ?)
  `, [seriesDate(now - day)]);
  const ids: number[] = [];
  for (const { id } of candidates) {
    try {
      ids.push(...await db.transaction(async tx => {
        const [series] = await tx.query<MeetupSeries[]>(`
          SELECT s.* FROM meetup_series s JOIN members m ON m.id = s.organizer_id
          WHERE s.id = ? AND m.active = 1 AND s.stop_before_ordinal IS NULL
        `, [id]);
        if (!series || (series.end_date !== null && (series.end_date < seriesDate(zonedDate(now, series.planning_time_zone))
          || seriesSlot(series, series.next_ordinal) === null))) return [];
        return materializeSeries(tx, series, now);
      }));
    } catch {
      console.error(`Meetup series ${id} refill failed.`);
    }
  }
  return ids;
}
