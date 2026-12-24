import { Controller, Get, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { Accounts, type Member } from './auth';
import { requireCurrentMember } from './chat';
import { connectionReminders } from './connection-reminders';
import { homeActivityWindow } from './home-meetup-changes';
import { orderHomeMeetups } from './home-order';
import type { HomeActivity, HomeDashboard, HomeMeetup, HomeMeetupChange, HomeMeetupRow } from './home-types';
import { blockedPair } from './member-boundaries';
import type { MeetupSeries } from './meetup-series';
import { meetupRows, seriesDateRows } from './meetups';
import { day, legacyTimeZone, minute, utcDate, zonedDate, zonedTime } from './schedule';

const visibleMembers = `WITH bounds(viewer, now, since) AS (VALUES (?, ?, ?)),
  visible AS (SELECT m.id, m.display_name, m.show_meetup_attendance, m.celebrate_sobriety_milestones, m.sobriety_date
    FROM members m, bounds b WHERE m.active = 1 AND NOT ${blockedPair('m.id', 'b.viewer')})`;

const meetupChanges = (includeChanges = false) => `
  SELECT 'change-' || c.id AS key, CASE WHEN m.id IS NULL THEN 'meetup-canceled' ELSE 'meetup-updated' END AS kind,
    c.changed_at AS createdAt, COALESCE(m.title, c.canceled_title) AS title, c.detail,
    COALESCE('/meetups/' || m.id, '/meetups') AS href${includeChanges ? ', c.changes_json AS changesJson' : ''}
  FROM home_meetup_changes c JOIN visible organizer ON organizer.id = c.organizer_id
  LEFT JOIN meetups m ON m.id = c.meetup_id CROSS JOIN bounds b
  WHERE c.changed_at BETWEEN b.since AND b.now`;

async function homeFeed(db: EntityManager, bounds: number[]) {
  const feed = await db.query<HomeActivity[]>(`${visibleMembers},
    recent_yes AS (
      SELECT r.meetup_id, r.member_id, r.accepted_at AS stamp FROM meetup_rsvps r, bounds b
      WHERE r.accepted_at BETWEEN b.since AND b.now
      UNION ALL
      SELECT n.meetup_id, n.member_id, n.created_at FROM chat_attendance_notices n, bounds b
      WHERE n.created_at BETWEEN b.since AND b.now
        AND NOT EXISTS (SELECT 1 FROM meetup_rsvps r WHERE r.meetup_id = n.meetup_id AND r.member_id = n.member_id AND r.accepted_at IS NOT NULL)
    ),
    attendance AS (
      SELECT m.id, m.title, y.stamp, attendee.display_name,
        COUNT(*) OVER (PARTITION BY m.id) AS total,
        ROW_NUMBER() OVER (PARTITION BY m.id ORDER BY y.stamp DESC, attendee.id) AS position
      FROM recent_yes y JOIN meetups m ON m.id = y.meetup_id JOIN visible organizer ON organizer.id = m.organizer_id
      JOIN visible attendee ON attendee.id = y.member_id AND attendee.show_meetup_attendance = 1
      JOIN meetup_rsvps r ON r.meetup_id = m.id AND r.member_id = attendee.id AND r.proposal_version = m.proposal_version
      WHERE r.answer = 'yes' AND COALESCE(m.confirmed_start, m.proposed_start) IS NOT NULL
        AND NOT ${blockedPair('attendee.id', 'organizer.id')}
    )
    SELECT 'chat-' || c.id AS key,
      CASE WHEN c.kind = 'member-joined' THEN 'member' WHEN c.announcement = 1 THEN 'announcement' ELSE 'milestone' END AS kind,
      c.created_at AS createdAt,
      CASE WHEN c.kind = 'member-joined' THEN author.display_name || ' joined the crew'
        WHEN c.announcement = 1 THEN author.display_name || ' posted an announcement' ELSE author.display_name || ' reached a sobriety milestone' END AS title,
      CASE WHEN c.announcement = 1 AND trim(c.body) <> '' THEN c.body
        WHEN c.announcement = 1 AND c.shared_meetup_photo_id IS NOT NULL THEN 'Shared a meetup photo' END AS detail,
      CASE WHEN c.kind = 'member-joined' THEN '/crew/' || author.id
        WHEN c.announcement = 1 THEN '/chat/announcements?message=' || c.id ELSE '/chat?message=' || c.id END AS href
    FROM chat_messages c JOIN visible author ON author.id = c.sender_id CROSS JOIN bounds b
    WHERE c.created_at BETWEEN b.since AND b.now AND c.member_low IS NULL AND c.member_high IS NULL AND c.deleted_at IS NULL
      AND (c.kind = 'member-joined' OR (c.kind = 'message' AND (c.announcement = 1 OR c.sobriety_milestone_day IS NOT NULL)))
      AND NOT (c.kind = 'member-joined' AND c.sender_id = b.viewer)
      AND (c.sobriety_milestone_day IS NULL OR (author.celebrate_sobriety_milestones = 1 AND author.sobriety_date IS NOT NULL))
    UNION ALL
    SELECT 'meetup-' || m.id, CASE WHEN i.id IS NULL THEN 'meetup' ELSE 'idea-converted' END,
      COALESCE(i.closed_at, m.created_at), m.title, i.title, '/meetups/' || m.id
    FROM meetups m JOIN visible organizer ON organizer.id = m.organizer_id
    LEFT JOIN activity_ideas i ON i.meetup_id = m.id AND i.closed_reason = 'converted' AND i.author_id IN (SELECT id FROM visible)
    CROSS JOIN bounds b WHERE COALESCE(i.closed_at, m.created_at) BETWEEN b.since AND b.now
    UNION ALL
    SELECT 'invite-' || i.id, 'invitation', i.created_at, i.title, organizer.display_name, '/meetups/anyone-free/' || i.id
    FROM spontaneous_invitations i JOIN visible organizer ON organizer.id = i.organizer_id CROSS JOIN bounds b
    WHERE i.created_at BETWEEN b.since AND b.now AND i.canceled_at IS NULL AND i.expires_at > b.now
    UNION ALL
    SELECT 'attendance-' || id, 'attendance', stamp, title,
      display_name || CASE WHEN total = 1 THEN '' ELSE ' and ' || (total - 1) || CASE WHEN total = 2 THEN ' other' ELSE ' others' END END,
      '/meetups/' || id FROM attendance WHERE position = 1
    UNION ALL
    ${meetupChanges()}
    UNION ALL
    SELECT 'idea-' || i.id, 'idea', i.created_at, i.title, author.display_name, '/meetups/ideas/' || i.id
    FROM activity_ideas i JOIN visible author ON author.id = i.author_id CROSS JOIN bounds b
    WHERE i.created_at BETWEEN b.since AND b.now
    ORDER BY createdAt DESC, key DESC LIMIT 30`, bounds);

  if (feed.some(row => row.kind === 'announcement' && row.detail)) {
    const { markdownPlainText } = await import('./chat-markdown.mjs');
    for (const row of feed) {
      if (row.kind !== 'announcement' || !row.detail) continue;
      const detail = markdownPlainText(row.detail);
      const characters = Array.from(detail);
      row.detail = characters.length > 160 ? `${characters.slice(0, 160).join('')}…` : detail || null;
    }
  }
  return feed;
}

function homeMeetups(db: EntityManager, bounds: number[], today: string,
  scope: 'attending' | 'invited' | 'unanswered' | 'all', invitationId: number | null = null) {
  const filter = scope === 'attending' ? "AND COALESCE(r.answer, CASE WHEN m.organizer_id = b.viewer AND m.series_id IS NULL THEN 'yes' END) = 'yes'" :
    scope === 'invited' ? "AND (m.organizer_id <> b.viewer AND r.answer IS NOT 'no')" :
    scope === 'unanswered' ? 'AND start > b.now AND (m.organizer_id <> b.viewer OR m.series_id IS NOT NULL) AND r.member_id IS NULL AND m.id IS NOT ?' : '';
  const limit = { attending: 4, invited: 1, unanswered: 3 };
  const featured = scope === 'attending' || scope === 'invited';
  return db.query<HomeMeetup[]>(`${visibleMembers}
    SELECT m.id, m.title, COALESCE(m.confirmed_start, m.proposed_start) AS start, m.duration_minutes AS durationMinutes,
      m.confirmed_start IS NOT NULL AS confirmed, m.start_date AS startDate, m.end_date AS endDate,
      m.planning_time_zone AS planningTimeZone,
      m.meeting_spot AS meetingSpot, m.meeting_address AS meetingAddress, m.meetup_type AS meetupType,
      COALESCE(m.daily_room_name, '') <> '' AND COALESCE(m.daily_room_url, '') <> '' AS hasVideoCall
    FROM meetups m JOIN visible organizer ON organizer.id = m.organizer_id CROSS JOIN bounds b
    ${scope === 'all' ? '' : `LEFT JOIN meetup_rsvps r ON r.meetup_id = m.id AND r.member_id = b.viewer
      AND r.proposal_version = m.proposal_version AND COALESCE(m.confirmed_start, m.proposed_start) IS NOT NULL`}
    WHERE (start > b.now OR (start IS NULL AND m.end_date >= ?)
      ${featured ? `OR (m.meetup_type = 'virtual' AND hasVideoCall AND m.confirmed_start + m.duration_minutes * ${minute} > b.now)` : ''})
    ${filter}
    ${scope === 'all' ? '' : `ORDER BY start IS NULL, start, m.start_date, m.id LIMIT ${limit[scope]}`}`,
  scope === 'unanswered' ? [...bounds, today, invitationId] : [...bounds, today]);
}

// The first card and the meetups under it, as rows Meetups lists.
async function homeCards(db: EntityManager, member: Member, now: number, timeZone: string) {
  const visible = new Set((await db.query<{ id: number }[]>(`${visibleMembers} SELECT id FROM visible`,
    [member.id, now, now])).map(row => row.id));
  const rows: HomeMeetupRow[] = await meetupRows(db, member, { include: meetup => {
    const start = meetup.confirmed_start ?? meetup.proposed_start;
    // A day of slack covers every planning zone for a meetup with no time.
    return visible.has(meetup.organizer_id) && (start === null
      ? Date.parse(meetup.end_date) + 2 * day > now : start + meetup.duration_minutes * minute > now);
  } });
  // A series with no date ahead has its next one only among the dates that have no meetup yet.
  const ahead = new Set(rows.filter(row => Date.parse(row.confirmedStart ?? row.proposedStart ?? '') > now)
    .map(row => row.seriesId));
  const series = await db.query<(MeetupSeries & { organizer_name: string })[]>(`
    SELECT s.*, m.display_name AS organizer_name FROM meetup_series s JOIN members m ON m.id = s.organizer_id
    WHERE m.active = 1`);
  for (const one of series) {
    if (!ahead.has(one.id) && visible.has(one.organizer_id)) rows.push(...await seriesDateRows(db, member, one, now));
  }
  const { featured, others } = orderHomeMeetups(rows, now, timeZone);
  return { featured, yourMeetups: others.slice(0, 3) };
}

@Controller('home')
export class HomeController {
  constructor(private readonly accounts: Accounts) {}

  @Get()
  dashboard(@Req() request: Request): Promise<HomeDashboard> {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const now = Date.now();
      const bounds = [member.id, now, now - homeActivityWindow];
      const timeZone = member.home_time_zone ?? legacyTimeZone;
      const today = new Date(zonedDate(now, timeZone)).toISOString().slice(0, 10);
      const feed = await homeFeed(db, bounds);
      const upcoming = await homeMeetups(db, bounds, today, 'attending');
      const invitation = upcoming.length ? null : (await homeMeetups(db, bounds, today, 'invited'))[0] ?? null;
      const awaitingReply = await homeMeetups(db, bounds, today, 'unanswered', invitation?.id);
      const comingUp = (await homeMeetups(db, bounds, today, 'all'))
        .map(meetup => ({ meetup, start: meetup.start ?? zonedTime(utcDate(meetup.startDate), timeZone) }))
        .sort((a, b) => a.start - b.start || a.meetup.id - b.meetup.id)
        .map(({ meetup }) => meetup);
      const ideasGainingInterest = await db.query<HomeDashboard['ideasGainingInterest']>(`${visibleMembers}
        SELECT i.id, i.title, COUNT(*) AS interestCount, i.expires_at AS expiresAt
        FROM activity_ideas i JOIN visible author ON author.id = i.author_id
        JOIN activity_idea_interests r ON r.idea_id = i.id JOIN visible interested ON interested.id = r.member_id
        CROSS JOIN bounds b
        WHERE i.closed_reason IS NULL AND i.meetup_id IS NULL AND i.expires_at > b.now
        GROUP BY i.id ORDER BY interestCount DESC, i.created_at DESC, i.id DESC LIMIT 3`, bounds);
      const attention = await db.query<(HomeActivity & { changesJson: string | null })[]>(`${visibleMembers} ${meetupChanges(true)}
        AND EXISTS (SELECT 1 FROM home_meetup_change_recipients r WHERE r.change_id = c.id AND r.member_id = b.viewer)
        ORDER BY createdAt DESC, c.id DESC LIMIT 3`, bounds);
      const reminders = await connectionReminders(db, member.id, undefined, now);
      return { ...await homeCards(db, member, now, timeZone), feed, upcoming, invitation, awaitingReply, comingUp, ideasGainingInterest, reminders,
        attention: attention.map(({ changesJson, ...activity }) => changesJson === null ? activity
          : { ...activity, changes: JSON.parse(changesJson) as HomeMeetupChange[] }),
      };
    });
  }
}
