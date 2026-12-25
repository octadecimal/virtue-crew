import type { EntityManager } from 'typeorm';
import { chatPosts } from './daily-content';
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
  kind: 'daily-roundup'; today: boolean; timed: RoundupEntry[]; upcoming?: RoundupEntry[];
  idea: RoundupIdea | null; refreshAt: number | null; snapshot?: true; tip?: true;
};

const meetupEntry = `
  CASE WHEN m.confirmed_start IS NULL THEN 'proposed-meetup' ELSE 'meetup' END AS kind,
  m.id AS id, m.title, COALESCE(m.confirmed_start, m.proposed_start) AS start,
  CASE WHEN m.meetup_type = 'virtual' THEN 'Video call' ELSE m.meeting_spot END AS location, organizer.display_name AS organizer
`;
const quickInviteEntry = `
  'quick-invite' AS kind, i.id AS id, i.title, i.starts_at AS start,
  CASE WHEN i.meetup_type = 'virtual' THEN 'Video call' ELSE i.location END AS location, organizer.display_name AS organizer
`;
const ideaDetails = `
  i.id, i.title, i.volunteer_id IS NULL AS needsOrganizer,
  (SELECT COUNT(*) FROM activity_idea_interests interest JOIN members m ON m.id = interest.member_id AND m.active = 1
    WHERE interest.idea_id = i.id) AS interestCount
`;

export async function recordDailyRoundup(db: EntityManager, now: number, edition: RoundupEdition) {
  const date = zonedDate(now, legacyTimeZone);
  const end = zonedTime(date + day, legacyTimeZone);
  const upcomingEnd = zonedTime(date + 4 * day, legacyTimeZone);
  return db.transaction(async tx => {
    await tx.query(`INSERT INTO sqlite_sequence(name, seq) SELECT 'chat_messages', 0
      WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'chat_messages')`);
    const timed = await tx.query<RoundupEntry[]>(`
      SELECT ${meetupEntry} FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
      WHERE COALESCE(m.confirmed_start, m.proposed_start) > ? AND COALESCE(m.confirmed_start, m.proposed_start) < ?
      UNION ALL
      SELECT ${quickInviteEntry} FROM spontaneous_invitations i JOIN members organizer ON organizer.id = i.organizer_id
      WHERE organizer.active = 1 AND i.canceled_at IS NULL AND i.expires_at > ? AND i.starts_at > ? AND i.starts_at < ?
      ORDER BY start, kind, id
    `, [now, end, now, now, end]);
    const upcoming = await tx.query<RoundupEntry[]>(`
      SELECT ${meetupEntry} FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
      WHERE COALESCE(m.confirmed_start, m.proposed_start) >= ? AND COALESCE(m.confirmed_start, m.proposed_start) < ?
      UNION ALL
      SELECT ${quickInviteEntry} FROM spontaneous_invitations i JOIN members organizer ON organizer.id = i.organizer_id
      WHERE organizer.active = 1 AND i.canceled_at IS NULL AND i.expires_at > ? AND i.starts_at >= ? AND i.starts_at < ?
      ORDER BY start, kind, id
    `, [end, upcomingEnd, now, end, upcomingEnd]);
    const [idea] = await tx.query<(Omit<RoundupIdea, 'needsOrganizer'> & { needsOrganizer: number })[]>(`
      WITH eligible AS (
        SELECT id, ROW_NUMBER() OVER (ORDER BY id) AS position, COUNT(*) OVER () AS total
        FROM activity_ideas WHERE author_id IS NOT NULL AND closed_reason IS NULL AND expires_at > ?
      )
      SELECT ${ideaDetails} FROM eligible e JOIN activity_ideas i ON i.id = e.id WHERE e.position = ? % e.total + 1
    `, [now, date / day]);
    const timedSources = timed.filter(entry => entry.kind !== 'proposed-meetup').map(({ kind, id }) => [kind, id]);
    const rows = await tx.query<{ id: number }[]>(`
      INSERT INTO chat_daily_roundups(id, roundup_date, created_at, timed_sources, idea_id, edition, snapshot)
      SELECT seq + 1, ?, ?, ?, ?, ?, ? FROM sqlite_sequence WHERE name = 'chat_messages'
      ON CONFLICT(roundup_date, edition) DO NOTHING RETURNING id
    `, [new Date(date).toISOString().slice(0, 10), now, JSON.stringify(timedSources), idea?.id ?? null,
      edition, JSON.stringify({ timed, upcoming, idea: idea ?? null, ...(edition === 'morning' && !chatPosts.dailyTip && { tip: true }) })]);
    if (rows.length) await tx.query("UPDATE sqlite_sequence SET seq = seq + 1 WHERE name = 'chat_messages'");
    return rows.length > 0;
  });
}

export async function dailyRoundups(db: EntityManager, markers: RoundupMarker[], viewerId: number, includeProposals = false, now = Date.now()) {
  if (!markers.length) return new Map<number, DailyRoundup>();
  const ids = markers.map(marker => marker.id);
  const params = ids.map(() => '?').join(', ');
  const todayDate = zonedDate(now, legacyTimeZone);
  const todayIso = new Date(todayDate).toISOString().slice(0, 10);
  const end = zonedTime(todayDate + day, legacyTimeZone);
  const entries = await db.query<(RoundupEntry & {
    roundupId: number; section: 'timed' | 'upcoming'; inviteExpiresAt: number | null;
  })[]>(`
    WITH roundups AS (
      SELECT * FROM chat_daily_roundups WHERE id IN (${params})
    ), captured AS (
      SELECT r.id AS roundupId, 'timed' AS section,
        json_extract(entry.value, '$.kind') AS kind, json_extract(entry.value, '$.id') AS id,
        json_extract(entry.value, '$.title') AS title, json_extract(entry.value, '$.start') AS start,
        json_extract(entry.value, '$.location') AS location, json_extract(entry.value, '$.organizer') AS organizer
      FROM roundups r, json_each(r.snapshot, '$.timed') entry
      UNION ALL
      SELECT r.id AS roundupId, 'upcoming' AS section,
        json_extract(entry.value, '$.kind') AS kind, json_extract(entry.value, '$.id') AS id,
        json_extract(entry.value, '$.title') AS title, json_extract(entry.value, '$.start') AS start,
        json_extract(entry.value, '$.location') AS location, json_extract(entry.value, '$.organizer') AS organizer
      FROM roundups r, json_each(r.snapshot, '$.upcoming') entry
      WHERE r.roundup_date = ?
    )
    SELECT r.id AS roundupId, 'timed' AS section, ${meetupEntry}, NULL AS inviteExpiresAt
    FROM roundups r JOIN meetups m ON COALESCE(m.confirmed_start, m.proposed_start) > ?
      AND COALESCE(m.confirmed_start, m.proposed_start) < ?
    JOIN members organizer ON organizer.id = m.organizer_id WHERE r.snapshot IS NULL AND r.roundup_date = ?
      AND (m.confirmed_start IS NOT NULL OR ?)
    UNION ALL
    SELECT r.id, 'timed', ${quickInviteEntry}, NULL
    FROM roundups r, json_each(r.timed_sources) source
    JOIN spontaneous_invitations i ON json_extract(source.value, '$[0]') = 'quick-invite' AND i.id = json_extract(source.value, '$[1]')
    JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
    WHERE r.snapshot IS NULL AND i.canceled_at IS NULL AND i.expires_at > ? AND i.starts_at > ?
      AND NOT ${blockedPair('i.organizer_id', '?')}
    UNION ALL
    SELECT c.*, NULL FROM captured c JOIN meetups m ON m.id = c.id JOIN members organizer ON organizer.id = m.organizer_id
    WHERE c.kind IN ('meetup', 'proposed-meetup') AND (c.kind = 'meetup' OR ?)
    UNION ALL
    SELECT c.*, i.expires_at FROM captured c JOIN spontaneous_invitations i ON i.id = c.id
    JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
    WHERE c.kind = 'quick-invite' AND i.canceled_at IS NULL AND NOT ${blockedPair('i.organizer_id', '?')}
    ORDER BY start, kind, id
  `, [...ids, todayIso, now, end, todayIso, Number(includeProposals),
    now, now, viewerId, viewerId, Number(includeProposals), viewerId, viewerId]);
  const ideas = await db.query<{
    roundupId: number; hasSnapshot: number; capturedIdea: string | null; tip: number | null; id: number | null; title: string;
    interestCount: number; needsOrganizer: number; expiresAt: number | null;
  }[]>(`
    SELECT r.id AS roundupId, r.snapshot IS NOT NULL AS hasSnapshot, json_extract(r.snapshot, '$.idea') AS capturedIdea, json_extract(r.snapshot, '$.tip') AS tip,
      ${ideaDetails}, i.expires_at AS expiresAt
    FROM chat_daily_roundups r LEFT JOIN activity_ideas i ON i.id = r.idea_id AND (
      (r.snapshot IS NULL AND i.closed_reason IS NULL AND i.expires_at > ?) OR
      (r.snapshot IS NOT NULL AND i.author_id IS NOT NULL AND i.closed_reason IS NOT 'closed')
    )
    WHERE r.id IN (${params})
  `, [now, ...ids]);
  const ideasByRoundup = new Map(ideas.map(row => [row.roundupId, row]));
  const result = new Map<number, DailyRoundup>(markers.map(marker => {
    const today = Date.parse(marker.date) === todayDate;
    const row = ideasByRoundup.get(marker.id);
    const snapshot = Boolean(row?.hasSnapshot);
    const currentIdea = row?.capturedIdea ? JSON.parse(row.capturedIdea) as RoundupIdea : row;
    const idea = row?.id != null && currentIdea ? {
      id: row.id, title: currentIdea.title, interestCount: currentIdea.interestCount,
      needsOrganizer: Boolean(currentIdea.needsOrganizer),
    } : null;
    const next = Math.min(today ? end : Infinity, snapshot ? Infinity : row?.expiresAt ?? Infinity);
    const roundup: DailyRoundup = {
      ...marker, kind: 'daily-roundup', ...(snapshot && { snapshot: true }), ...(row?.tip && { tip: true as const }), today, timed: [], idea,
      refreshAt: Number.isFinite(next) ? next : null,
    };
    return [marker.id, roundup];
  }));
  for (const { roundupId, section, inviteExpiresAt, ...entry } of entries) {
    const roundup = result.get(roundupId);
    if (!roundup) continue;
    const roundupDate = Date.parse(roundup.date);
    const entryDate = zonedDate(entry.start, legacyTimeZone);
    if (section === 'timed') {
      if (roundup.timed.length >= 3 || entryDate !== roundupDate) continue;
    } else if (!roundup.today || (roundup.upcoming?.length ?? 0) >= 3 || entryDate <= roundupDate || entryDate >= roundupDate + 4 * day) {
      continue;
    }
    // Archived quick invites keep their title and time but no longer expose the location or organizer.
    const archived = inviteExpiresAt !== null && inviteExpiresAt <= now;
    const item = archived ? { ...entry, location: null, organizer: '' } : entry;
    if (section === 'timed') roundup.timed.push(item);
    else (roundup.upcoming ??= []).push(item);
    const next = roundup.snapshot ? archived ? null : inviteExpiresAt : entry.start;
    if (next !== null) roundup.refreshAt = Math.min(roundup.refreshAt ?? Infinity, next);
  }
  return result;
}
