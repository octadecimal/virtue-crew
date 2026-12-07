import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { flag, id } from './input';
import { blockedPair, isBlocked } from './member-boundaries';
import type { MeetupType, WelcomeGreeting, WelcomePerson, WelcomeState } from './meetup-limits';
import { invalidateNotifications, queueNotification } from './notifications';
import { minute } from './schedule';

type WelcomeMeetup = {
  id: number;
  meetup_type: MeetupType;
  confirmed_start: number | null;
  duration_minutes: number;
  proposal_version: number;
};
type RequestRow = {
  id: number;
  meetup_id: number;
  requester_id: number | null;
  buddy_id: number | null;
  proposal_version: number;
  status: 'pending' | 'accepted' | 'declined' | 'canceled' | 'unavailable';
};

const active = "status IN ('pending', 'accepted')";
const requestTagPrefix = 'meetup-welcome-request-';
const requestTag = (requestId: number) => requestTagPrefix + requestId;
const meetupEnd = (meetup: WelcomeMeetup) => (meetup.confirmed_start ?? 0) + meetup.duration_minutes * minute;
const unavailable = () => new ConflictException('This welcome option is no longer available. Refresh and try again.');

function phase(meetup: WelcomeMeetup, now: number): WelcomeState['phase'] {
  if (meetup.meetup_type !== 'inPerson' || meetup.confirmed_start === null || meetupEnd(meetup) <= now) return 'hidden';
  return now < meetup.confirmed_start ? 'upcoming' : 'started';
}

const eligibleMember = `m.active = 1 AND COALESCE((
  SELECT r.answer FROM meetup_rsvps r WHERE r.meetup_id = meetup.id AND r.member_id = m.id
    AND r.proposal_version = meetup.proposal_version
), CASE WHEN m.id = meetup.organizer_id AND meetup.series_id IS NULL THEN 'yes' END) = 'yes'`;

async function eligiblePerson(db: EntityManager, meetupId: number, memberId: number) {
  const [person] = await db.query<WelcomePerson[]>(`
    SELECT m.id, m.display_name AS displayName FROM members m CROSS JOIN meetups meetup
    WHERE meetup.id = ? AND m.id = ? AND ${eligibleMember}
  `, [meetupId, memberId]);
  return person;
}

export async function pruneWelcome(db: EntityManager, now = Date.now(), meetupId?: number) {
  const scope = meetupId === undefined ? '' : 'AND meetup_id = ?';
  const params = meetupId === undefined ? [now] : [now, meetupId];
  const started = `meetup_id IN (SELECT id FROM meetups WHERE confirmed_start <= ?) ${scope}`;
  const ended = `meetup_id IN (SELECT id FROM meetups WHERE
    COALESCE(confirmed_start, proposed_start) + duration_minutes * ${minute} <= ?) ${scope}`;
  await db.query(`DELETE FROM meetup_welcome_requests WHERE ${ended}`, params);
  await db.query(`DELETE FROM meetup_welcome_volunteers WHERE ${started}`, params);
  const expired = await db.query<{ id: number }[]>(`
    UPDATE meetup_welcome_requests SET status = 'unavailable' WHERE status = 'pending' AND ${started} RETURNING id
  `, params);
  for (const { id } of expired) await invalidateNotifications(db, requestTag(id), ['confirmed']);
}

async function visibleGreeting(db: EntityManager, meetup: WelcomeMeetup, request: RequestRow, viewerId: number): Promise<WelcomeGreeting | null> {
  const { status } = request;
  const peerId = request.requester_id === viewerId ? request.buddy_id : request.requester_id;
  if (peerId === null || request.proposal_version !== meetup.proposal_version || (status !== 'pending' && status !== 'accepted')) return null;
  const person = await eligiblePerson(db, meetup.id, peerId);
  if (!person || await isBlocked(db, viewerId, peerId)) return null;
  return { id: request.id, status, person };
}

export async function readWelcome(db: EntityManager, meetup: WelcomeMeetup, viewerId: number): Promise<WelcomeState> {
  const now = Date.now();
  await pruneWelcome(db, now, meetup.id);
  const state: WelcomeState = {
    proposalVersion: meetup.proposal_version, phase: phase(meetup, now),
    eligible: false, volunteering: false, volunteers: [], outgoing: null, incoming: [],
  };
  if (state.phase === 'hidden' || !await eligiblePerson(db, meetup.id, viewerId)) return state;
  state.eligible = true;
  const rows = await db.query<RequestRow[]>(`
    SELECT * FROM meetup_welcome_requests WHERE meetup_id = ? AND (requester_id = ? OR (buddy_id = ? AND ${active}))
    ORDER BY id DESC
  `, [meetup.id, viewerId, viewerId]);
  const outgoing = rows.find(row => row.requester_id === viewerId);
  if (outgoing && outgoing.status !== 'canceled') {
    state.outgoing = await visibleGreeting(db, meetup, outgoing, viewerId) ?? { status: 'unavailable' };
  }
  for (const row of rows.reverse()) {
    if (row.buddy_id !== viewerId) continue;
    const greeting = await visibleGreeting(db, meetup, row, viewerId);
    if (greeting) state.incoming.push(greeting);
  }
  state.volunteering = state.incoming.some(row => row.status === 'accepted');
  if (state.phase === 'upcoming') {
    state.volunteering ||= await volunteering(db, meetup, viewerId);
    state.volunteers = await db.query<WelcomePerson[]>(`
      WITH viewer(id) AS (VALUES (?))
      SELECT m.id, m.display_name AS displayName FROM meetup_welcome_volunteers v
      JOIN members m ON m.id = v.member_id JOIN meetups meetup ON meetup.id = v.meetup_id CROSS JOIN viewer
      WHERE v.meetup_id = ? AND v.proposal_version = meetup.proposal_version AND m.id <> viewer.id
        AND ${eligibleMember} AND NOT ${blockedPair('m.id', 'viewer.id')}
        AND NOT EXISTS (SELECT 1 FROM meetup_welcome_requests r WHERE r.meetup_id = meetup.id
          AND r.buddy_id = m.id AND r.proposal_version = meetup.proposal_version
          AND (r.status = 'accepted' OR (r.requester_id = viewer.id AND r.status = 'declined')))
      ORDER BY m.display_name COLLATE NOCASE, m.id
    `, [viewerId, meetup.id]);
  }
  return state;
}

async function volunteering(db: EntityManager, meetup: WelcomeMeetup, memberId: number) {
  const [offer] = await db.query(`
    SELECT 1 FROM meetup_welcome_volunteers WHERE meetup_id = ? AND member_id = ? AND proposal_version = ?
  `, [meetup.id, memberId, meetup.proposal_version]);
  return Boolean(offer);
}

async function notifyWelcome(db: EntityManager, meetup: WelcomeMeetup, row: RequestRow, recipient: number | null) {
  if (recipient === null) return;
  const expiresAt = row.status === 'pending' ? meetup.confirmed_start ?? 0 : meetupEnd(meetup);
  if (expiresAt <= Date.now() || meetup.confirmed_start === null || meetup.meetup_type !== 'inPerson') return;
  const tag = requestTag(row.id);
  await db.query("DELETE FROM push_jobs WHERE category = 'confirmed' AND tag = ? AND member_id = ?", [tag, recipient]);
  await queueNotification(db, recipient, 'confirmed', {
    title: 'Meetup welcome update', body: 'Open Virtue Crew to see the update.',
    url: `/meetups/${meetup.id}`, tag: `meetup-welcome-${meetup.id}`,
  }, undefined, null, undefined, { tag, expiresAt });
}

async function setStatus(db: EntityManager, row: RequestRow, status: RequestRow['status']) {
  await invalidateNotifications(db, requestTag(row.id), ['confirmed']);
  await db.query('UPDATE meetup_welcome_requests SET status = ? WHERE id = ?', [status, row.id]);
  return { ...row, status };
}

type WelcomeScope = { meetupId: number; memberId?: never } | {
  memberId: number; meetupId?: number; peerId?: number; deleting?: boolean;
};

export async function invalidateWelcome(db: EntityManager, scope: WelcomeScope, { actorId, notify = true }: {
  actorId?: number; notify?: boolean;
} = {}) {
  await pruneWelcome(db, Date.now(), scope.meetupId);
  const byMeetup = scope.memberId === undefined;
  const pair = !byMeetup && scope.peerId !== undefined;
  const offerFilter = byMeetup ? '1' : pair ? 'member_id IN (?, ?)' : 'member_id = ?';
  const params = byMeetup ? [] : pair ? [scope.memberId, scope.peerId] : [scope.memberId];
  const meetupParams = scope.meetupId === undefined ? [] : [scope.meetupId];
  const offers = await db.query<{ meetup_id: number }[]>(`
    ${pair ? 'SELECT meetup_id FROM' : 'DELETE FROM'}
    meetup_welcome_volunteers WHERE ${offerFilter} ${meetupParams.length ? 'AND meetup_id = ?' : ''}
    ${pair ? '' : 'RETURNING meetup_id'}
  `, [...params, ...meetupParams]);
  const requestFilter = byMeetup ? '1' : pair
    ? '((r.requester_id = ? AND r.buddy_id = ?) OR (r.buddy_id = ? AND r.requester_id = ?))'
    : '? IN (r.requester_id, r.buddy_id)';
  const rows = await db.query<(RequestRow & WelcomeMeetup)[]>(`
    SELECT r.*, m.meetup_type, m.confirmed_start, m.duration_minutes
    FROM meetup_welcome_requests r JOIN meetups m ON m.id = r.meetup_id
    WHERE ${requestFilter} ${meetupParams.length ? 'AND r.meetup_id = ?' : ''}
  `, [...params, ...(pair ? params : []), ...meetupParams]);
  const changed = new Set(offers.map(row => row.meetup_id));
  for (const row of rows) {
    changed.add(row.meetup_id);
    if (row.status === 'pending' || row.status === 'accepted') {
      const closed = await setStatus(db, row, 'unavailable');
      if (notify) {
        for (const recipient of [row.requester_id, row.buddy_id]) {
          if (recipient !== actorId) await notifyWelcome(db, { ...row, id: row.meetup_id }, closed, recipient);
        }
      }
    } else if (byMeetup || pair) {
      await invalidateNotifications(db, requestTag(row.id), ['confirmed']);
    } else {
      await db.query("DELETE FROM push_jobs WHERE category = 'confirmed' AND tag = ? AND member_id = ?",
        [requestTag(row.id), scope.memberId]);
    }
    if (!byMeetup && scope.deleting) {
      // Keep the surviving participant's neutral status after removing the deleted account's identity.
      if (row.requester_id === null || row.buddy_id === null) {
        await db.query('DELETE FROM meetup_welcome_requests WHERE id = ?', [row.id]);
      } else {
        await db.query(`UPDATE meetup_welcome_requests SET
          requester_id = NULLIF(requester_id, ?), buddy_id = NULLIF(buddy_id, ?)
          WHERE id = ?`, [scope.memberId, scope.memberId, row.id]);
      }
    }
  }
  return [...changed];
}

function activeWelcomeRequests(db: EntityManager, meetup: WelcomeMeetup) {
  return db.query<RequestRow[]>(`
    SELECT * FROM meetup_welcome_requests WHERE meetup_id = ? AND proposal_version = ? AND ${active}
  `, [meetup.id, meetup.proposal_version]);
}

export async function welcomeDetailRecipients(db: EntityManager, meetup: WelcomeMeetup, actorId: number) {
  await pruneWelcome(db, Date.now(), meetup.id);
  return (await activeWelcomeRequests(db, meetup)).flatMap(row => [row.requester_id, row.buddy_id])
    .filter((id): id is number => id !== null && id !== actorId);
}

export async function notifyWelcomeDetails(db: EntityManager, meetup: WelcomeMeetup, actorId: number) {
  const rows = await activeWelcomeRequests(db, meetup);
  for (const row of rows) {
    for (const recipient of [row.requester_id, row.buddy_id]) {
      if (recipient !== actorId) await notifyWelcome(db, meetup, row, recipient);
    }
  }
}

export async function changeWelcome(db: EntityManager, meetup: WelcomeMeetup, memberId: number, body: Record<string, unknown>,
  kind: 'volunteer' | 'request' | 'respond', requestId?: number) {
  const now = Date.now();
  await pruneWelcome(db, now, meetup.id);
  const timing = phase(meetup, now);
  if (timing === 'hidden') throw unavailable();
  if (!await eligiblePerson(db, meetup.id, memberId)) throw new ForbiddenException('Reply Yes to use meetup welcome.');
  const { id: meetupId, proposal_version: version } = meetup;
  const outgoing = () => db.query<RequestRow[]>(`
    SELECT * FROM meetup_welcome_requests WHERE meetup_id = ? AND requester_id = ? AND ${active}
  `, [meetupId, memberId]);
  if (kind === 'volunteer') {
    const enabled = flag(body.enabled, 'Volunteering');
    if (timing !== 'upcoming') throw unavailable();
    if (!enabled) {
      const [offer] = await db.query(`
        DELETE FROM meetup_welcome_volunteers WHERE meetup_id = ? AND member_id = ? RETURNING member_id
      `, [meetupId, memberId]);
      if (!offer) return false;
      await releaseWelcomeRequests(db, meetup, memberId);
      return true;
    }
    if ((await outgoing()).length) throw unavailable();
    const [saved] = await db.query(`
      INSERT INTO meetup_welcome_volunteers VALUES (?, ?, ?) ON CONFLICT(meetup_id, member_id) DO NOTHING RETURNING member_id
    `, [meetupId, memberId, version]);
    return Boolean(saved);
  }
  if (kind === 'request') {
    const buddyId = id(body.buddyId);
    if (timing !== 'upcoming' || buddyId === memberId || await volunteering(db, meetup, memberId)) throw unavailable();
    const [existing] = await outgoing();
    if (existing?.buddy_id === buddyId && existing.proposal_version === version && await visibleGreeting(db, meetup, existing, memberId)) return false;
    if (existing || !await volunteering(db, meetup, buddyId) || !await eligiblePerson(db, meetupId, buddyId)
      || await isBlocked(db, memberId, buddyId)) throw unavailable();
    const [unavailableBuddy] = await db.query(`
      SELECT 1 FROM meetup_welcome_requests WHERE meetup_id = ? AND buddy_id = ? AND proposal_version = ?
        AND (status = 'accepted' OR (requester_id = ? AND status = 'declined')) LIMIT 1
    `, [meetupId, buddyId, version, memberId]);
    if (unavailableBuddy) throw unavailable();
    await db.query(`
      DELETE FROM push_jobs WHERE category = 'confirmed' AND tag IN (
        SELECT ? || id FROM meetup_welcome_requests WHERE meetup_id = ?
          AND ((requester_id = ? AND buddy_id = ?) OR (requester_id = ? AND buddy_id = ?))
      )
    `, [requestTagPrefix, meetupId, memberId, buddyId, buddyId, memberId]);
    const [request] = await db.query<RequestRow[]>(`
      INSERT INTO meetup_welcome_requests(meetup_id, requester_id, buddy_id, proposal_version, status)
      VALUES (?, ?, ?, ?, 'pending') RETURNING *
    `, [meetupId, memberId, buddyId, version]);
    await notifyWelcome(db, meetup, request, buddyId);
    return true;
  }

  const action = body.action;
  if (action !== 'accept' && action !== 'decline' && action !== 'cancel') {
    throw new BadRequestException('Choose accept, decline, or cancel.');
  }
  const [row] = await db.query<RequestRow[]>(`
    SELECT * FROM meetup_welcome_requests WHERE id = ? AND meetup_id = ? AND proposal_version = ?
      AND ? IN (requester_id, buddy_id)
  `, [requestId, meetupId, version, memberId]);
  if (!row) throw new NotFoundException('Welcome request not found.');
  const isBuddy = row.buddy_id === memberId;
  if (!isBuddy && action !== 'cancel') throw new ForbiddenException('Only the selected buddy can respond.');
  if (action !== 'cancel' && timing !== 'upcoming') throw unavailable();
  if ((action === 'accept' && row.status === 'accepted') || (action === 'decline' && row.status === 'declined')
    || (action === 'cancel' && row.status === 'canceled')) return false;
  if (!await visibleGreeting(db, meetup, row, memberId)) throw unavailable();
  if (action === 'accept') {
    if (row.status !== 'pending' || !await volunteering(db, meetup, memberId)) throw unavailable();
    const accepted = await setStatus(db, row, 'accepted');
    await notifyWelcome(db, meetup, accepted, row.requester_id);
    await releaseWelcomeRequests(db, meetup, memberId, row.id);
  } else if (action === 'decline') {
    if (row.status !== 'pending') throw unavailable();
    await notifyWelcome(db, meetup, await setStatus(db, row, 'declined'), row.requester_id);
  } else if (isBuddy) {
    await db.query('DELETE FROM meetup_welcome_volunteers WHERE meetup_id = ? AND member_id = ?', [meetupId, memberId]);
    await releaseWelcomeRequests(db, meetup, memberId);
  } else {
    await notifyWelcome(db, meetup, await setStatus(db, row, 'canceled'), row.buddy_id);
  }
  return true;
}

async function releaseWelcomeRequests(db: EntityManager, meetup: WelcomeMeetup, buddyId: number, acceptedId?: number) {
  const rows = await db.query<RequestRow[]>(`
    SELECT * FROM meetup_welcome_requests WHERE meetup_id = ? AND buddy_id = ? AND ${active} AND id IS NOT ?
  `, [meetup.id, buddyId, acceptedId ?? null]);
  for (const row of rows) {
    await notifyWelcome(db, meetup, await setStatus(db, row, 'unavailable'), row.requester_id);
  }
}
