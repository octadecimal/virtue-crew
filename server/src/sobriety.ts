import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { serializeMentions } from './chat-mentions';
import { queueChatMention } from './notifications';
import { day, legacyTimeZone, utcDate, zonedDate } from './schedule';

let pendingPosts = Promise.resolve();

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
  if (months > 0) {
    const endOfMonth = new Date(today);
    endOfMonth.setUTCMonth(endOfMonth.getUTCMonth() + 1, 0);
    // Clamping against the original day lets later anniversaries return to the original date.
    if (current.getUTCDate() === Math.min(origin.getUTCDate(), endOfMonth.getUTCDate())) {
      if (months % 12 !== 0) return months === 1 ? '1 month' : `${months} months`;
      return months === 12 ? '1 year' : `${months / 12} years`;
    }
  }
  const weeks = (today - start) / (7 * day);
  if (Number.isInteger(weeks) && weeks >= 1 && weeks <= 4) return weeks === 1 ? '1 week' : `${weeks} weeks`;
}

export async function recordSobrietyCelebrations(db: EntityManager, now: number) {
  const members = await db.query<{
    id: number; sobriety_date: string; home_time_zone: string | null; mention_handle: string;
  }[]>(`SELECT id, sobriety_date, home_time_zone, mention_handle FROM members
    WHERE active = 1 AND setup_required = 0 AND celebrate_sobriety_milestones = 1 AND sobriety_date IS NOT NULL`);
  const due = members.flatMap(member => {
    const today = zonedDate(now, member.home_time_zone ?? legacyTimeZone);
    const label = milestone(utcDate(member.sobriety_date), today);
    return label ? [{ ...member, date: new Date(today).toISOString().slice(0, 10), label }] : [];
  });
  if (!due.length) return false;
  const { markdownMentionTokens } = await import('./chat-markdown.mjs');
  const candidates = due.map(member => {
    const body = `🎉 **${member.label} of sobriety!**\n\nCongratulations, @${member.mention_handle}! One day at a time, and a whole crew cheering you on. 💛`;
    const spans = markdownMentionTokens(body).flatMap(({ handle, start, end }) =>
      handle === member.mention_handle ? [{ start, end, memberId: member.id }] : []);
    return { ...member, body, mentions: serializeMentions(body, spans) };
  });
  // SQLite waits synchronously on a write lock, so local ticks must let the previous transaction commit.
  const posted = pendingPosts.then(() => db.transaction(async tx => {
    // Recheck eligibility in the write so concurrent profile edits cannot post stale milestones.
    const posts = await tx.query<{ id: number; sender_id: number }[]>(`
      INSERT INTO chat_messages(sender_id, client_id, body, created_at, sobriety_milestone_day, mentions_json)
      SELECT m.id, 'sobriety:' || (candidate.value ->> '$.date'), candidate.value ->> '$.body',
        ?, candidate.value ->> '$.date', candidate.value ->> '$.mentions'
      FROM json_each(?) candidate JOIN members m ON m.id = (candidate.value ->> '$.id')
      WHERE m.active = 1 AND m.setup_required = 0 AND m.celebrate_sobriety_milestones = 1
        AND m.sobriety_date = (candidate.value ->> '$.sobriety_date')
        AND m.home_time_zone IS (candidate.value ->> '$.home_time_zone')
        AND m.mention_handle = (candidate.value ->> '$.mention_handle')
      ORDER BY m.id ON CONFLICT(sender_id, client_id) DO NOTHING RETURNING id, sender_id
    `, [now, JSON.stringify(candidates)]);
    for (const post of posts) await queueChatMention(tx, post.sender_id, post.sender_id, post.id, 0);
    return posts.length > 0;
  }));
  pendingPosts = posted.then(() => undefined, () => undefined);
  return posted;
}
