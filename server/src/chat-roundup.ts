import type { EntityManager } from 'typeorm';
import { blockedPair } from './member-boundaries';
import { day, legacyTimeZone, zonedDate, zonedTime } from './schedule';

export type RoundupEntry = {
  kind: 'meetup' | 'proposed-meetup' | 'quick-invite'; id: number; title: string; start: number;
  location: string | null; organizer: string;
};
type RoundupIdea = { id: number; title: string; interestCount: number; needsOrganizer: boolean };
export type RoundupEdition = 'morning' | 'afternoon';
type RoundupMarker = { id: number; createdAt: number; date: string; edition?: 'afternoon' };
export type DailyRoundup = RoundupMarker & {
  kind: 'daily-roundup'; today: boolean; timed: RoundupEntry[]; idea: RoundupIdea | null; refreshAt: number | null;
};

export async function recordDailyRoundup(db: EntityManager, now: number, edition: RoundupEdition) {
  const date = zonedDate(now, legacyTimeZone);
  const end = zonedTime(date + day, legacyTimeZone);
  return db.transaction(async tx => {
    await tx.query(`INSERT INTO sqlite_sequence(name, seq) SELECT 'chat_messages', 0
      WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'chat_messages')`);
    const rows = await tx.query<{ id: number }[]>(`
      WITH sources AS (
        SELECT 'meetup' AS kind, id FROM meetups WHERE confirmed_start > ? AND confirmed_start < ?
        UNION ALL
        SELECT 'quick-invite', i.id FROM spontaneous_invitations i
        JOIN members m ON m.id = i.organizer_id AND m.active = 1
        WHERE i.canceled_at IS NULL AND i.expires_at > ? AND i.starts_at > ? AND i.starts_at < ?
      ), ideas AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS position, COUNT(*) OVER () AS total
        FROM activity_ideas WHERE closed_reason IS NULL AND expires_at > ?
      )
      INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources, idea_id, edition)
      SELECT seq + 1, ?, ?, (SELECT json_group_array(json_array(kind, id)) FROM sources),
        (SELECT id FROM ideas WHERE position = ? % total + 1), ?
      FROM sqlite_sequence WHERE name = 'chat_messages'
      ON CONFLICT(roundup_date, edition) DO NOTHING RETURNING id
    `, [now, end, now, now, end, now, new Date(date).toISOString().slice(0, 10), now, date / day, edition]);
    if (rows.length) await tx.query("UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'chat_messages'");
    return rows.length > 0;
  });
}

export async function dailyRoundups(db: EntityManager, markers: RoundupMarker[], viewerId: number, includeProposals = false, now = Date.now()) {
  if (!markers.length) return new Map<number, DailyRoundup>();
  const ids = markers.map(marker => marker.id);
  const params = ids.map(() => '?').join(', ');
  const todayDate = zonedDate(now, legacyTimeZone);
  const end = zonedTime(todayDate + day, legacyTimeZone);
  const timed = await db.query<(RoundupEntry & { roundupId: number })[]>(`
    WITH roundups AS (
      SELECT * FROM chat_daily_roundups WHERE id IN (${params})
    ), sources AS (
      SELECT r.id AS roundupId, json_extract(source.value, '$[0]') AS kind, json_extract(source.value, '$[1]') AS sourceId
      FROM roundups r, json_each(r.timed_sources) source
    )
    SELECT r.id AS roundupId, CASE WHEN m.confirmed_start IS NULL THEN 'proposed-meetup' ELSE 'meetup' END AS kind,
      m.id AS id, m.title, COALESCE(m.confirmed_start, m.proposed_start) AS start,
      CASE WHEN m.meetup_type = 'virtual' THEN 'Video call' ELSE m.meeting_spot END AS location, organizer.display_name AS organizer
    FROM roundups r JOIN meetups m ON COALESCE(m.confirmed_start, m.proposed_start) > ?
      AND COALESCE(m.confirmed_start, m.proposed_start) < ?
    JOIN members organizer ON organizer.id = m.organizer_id WHERE r.roundup_date = ?
      AND (m.confirmed_start IS NOT NULL OR ?)
    UNION ALL
    SELECT s.roundupId, s.kind, i.id, i.title, i.starts_at,
      CASE WHEN i.meetup_type = 'virtual' THEN 'Video call' ELSE i.location END, organizer.display_name
    FROM sources s JOIN spontaneous_invitations i ON s.kind = 'quick-invite' AND i.id = s.sourceId
    JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
    WHERE i.canceled_at IS NULL AND i.expires_at > ? AND i.starts_at > ? AND NOT ${blockedPair('i.organizer_id', '?')}
    ORDER BY start, kind, id
  `, [...ids, now, end, new Date(todayDate).toISOString().slice(0, 10), Number(includeProposals),
    now, now, viewerId, viewerId]);
  const ideas = await db.query<(Omit<RoundupIdea, 'needsOrganizer'> & { roundupId: number; needsOrganizer: number; expiresAt: number })[]>(`
    SELECT r.id AS roundupId, i.id, i.title, i.expires_at AS expiresAt, i.volunteer_id IS NULL AS needsOrganizer,
      (SELECT COUNT(*) FROM activity_idea_interests interest JOIN members m ON m.id = interest.member_id AND m.active = 1
        WHERE interest.idea_id = i.id) AS interestCount
    FROM chat_daily_roundups r JOIN activity_ideas i ON i.id = r.idea_id
    WHERE r.id IN (${params}) AND i.closed_reason IS NULL AND i.expires_at > ?
  `, [...ids, now]);
  const ideasByRoundup = new Map(ideas.map(({ roundupId, ...idea }) => [roundupId, idea]));
  const result = new Map<number, DailyRoundup>(markers.map(marker => {
    const today = Date.parse(marker.date) === todayDate;
    const currentIdea = ideasByRoundup.get(marker.id);
    const idea = currentIdea && {
      id: currentIdea.id, title: currentIdea.title, interestCount: currentIdea.interestCount,
      needsOrganizer: Boolean(currentIdea.needsOrganizer),
    };
    const next = Math.min(today ? end : Infinity, currentIdea?.expiresAt ?? Infinity);
    return [marker.id, { ...marker, kind: 'daily-roundup', today, timed: [], idea: idea ?? null,
      refreshAt: Number.isFinite(next) ? next : null }];
  }));
  for (const { roundupId, ...entry } of timed) {
    const roundup = result.get(roundupId);
    if (!roundup || roundup.timed.length >= 3 || zonedDate(entry.start, legacyTimeZone) !== Date.parse(roundup.date)) continue;
    roundup.timed.push(entry);
    roundup.refreshAt = Math.min(roundup.refreshAt ?? Infinity, entry.start);
  }
  return result;
}
