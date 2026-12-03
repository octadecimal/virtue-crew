import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { day, legacyTimeZone, utcDate, zonedDate } from './schedule';

export function parseSobrietyDate(value: unknown, timeZone: string) {
  if (value === null) return null;
  const date = utcDate(value);
  if (date > zonedDate(Date.now(), timeZone)) throw new BadRequestException('Sobriety date cannot be in the future.');
  return new Date(date).toISOString().slice(0, 10);
}

function milestone(start: number, today: number) {
  const origin = new Date(start);
  const current = new Date(today);
  const months = (current.getUTCFullYear() - origin.getUTCFullYear()) * 12 + current.getUTCMonth() - origin.getUTCMonth();
  if (months > 0 && (months < 12 || months % 12 === 0)) {
    const endOfMonth = new Date(today);
    endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
    // Clamping against the original day lets later anniversaries return to the original date.
    if (current.getUTCDate() === Math.min(origin.getUTCDate(), endOfMonth.getUTCDate())) {
      if (months < 12) return months === 1 ? '1 month' : `${months} months`;
      return months === 12 ? '1 year' : `${months / 12} years`;
    }
  }
  const weeks = (today - start) / (7 * day);
  if (Number.isInteger(weeks) && weeks >= 1 && weeks <= 4) return weeks === 1 ? '1 week' : `${weeks} weeks`;
}

export async function recordSobrietyCelebrations(db: EntityManager, now: number) {
  const members = await db.query<{
    id: number; sobriety_date: string; home_time_zone: string | null;
  }[]>(`SELECT id, sobriety_date, home_time_zone FROM members
    WHERE active = 1 AND setup_required = 0 AND celebrate_sobriety_milestones = 1 AND sobriety_date IS NOT NULL`);
  const due = members.flatMap(member => {
    const today = zonedDate(now, member.home_time_zone ?? legacyTimeZone);
    const label = milestone(utcDate(member.sobriety_date), today);
    return label ? [{ ...member, date: new Date(today).toISOString().slice(0, 10), label }] : [];
  });
  if (!due.length) return false;
  // Recheck eligibility in the write so concurrent profile edits cannot post stale milestones.
  const posts = await db.query<{ id: number }[]>(`
    INSERT INTO chat_messages(sender_id, client_id, body, created_at, sobriety_milestone_day)
    SELECT m.id, 'sobriety:' || (candidate.value ->> '$.date'),
      '🎉 ' || m.display_name || ' is celebrating ' || (candidate.value ->> '$.label') ||
        ' of sobriety today. One day at a time, and a whole crew cheering you on! 💛',
      ?, candidate.value ->> '$.date'
    FROM json_each(?) candidate JOIN members m ON m.id = (candidate.value ->> '$.id')
    WHERE m.active = 1 AND m.setup_required = 0 AND m.celebrate_sobriety_milestones = 1
      AND m.sobriety_date = (candidate.value ->> '$.sobriety_date')
      AND m.home_time_zone IS (candidate.value ->> '$.home_time_zone')
    ORDER BY m.id ON CONFLICT(sender_id, client_id) DO NOTHING RETURNING id
  `, [now, JSON.stringify(due)]);
  return posts.length > 0;
}
