import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header,
  HttpCode, Injectable, NotFoundException, Param, Patch, Post, Query, Req, Res, ServiceUnavailableException,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { EntityManager } from 'typeorm';
import { recordActivity, removalReason } from './admin-activity';
import { ideaForConversion, linkIdeaMeetup } from './activity-ideas';
import { activeAvailability, availableMembers, bestDailySuggestion, fullDurationMembers, hasFreeTime, meetupSuggestions, proposalScheduleFits, suggestionDetails } from './availability';
import { Accounts, type Member } from './auth';
import { ChatNotices, hasAttendanceNotice } from './chat';
import { createDailyRoom, dailyJoinUrl, deleteDailyRooms } from './daily';
import { Database } from './database';
import { compareMeetupPlans, recordHomeMeetupChange } from './home-meetup-changes';
import { flag, id, meetupType, object, optionalDescription, optionalLocation, trimmed } from './input';
import { isBlocked, requireBoundaryOwner, requireOpenPair } from './member-boundaries';
import { meetupFeedbackMaxLength, meetupWelcomeNoteMaxLength, virtualMeetupWindow, type MeetupType } from './meetup-limits';
import { listMeetupPhotos, meetupPhotoImage, removeMeetupPhoto, requireMeetupPhotosStarted, saveMeetupPhoto } from './meetup-photos';
import { hasProjectedStart, insertSeriesSlot, isUngeneratedSlot, materializeSeries, projectedSeriesDates, reservedOrdinals, seriesDate, seriesSlot, seriesTemplateAt,
  seriesWallTime, upcomingSlots, updateSeriesSuffix, type MeetupSeries, type SeriesFrequency } from './meetup-series';
import { submitMeetupPhotoReport } from './message-reports';
import { changeWelcome, invalidateWelcome, notifyWelcomeDetails, pruneWelcome, readWelcome, welcomeDetailRecipients } from './meetup-welcome';
import { invalidateNotifications, queueMeetupSeriesSummary, queueNotification, type NotificationCategory } from './notifications';
import { dateBounds, day, formatMeetupTime, legacyTimeZone, minute, parseTimeZone, timestamp, utcDate, zonedDate, zonedTime, type Suggestion, type Window } from './schedule';

interface Meetup {
  id: number;
  title: string;
  description: string | null;
  welcome_note: string | null;
  start_date: string;
  end_date: string;
  planning_time_zone: string;
  duration_minutes: number;
  organizer_id: number;
  organizer_name: string;
  photos_open: number;
  confirmed_start: number | null;
  meeting_spot: string | null;
  meeting_address: string | null;
  meetup_type: MeetupType;
  daily_room_name: string | null;
  daily_room_url: string | null;
  proposed_start: number | null;
  proposal_version: number;
  series_id: number | null;
  series_ordinal: number | null;
  series_frequency: SeriesFrequency | null;
  series_adjusted: number;
}

const meetupSelect = `
  SELECT m.*, organizer.display_name AS organizer_name, s.frequency AS series_frequency
  FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
  LEFT JOIN meetup_series s ON s.id = m.series_id
`;

type MeetupNotificationContext = Pick<Meetup, 'id' | 'title' | 'organizer_id' | 'proposal_version' | 'series_id'>;
type MeetupNotification = {
  category: 'invitation' | 'proposal' | 'confirmed' | 'reminder';
  audience: 'invited' | 'affected' | 'attending' | 'retained' | 'replyAgain';
  title: string;
  body: string;
  actorId?: number;
  deliverAt?: number;
  url?: string;
  excludedCategory?: 'proposal';
};

const meetupTag = (meetupId: number) => `meetup-${meetupId}`;
const seriesTag = (seriesId: number) => `meetup-series-${seriesId}`;

function meetupAudience(db: EntityManager, meetup: MeetupNotificationContext,
  notice: Pick<MeetupNotification, 'audience' | 'actorId'>) {
  const audience = {
    invited: 'm.id <> ?',
    affected: "(m.id = ? OR r.answer IS NOT 'no')",
    attending: "COALESCE(r.answer, CASE WHEN m.id = ? AND ? IS NULL THEN 'yes' END) IN ('yes', 'maybe')",
    retained: "(m.id <> ? AND r.answer = 'yes')",
    replyAgain: '(m.id <> ? AND r.answer IS NULL)',
  }[notice.audience];
  return db.query<{ id: number }[]>(`
    SELECT m.id FROM members m LEFT JOIN meetup_rsvps r ON r.member_id = m.id
      AND r.meetup_id = ? AND r.proposal_version = ?
    WHERE m.active = 1 AND ${audience} AND m.id IS NOT ?
  `, [meetup.id, meetup.proposal_version, meetup.organizer_id, ...(notice.audience === 'attending' ? [meetup.series_id] : []), notice.actorId ?? null]);
}

async function notifyMeetup(db: EntityManager, meetup: MeetupNotificationContext, notice: MeetupNotification) {
  const members = await meetupAudience(db, meetup, notice);
  const payload = {
    title: notice.title, body: notice.body, url: notice.url ?? `/meetups/${meetup.id}`, tag: meetupTag(meetup.id),
  };
  for (const member of members) {
    await queueNotification(db, member.id, notice.category, payload, notice.deliverAt, notice.excludedCategory);
  }
}

async function refreshSeriesSummary(db: EntityManager, seriesId: number | null, refreshPending = true) {
  if (seriesId === null) return;
  const [series] = await db.query<{ frequency: SeriesFrequency; remaining: number }[]>(`
    SELECT frequency, EXISTS (SELECT 1 FROM meetups WHERE series_id = s.id) AS remaining
    FROM meetup_series s WHERE s.id = ?
  `, [seriesId]);
  const remaining = Boolean(series.remaining);
  const label = frequencyLabel(series.frequency);
  const payload = {
    tag: seriesTag(seriesId), url: '/meetups',
    title: `${label} meetups ${remaining ? 'updated' : 'canceled'}`,
    body: remaining ? 'Open Virtue Crew to see the current dates and check your replies.' : `All dates in this ${series.frequency} series were canceled.`,
  };
  if (refreshPending) await db.query(`UPDATE push_jobs SET payload = json_set(?, '$.memberId', member_id),
    version = version + 1 WHERE tag = ? AND expires_at > ?`,
  [JSON.stringify(payload), payload.tag, Date.now()]);
  return { payload, remaining, label };
}

type SeriesAudiences = Map<NotificationCategory, Set<number>>;

async function addSeriesAudience(db: EntityManager, audiences: SeriesAudiences, category: NotificationCategory,
  meetup: MeetupNotificationContext, audience: MeetupNotification['audience'], actorId: number) {
  const members = await meetupAudience(db, meetup, { audience, actorId });
  for (const member of members) audiences.get(category)!.add(member.id);
}

async function sendSeriesUpdate(db: EntityManager, seriesId: number, audiences: SeriesAudiences, stopped = false, refreshPending = true) {
  const { payload, remaining, label } = (await refreshSeriesSummary(db, seriesId, refreshPending))!;
  if (stopped && remaining) {
    payload.title = `${label} meetups canceled`;
    payload.body = 'Later dates were canceled. Open Virtue Crew to see the remaining meetups.';
  }
  await queueMeetupSeriesSummary(db, payload, audiences);
}

async function removeMeetup(
  db: EntityManager, meetup: MeetupNotificationContext & Pick<Meetup, 'confirmed_start' | 'series_id'>, actorId: number,
  audiences?: SeriesAudiences,
) {
  await recordHomeMeetupChange(db, actorId === meetup.organizer_id ? meetup : { ...meetup, title: 'A crew meetup' }, null);
  await invalidateNotifications(db, meetupTag(meetup.id), ['invitation', 'proposal', 'confirmed', 'rsvp', 'reminder']);
  const audience = meetup.confirmed_start === null ? 'invited' : 'affected';
  if (audiences) await addSeriesAudience(db, audiences, 'confirmed', meetup, audience, actorId);
  else await notifyMeetup(db, meetup, {
    category: 'confirmed', audience, actorId,
    title: 'Meetup canceled', body: `${meetup.title} was canceled.`, url: '/meetups',
  });
  await db.query('DELETE FROM meetups WHERE id = ?', [meetup.id]);
}

export async function removeOrganizedMeetups(db: EntityManager, organizerId: number, actorId: number) {
  const meetups = await db.query<(MeetupNotificationContext & Pick<Meetup, 'confirmed_start' | 'daily_room_name' | 'series_id'>)[]>(`
    SELECT id, title, organizer_id, proposal_version, confirmed_start, daily_room_name, series_id FROM meetups WHERE organizer_id = ?
  `, [organizerId]);
  const summaries = new Map<number, SeriesAudiences>();
  for (const meetup of meetups) {
    const seriesId = meetup.series_id;
    if (seriesId === null) {
      await removeMeetup(db, meetup, actorId);
    } else {
      const audiences = summaries.get(seriesId) ?? new Map([['confirmed', new Set<number>()]]);
      summaries.set(seriesId, audiences);
      await removeMeetup(db, meetup, actorId, audiences);
    }
  }
  for (const [seriesId, audiences] of summaries) await sendSeriesUpdate(db, seriesId, audiences, true);
  await db.query('DELETE FROM meetup_series WHERE organizer_id = ?', [organizerId]);
  return meetups;
}

function activeMembers(db: EntityManager) {
  return db.query<Pick<Member, 'id' | 'weekly_availability' | 'home_time_zone'>[]>(
    'SELECT id, weekly_availability, home_time_zone FROM members WHERE active = 1',
  );
}

type RsvpCounts = { canMakeIt: number; maybe: number; cantMakeIt: number };

async function rsvpCounts(db: EntityManager, meetupIds: number[]) {
  if (!meetupIds.length) return new Map<number, RsvpCounts>();
  const counts = await db.query<({ id: number } & RsvpCounts)[]>(`
    SELECT m.id, COUNT(CASE WHEN r.answer = 'yes' THEN 1 END)
      + CASE WHEN m.series_id IS NULL AND organizer.active = 1
        AND COUNT(CASE WHEN r.member_id = m.organizer_id THEN 1 END) = 0 THEN 1 ELSE 0 END AS canMakeIt,
      COUNT(CASE WHEN r.answer = 'maybe' THEN 1 END) AS maybe,
      COUNT(CASE WHEN r.answer = 'no' THEN 1 END) AS cantMakeIt
    FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
    LEFT JOIN meetup_rsvps r ON r.meetup_id = m.id AND r.proposal_version = m.proposal_version
      AND r.member_id IN (SELECT id FROM members WHERE active = 1)
    WHERE m.id IN (SELECT value FROM json_each(?))
    GROUP BY m.id
  `, [JSON.stringify(meetupIds)]);
  return new Map(counts.map(({ id, ...tally }) => [id, tally]));
}

type Rsvp = 'yes' | 'maybe' | 'no';

function meetupSummary(meetup: Meetup) {
  return {
    id: meetup.id,
    title: meetup.title,
    startDate: meetup.start_date,
    endDate: meetup.end_date,
    planningTimeZone: meetup.planning_time_zone,
    durationMinutes: meetup.duration_minutes,
    organizerId: meetup.organizer_id,
    organizerName: meetup.organizer_name,
    confirmedStart: meetup.confirmed_start === null ? null : new Date(meetup.confirmed_start).toISOString(),
    meetingSpot: meetup.meeting_spot,
    meetingAddress: meetup.meeting_address,
    meetupType: meetup.meetup_type,
    hasVideoCall: meetup.meetup_type === 'virtual' && meetup.confirmed_start !== null &&
      Boolean(meetup.daily_room_name && meetup.daily_room_url),
    proposedStart: meetup.proposed_start === null ? null : new Date(meetup.proposed_start).toISOString(),
    proposalVersion: meetup.proposal_version,
    ...(meetup.series_id !== null && { seriesId: meetup.series_id, seriesOrdinal: meetup.series_ordinal,
      seriesFrequency: meetup.series_frequency, seriesAdjusted: Boolean(meetup.series_adjusted) }),
  };
}

function inviteeProposal(meetup: Meetup, memberId: number, start = meetup.confirmed_start === null ? meetup.proposed_start : null) {
  if ((meetup.organizer_id === memberId && meetup.series_id === null) || start === null) return [];
  return [{ id: meetup.id, start, end: start + meetup.duration_minutes * minute }];
}

async function findMeetup(db: EntityManager, meetupId: string) {
  const [meetup] = await db.query<Meetup[]>(meetupSelect + ' WHERE m.id = ?', [id(meetupId)]);
  if (!meetup) throw new NotFoundException('Meetup not found.');
  return meetup;
}

const feedbackNotFound = 'Private feedback is unavailable.';
const feedbackBlocked = 'You can’t send or edit feedback while either of you has blocked the other.';

function feedbackAvailable(meetup: Meetup) {
  return meetup.confirmed_start !== null && meetup.confirmed_start + meetup.duration_minutes * minute <= Date.now();
}

async function hasFeedbackRsvp(db: EntityManager, meetup: Meetup, memberId: number) {
  const [eligible] = await db.query(`SELECT 1 FROM meetup_rsvps
    WHERE meetup_id = ? AND member_id = ? AND proposal_version = ? AND answer IN ('yes', 'maybe')`,
  [meetup.id, memberId, meetup.proposal_version]);
  return Boolean(eligible);
}

type FeedbackRow = {
  authorId: number; authorName: string; workedWell: string; couldImprove: string; createdAt: number; updatedAt: number;
};

async function feedbackEntries(db: EntityManager, meetupId: number, authorId?: number) {
  const rows = await db.query<FeedbackRow[]>(`
    SELECT f.author_id AS authorId, m.display_name AS authorName, f.worked_well AS workedWell,
      f.could_improve AS couldImprove, f.created_at AS createdAt, f.updated_at AS updatedAt
    FROM meetup_feedback f JOIN members m ON m.id = f.author_id
    WHERE f.meetup_id = ? ${authorId === undefined ? '' : 'AND f.author_id = ?'}
    ORDER BY f.created_at DESC, f.author_id
  `, authorId === undefined ? [meetupId] : [meetupId, authorId]);
  return rows.map(({ createdAt, updatedAt, ...entry }) => ({
    ...entry, createdAt: new Date(createdAt).toISOString(), updatedAt: new Date(updatedAt).toISOString(),
  }));
}

async function requireReschedulable(db: EntityManager, meetupId: number) {
  const [feedback] = await db.query('SELECT 1 FROM meetup_feedback WHERE meetup_id = ? LIMIT 1', [meetupId]);
  if (feedback) throw new ConflictException('This meetup has private feedback. Use Meet Again to plan another meetup.');
}

function requirePending(meetup: Meetup) {
  if (meetup.confirmed_start !== null) throw new ConflictException('This meetup is already confirmed.');
}

function canManageMeetup(meetup: Meetup, member: Member) {
  return Boolean(member.is_admin) || meetup.organizer_id === member.id;
}

function requireMeetupManager(meetup: Meetup, member: Member) {
  if (!canManageMeetup(meetup, member)) {
    throw new ForbiddenException('Only the organizer or an administrator can manage this meetup.');
  }
}

function meetupDuration(value: unknown) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 1440) {
    throw new BadRequestException('Duration must be 1–1440 whole minutes.');
  }
  return value;
}

function optionalWelcomeNote(value: unknown) {
  return value == null ? null : trimmed(value, 'Welcome note', meetupWelcomeNoteMaxLength, 0) || null;
}

function within(window: Window, bounds: Window) {
  return window.start >= bounds.start && window.end <= bounds.end;
}

function proposalVersion(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new BadRequestException('Proposal version must be a non-negative whole number.');
  }
  return value;
}

type MeetupSchedule = Pick<Meetup, 'start_date' | 'end_date' | 'planning_time_zone' | 'duration_minutes'>;

function meetupSchedule(body: Record<string, unknown>, member: Member, meetup?: Meetup): MeetupSchedule {
  const planningTimeZone = body.planningTimeZone === undefined
    ? meetup?.planning_time_zone ?? member.home_time_zone ?? legacyTimeZone : parseTimeZone(body.planningTimeZone);
  if (meetup && planningTimeZone !== meetup.planning_time_zone) {
    throw new BadRequestException('The planning time zone is set when the meetup is created.');
  }
  const from = body.startDate === undefined ? meetup?.start_date : body.startDate;
  const through = body.endDate === undefined ? meetup?.end_date : body.endDate;
  dateBounds(from, through, planningTimeZone);
  return {
    start_date: from as string,
    end_date: through as string,
    planning_time_zone: planningTimeZone,
    duration_minutes: meetupDuration(body.durationMinutes === undefined ? meetup?.duration_minutes : body.durationMinutes),
  };
}

function requireOrganizerVersion(meetup: Meetup, member: Member, version: unknown) {
  if (meetup.organizer_id !== member.id) throw new ForbiddenException('Only the organizer can choose a time.');
  if (proposalVersion(version) !== meetup.proposal_version) {
    throw new ConflictException('The proposed time changed. Refresh and try again.');
  }
}

function requestsNearby(body: Record<string, unknown>) {
  return body.nearby !== undefined && flag(body.nearby, 'Nearby');
}

function proposalWindow(meetup: MeetupSchedule, value: unknown, nearby: boolean, now = Date.now()) {
  const start = timestamp(value);
  if (start <= now) throw new BadRequestException('Choose a future start time.');
  const window = { start, end: start + meetup.duration_minutes * minute };
  if (nearby) {
    if (!nearbyDateBounds(meetup).flat().some(bounds => within(window, bounds))) {
      throw new BadRequestException('Choose a time that fits on a nearby date.');
    }
  } else if (!within(window, dateBounds(meetup.start_date, meetup.end_date, meetup.planning_time_zone))) {
    throw new BadRequestException('Start and end must be in order and inside the meetup dates.');
  }
  return window;
}

function nearbyDateBounds(meetup: MeetupSchedule) {
  const start = utcDate(meetup.start_date);
  const end = utcDate(meetup.end_date);
  return [start - 3 * day, end + day].map(first => [first, first + day, first + 2 * day]
    .map(date => ({ start: zonedTime(date, meetup.planning_time_zone), end: zonedTime(date + day, meetup.planning_time_zone) })));
}

function currentTime(meetup?: Meetup) {
  return meetup?.confirmed_start ?? meetup?.proposed_start ?? null;
}

async function scheduleCoverage(db: EntityManager, organizer: number, bounds: Window, meetup?: Meetup) {
  const start = currentTime(meetup);
  const previous = meetup && start !== null ? { start, end: start + meetup.duration_minutes * minute } : null;
  const members = await activeMembers(db);
  const schedules = await activeAvailability(db, members, previous
    ? { start: Math.min(bounds.start, previous.start), end: Math.max(bounds.end, previous.end) } : bounds);
  const previousFits = previous ? fullDurationMembers(schedules, previous) : new Set<number>();
  const yes = previous && meetup ? await db.query<{ member_id: number }[]>(`
    SELECT r.member_id FROM meetup_rsvps r JOIN members m ON m.id = r.member_id
    WHERE r.meetup_id = ? AND r.proposal_version = ? AND r.answer = 'yes' AND m.active = 1 AND (m.id <> ? OR ? IS NOT NULL)
  `, [meetup.id, meetup.proposal_version, organizer, meetup.series_id]) : [];

  function evaluate(window: Window) {
    const fits = fullDurationMembers(schedules, window);
    const sameDay = previous && meetup
      && zonedDate(previous.start, meetup.planning_time_zone) === zonedDate(window.start, meetup.planning_time_zone);
    const retained = sameDay ? yes.map(row => row.member_id).filter(id => fits.has(id)) : [];
    return {
      retained,
      preview: {
        total: members.length,
        count: fits.size,
        organizerFits: fits.has(organizer),
        impact: previous ? {
          gained: [...fits].filter(id => !previousFits.has(id)).length,
          lost: [...previousFits].filter(id => !fits.has(id)).length,
          retainedYes: retained.length,
          replyAgainYes: yes.length - retained.length,
          replyAgain: members.length - Number(meetup?.series_id === null) - retained.length,
        } : null,
      },
    };
  }

  return { schedules, total: members.length, evaluate };
}

function availabilityAcknowledged(body: Record<string, unknown>) {
  return body.acknowledgeAvailability === undefined ? false : flag(body.acknowledgeAvailability, 'Availability acknowledgment');
}

function requireOrganizerAvailability(fits: boolean, acknowledged: boolean) {
  if (!fits && !acknowledged) throw new BadRequestException('Choose a time that fits your saved availability for the full meetup.');
}

async function saveProposal(db: EntityManager, meetup: Meetup, schedule: MeetupSchedule, window: Window,
  acknowledged = false, audiences?: SeriesAudiences, adjusted = false,
  details: Pick<Meetup, 'meetup_type' | 'meeting_spot' | 'meeting_address'> = meetup) {
  const { evaluate } = await scheduleCoverage(db, meetup.organizer_id, window, meetup);
  const { retained, preview } = evaluate(window);
  if (meetup.series_id === null) requireOrganizerAvailability(preview.organizerFits, acknowledged);
  await pruneWelcome(db, Date.now(), meetup.id);
  const version = meetup.proposal_version + 1;
  const roomName = details.meetup_type === 'virtual' ? randomUUID() : null;
  const [updated] = await db.query<{ id: number }[]>(`
    UPDATE meetups SET start_date = ?, end_date = ?, duration_minutes = ?, proposed_start = ?, proposal_version = ?,
      confirmed_start = NULL, daily_room_name = ?, daily_room_url = NULL, seed_confirmed = 0, series_adjusted = ?
    WHERE id = ? AND proposal_version = ? RETURNING id
  `, [schedule.start_date, schedule.end_date, schedule.duration_minutes, window.start, version, roomName, Number(adjusted),
    meetup.id, meetup.proposal_version]);
  if (!updated) throw new ConflictException('The proposed time changed. Refresh and try again.');
  await invalidateWelcome(db, { meetupId: meetup.id }, { notify: false });
  await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed', 'proposal', 'rsvp', 'reminder',
    ...(meetup.series_id !== null ? ['invitation' as const] : [])]);
  const time = formatMeetupTime(window.start, schedule.planning_time_zone);
  const previous = currentTime(meetup);
  const title = previous === null ? 'Meetup time proposed' : 'Meetup time changed';
  await recordHomeMeetupChange(db, meetup, title, compareMeetupPlans(meetup, {
    ...details, ...schedule, confirmed_start: null, proposed_start: window.start,
  }));
  const body = previous === null ? `${meetup.title} is proposed for ${time}.`
    : previous === window.start
      ? `${meetup.title} is now ${schedule.duration_minutes} minutes long, starting at ${time}.`
      : `${meetup.title} moved from ${formatMeetupTime(previous, schedule.planning_time_zone)} to ${time}.`;
  if (audiences) {
    await addSeriesAudience(db, audiences, 'proposal', meetup, 'invited', meetup.organizer_id);
    if (meetup.confirmed_start !== null) {
      await addSeriesAudience(db, audiences, 'confirmed', meetup, 'affected', meetup.organizer_id);
    }
  } else if (meetup.confirmed_start !== null) await notifyMeetup(db, meetup, {
    category: 'confirmed', audience: 'affected', actorId: meetup.organizer_id, excludedCategory: 'proposal', title,
    body: `${body} The new time is open for replies.`,
  });
  await db.query(`
    DELETE FROM meetup_rsvps WHERE meetup_id = ? AND member_id NOT IN (SELECT value FROM json_each(?))
      AND NOT (? IS NULL AND member_id = ? AND answer IN ('no', 'maybe'))
  `, [meetup.id, JSON.stringify(retained), meetup.series_id, meetup.organizer_id]);
  await db.query('UPDATE meetup_rsvps SET proposal_version = ? WHERE meetup_id = ?', [version, meetup.id]);
  if (audiences) return;
  const revised = { ...meetup, proposal_version: version };
  await notifyMeetup(db, revised, {
    category: 'proposal', audience: 'replyAgain', title,
    body: `${body} ${previous === null ? 'Open Virtue Crew to vote.' : 'Vote again.'}`,
  });
  if (retained.length) await notifyMeetup(db, revised, {
    category: 'proposal', audience: 'retained', title, body: `${body} Your Yes reply is still saved.`,
  });
}

function recurrenceEnd(value: unknown, firstDate: string) {
  if (value == null) return null;
  if (utcDate(value) < utcDate(firstDate)) throw new BadRequestException('The series end date must be on or after its first date.');
  return value as string;
}

function recurrenceFrequency(value: unknown): SeriesFrequency {
  if (value === undefined || value === 'weekly') return 'weekly';
  if (value === 'daily') return 'daily';
  throw new BadRequestException('Choose a daily or weekly repeat frequency.');
}

const frequencyLabel = (frequency: SeriesFrequency) => frequency === 'daily' ? 'Daily' : 'Weekly';

function seriesCreationRule(schedule: MeetupSchedule, window: Window, recurrence: Record<string, unknown>, frequency: SeriesFrequency) {
  const anchor_wall = seriesWallTime(window.start, schedule.planning_time_zone);
  const first_date = seriesDate(anchor_wall);
  const rule = { ...schedule, frequency, anchor_wall, first_date, end_date: recurrenceEnd(recurrence.endDate, first_date),
    anchor_ordinal: 0, next_ordinal: 0, stop_before_ordinal: null };
  if (seriesSlot(rule, 0)?.start !== window.start) {
    throw new BadRequestException('Choose the earlier occurrence of this repeated local time.');
  }
  return rule;
}

async function duplicateStart(db: EntityManager, organizer: number, title: string, starts: number[]) {
  const [duplicate] = await db.query<{ present: number }[]>(`
    SELECT 1 AS present FROM meetups WHERE organizer_id = ? AND title = ? COLLATE NOCASE
      AND COALESCE(confirmed_start, proposed_start) IN (SELECT value FROM json_each(?)) LIMIT 1
  `, [organizer, title, JSON.stringify(starts)]);
  if (duplicate) return true;
  const series = await db.query<MeetupSeries[]>('SELECT * FROM meetup_series WHERE organizer_id = ?', [organizer]);
  for (const rule of series) {
    if (await hasProjectedStart(db, rule, starts, { title })) return true;
  }
  return false;
}

function requireDstAcknowledgment(value: unknown, frequency: SeriesFrequency) {
  if (value !== true) throw new BadRequestException(`Acknowledge how ${frequency} dates handle clock changes.`);
}

function duplicateMeetup(message: string) {
  return new ConflictException({ message, code: 'meetup-duplicate' });
}

async function seriesFor(db: EntityManager, meetup: Meetup) {
  if (meetup.series_id === null) return null;
  const [series] = await db.query<MeetupSeries[]>('SELECT * FROM meetup_series WHERE id = ?', [meetup.series_id]);
  return series;
}

async function activeSeries(db: EntityManager, seriesId: string) {
  const [series] = await db.query<(MeetupSeries & { organizer_name: string })[]>(`
    SELECT s.*, m.display_name AS organizer_name FROM meetup_series s JOIN members m ON m.id = s.organizer_id
    WHERE s.id = ? AND m.active = 1
  `, [id(seriesId)]);
  if (!series) throw new NotFoundException('Meetup series not found.');
  return series;
}

async function scopedSeries(db: EntityManager, meetup: Meetup, body: Record<string, unknown>) {
  if (body.scope !== undefined && body.scope !== 'one' && body.scope !== 'future') {
    throw new BadRequestException('Choose which meetups to change.');
  }
  const series = await seriesFor(db, meetup);
  if (!series) {
    if (body.scope === 'future') throw new BadRequestException('This meetup is not in a series.');
    return null;
  }
  if (body.seriesRevision !== series.revision || body.proposalVersion !== meetup.proposal_version) {
    throw new ConflictException(`This ${series.frequency} series changed. Refresh and review the dates again.`);
  }
  return series;
}

function futureOccurrences(db: EntityManager, meetup: Meetup, now: number) {
  return db.query<Meetup[]>(meetupSelect + `
    WHERE m.series_id = ? AND m.series_ordinal >= ? AND COALESCE(m.confirmed_start, m.proposed_start) > ?
    ORDER BY m.series_ordinal
  `, [meetup.series_id, meetup.series_ordinal, now]);
}

function customizedOccurrence(meetup: Meetup, series: MeetupSeries) {
  const slot = seriesSlot({ ...series, end_date: null }, meetup.series_ordinal!);
  return currentTime(meetup) !== slot?.start || meetup.duration_minutes !== series.duration_minutes
    || meetup.title !== series.title || meetup.description !== series.description || meetup.meetup_type !== series.meetup_type
    || meetup.welcome_note !== series.welcome_note
    || (meetup.meetup_type === 'inPerson' && (meetup.meeting_spot !== series.meeting_spot
      || meetup.meeting_address !== series.meeting_address));
}

async function detailsTemplate(db: EntityManager, body: Record<string, unknown>, series: MeetupSeries) {
  if (body.photosOpen !== undefined) throw new BadRequestException('Change photo sharing on each meetup separately.');
  if (['meetupType', 'startDate', 'endDate', 'durationMinutes', 'planningTimeZone'].some(field => body[field] !== undefined)) {
    throw new BadRequestException('Use Reschedule for times. Meetup type can be changed for one date at a time.');
  }
  const template = {
    ...series,
    title: body.title === undefined ? series.title : trimmed(body.title, 'Title', 120),
    description: body.description === undefined ? series.description : optionalDescription(body.description),
    welcome_note: body.welcomeNote === undefined ? series.welcome_note : optionalWelcomeNote(body.welcomeNote),
    meeting_spot: body.meetingSpot === undefined || series.meetup_type === 'virtual' ? series.meeting_spot
      : optionalLocation(body.meetingSpot, 'Location name'),
    meeting_address: body.meetingAddress === undefined || series.meetup_type === 'virtual' ? series.meeting_address
      : optionalLocation(body.meetingAddress, 'Location address'),
    end_date: body.seriesEndDate === undefined ? series.end_date : recurrenceEnd(body.seriesEndDate, series.first_date),
  };
  if (series.end_date !== null && (template.end_date === null || template.end_date > series.end_date)) {
    const exceptions = await db.query<{ start: number }[]>(`
      SELECT COALESCE(confirmed_start, proposed_start) AS start FROM meetups
      WHERE series_id = ? AND COALESCE(confirmed_start, proposed_start) > ?
    `, [series.id, Date.now()]);
    const reserved = await reservedOrdinals(db, series);
    if (exceptions.some(row => isUngeneratedSlot(template, row.start, reserved) && !isUngeneratedSlot(series, row.start, reserved))) {
      throw new ConflictException(`An individually moved meetup uses a newly included ${series.frequency} time. Move it before extending the series.`);
    }
  }
  return template;
}

function shortenedOccurrence(meetup: Meetup, series: MeetupSeries, endDate: string | null) {
  return endDate !== null && (series.end_date === null || endDate < series.end_date)
    && seriesDate(zonedDate(currentTime(meetup)!, series.planning_time_zone)) > endDate;
}

async function futureProposal(db: EntityManager, selected: Meetup, series: MeetupSeries, rows: Meetup[],
  schedule: MeetupSchedule, window: Window, now: number) {
  const ordinal = selected.series_ordinal!;
  const effective = await seriesTemplateAt(db, series, ordinal);
  const rule = { ...effective, anchor_ordinal: ordinal, next_ordinal: Math.max(series.next_ordinal, ordinal),
    anchor_wall: seriesWallTime(window.start, series.planning_time_zone), duration_minutes: schedule.duration_minutes };
  const anchor = seriesSlot(rule, rule.anchor_ordinal);
  if (!anchor) throw new BadRequestException('Choose a time on or before the series end date.');
  if (anchor.start !== window.start) throw new BadRequestException('Choose the earlier occurrence of this repeated local time.');
  const slots = await Promise.all(rows.map(async meetup => ({ meetup,
    slot: seriesSlot({ ...rule, end_date: (await seriesTemplateAt(db, series, meetup.series_ordinal!)).end_date }, meetup.series_ordinal!),
  })));
  const starts = slots.flatMap(({ slot }) => slot ? [slot.start] : []);
  if (starts.some(start => start <= now)) throw new BadRequestException('Choose future times for all affected meetups.');
  const { anchor_ordinal, anchor_wall, duration_minutes } = rule;
  const projected = (await projectedSeriesDates(db, series, now, { anchor_ordinal, anchor_wall, duration_minutes }))
    .map(({ slot }) => slot.start);
  const affected = [...starts, ...projected];
  const proposed = new Set(affected);
  const other = await db.query<{ start: number; series_id: number | null }[]>(`
    SELECT COALESCE(confirmed_start, proposed_start) AS start, series_id FROM meetups
    WHERE organizer_id = ? AND COALESCE(confirmed_start, proposed_start) > ?
      AND id NOT IN (SELECT value FROM json_each(?))
  `, [series.organizer_id, now, JSON.stringify(rows.map(row => row.id))]);
  const reserved = await reservedOrdinals(db, series);
  if (proposed.size !== affected.length || other.some(row => proposed.has(row.start)
    || (row.series_id === series.id && isUngeneratedSlot(rule, row.start, reserved)))) {
    throw new ConflictException('One of these times already has a meetup. Choose a different time.');
  }
  const otherSeries = await db.query<MeetupSeries[]>('SELECT * FROM meetup_series WHERE organizer_id = ? AND id <> ?', [series.organizer_id, series.id]);
  for (const earlier of [series, ...otherSeries]) {
    if (await hasProjectedStart(db, earlier, affected, earlier.id === series.id ? { before: ordinal } : {})) {
      throw new ConflictException('One of these times already has a meetup. Choose a different time.');
    }
  }
  return { rule, slots };
}

async function editFutureDetails(db: EntityManager, selected: Meetup, series: MeetupSeries,
  body: Record<string, unknown>, member: Member) {
  const selectedRule = await seriesTemplateAt(db, series, selected.series_ordinal!);
  const template = await detailsTemplate(db, body, selectedRule);
  const rows = await futureOccurrences(db, selected, Date.now());
  const audiences: SeriesAudiences = new Map([['confirmed', new Set()], ['proposal', new Set()]]);
  const changed: number[] = [];
  const removed: Meetup[] = [];
  let detailsChangedInOccurrences = false;
  for (const meetup of rows) {
    if (body.seriesEndDate !== undefined && shortenedOccurrence(meetup, await seriesTemplateAt(db, series, meetup.series_ordinal!), template.end_date)) {
      await removeMeetup(db, meetup, member.id, audiences);
      removed.push(meetup);
      continue;
    }
    const title = body.title === undefined ? meetup.title : template.title;
    const description = body.description === undefined ? meetup.description : template.description;
    const spot = body.meetingSpot === undefined || meetup.meetup_type === 'virtual' ? meetup.meeting_spot
      : optionalLocation(body.meetingSpot, 'Location name');
    const address = body.meetingAddress === undefined || meetup.meetup_type === 'virtual' ? meetup.meeting_address
      : optionalLocation(body.meetingAddress, 'Location address');
    const welcomeNote = body.welcomeNote === undefined ? meetup.welcome_note : template.welcome_note;
    const locationChanged = spot !== meetup.meeting_spot || address !== meetup.meeting_address;
    const detailsChanged = title !== meetup.title || description !== meetup.description || locationChanged;
    const noteChanged = welcomeNote !== meetup.welcome_note;
    if (!detailsChanged && !noteChanged) continue;
    if (locationChanged) await recordHomeMeetupChange(db, meetup, 'Meetup location changed',
      compareMeetupPlans(meetup, { ...meetup, meeting_spot: spot, meeting_address: address }));
    await db.query('UPDATE meetups SET title = ?, description = ?, welcome_note = ?, meeting_spot = ?, meeting_address = ?, seed_edited = is_seeded WHERE id = ?',
      [title, description, welcomeNote, spot, address, meetup.id]);
    const confirmed = meetup.confirmed_start !== null;
    if (detailsChanged) {
      detailsChangedInOccurrences = true;
      await invalidateNotifications(db, meetupTag(meetup.id), [confirmed ? 'confirmed' : 'proposal']);
      await addSeriesAudience(db, audiences, 'proposal', meetup, 'affected', member.id);
      if (confirmed) await addSeriesAudience(db, audiences, 'confirmed', meetup, 'affected', member.id);
    }
    if (noteChanged || locationChanged) {
      for (const id of await welcomeDetailRecipients(db, meetup, member.id)) audiences.get('confirmed')!.add(id);
    }
    if (title !== meetup.title && confirmed && meetup.confirmed_start! - 60 * minute > Date.now()) {
      await notifyMeetup(db, { ...meetup, title }, {
        category: 'reminder', audience: 'attending', deliverAt: meetup.confirmed_start! - 60 * minute,
        title: 'Meetup reminder', body: `${title} starts at ${formatMeetupTime(meetup.confirmed_start!, meetup.planning_time_zone)}.`,
      });
    }
    changed.push(meetup.id);
  }
  const fields = {
    ...(body.title !== undefined && { title: template.title }),
    ...(body.description !== undefined && { description: template.description }),
    ...(body.welcomeNote !== undefined && { welcome_note: template.welcome_note }),
    ...(body.meetingSpot !== undefined && { meeting_spot: template.meeting_spot }),
    ...(body.meetingAddress !== undefined && { meeting_address: template.meeting_address }),
    ...(body.seriesEndDate !== undefined && { end_date: template.end_date }),
  };
  const templateChanged = await updateSeriesSuffix(db, series, selected.series_ordinal!, fields);
  if (templateChanged || changed.length || removed.length) {
    const refreshPending = (templateChanged && Object.keys(fields).some(field => field !== 'welcome_note'))
      || detailsChangedInOccurrences || removed.length > 0;
    await sendSeriesUpdate(db, series.id, audiences, false, refreshPending);
    return { ids: [...new Set([selected.id, ...changed, ...removed.map(row => row.id)])], rooms: removed, attendanceChanged: true };
  }
}

async function checkOneSeriesCollision(db: EntityManager, meetup: Meetup, series: MeetupSeries, start: number) {
  const [collision] = await db.query<{ present: number }[]>(`
    SELECT 1 AS present FROM meetups WHERE series_id = ? AND id <> ?
      AND COALESCE(confirmed_start, proposed_start) = ? LIMIT 1
  `, [meetup.series_id, meetup.id, start]);
  if (collision || await hasProjectedStart(db, series, [start])) {
    throw new ConflictException(`Another date in this ${series.frequency} series already uses this time.`);
  }
}

// The viewer's part of the `responded` count, for meetups that have no time yet. One schedule read covers them all.
async function viewerFreeTime(db: EntityManager, member: Member, meetups: Meetup[]) {
  if (!meetups.length) return new Set<number>();
  const ranges = meetups.map(({ id, start_date, end_date, planning_time_zone }) => (
    { id, bounds: dateBounds(start_date, end_date, planning_time_zone) }
  ));
  const schedules = await activeAvailability(db, [member], {
    start: Math.min(...ranges.map(range => range.bounds.start)), end: Math.max(...ranges.map(range => range.bounds.end)),
  });
  return new Set(ranges.filter(({ bounds }) => availableMembers(schedules, bounds).has(member.id)).map(range => range.id));
}

async function nearbySuggestions(db: EntityManager, organizer: number, schedule: MeetupSchedule, meetup?: Meetup) {
  const now = Date.now();
  const duration = schedule.duration_minutes * minute;
  const suggestions: Suggestion[] = [];
  const dates = nearbyDateBounds(schedule).flat();
  const { schedules, total, evaluate } = await scheduleCoverage(db, organizer,
    { start: dates[0].start, end: dates[dates.length - 1].end }, meetup);
  for (const bounds of dates) {
    if (bounds.end <= now) continue;
    const suggestion = bestDailySuggestion(schedules, bounds, organizer, duration, now);
    if (suggestion) suggestions.push(suggestion);
  }
  suggestions.sort((a, b) => b.count - a.count || a.start - b.start);
  return { total, suggestions: suggestions.slice(0, 3).map(suggestion => ({
    ...suggestionDetails(suggestion), ...(currentTime(meetup) !== null && { impact: evaluate(suggestion).preview.impact }),
  })) };
}

async function timeOptions(db: EntityManager, member: Member, schedule: MeetupSchedule, body: Record<string, unknown>, meetup?: Meetup) {
  const organizer = member.id;
  const nearby = requestsNearby(body);
  if (body.start !== undefined) {
    const window = proposalWindow(schedule, body.start, nearby);
    const { evaluate } = await scheduleCoverage(db, organizer, window, meetup);
    return evaluate(window).preview;
  }
  if (nearby) return nearbySuggestions(db, organizer, schedule, meetup);
  const bounds = dateBounds(schedule.start_date, schedule.end_date, schedule.planning_time_zone);
  const { schedules, total, evaluate } = await scheduleCoverage(db, organizer, bounds, meetup);
  const duration = schedule.duration_minutes * minute;
  const responded = availableMembers(schedules, bounds).size;
  const suggestions = await meetupSuggestions(schedules, bounds, organizer, duration, Date.now(), responded);
  return {
    total, responded, hasFreeTime: await hasFreeTime(db, member, Date.now()), suggestions: suggestions
      .filter(row => Date.parse(row.start) !== currentTime(meetup) || schedule.duration_minutes !== meetup?.duration_minutes)
      .map(row => ({ ...row, impact: evaluate({ start: Date.parse(row.start), end: Date.parse(row.end) }).preview.impact })),
  };
}

// The rows Meetups lists. Home builds its meetups from these too, so the two always agree.
export async function meetupRows(db: EntityManager, member: Member,
  { seriesId, include }: { seriesId?: string; include?: (meetup: Meetup) => boolean } = {}) {
  const saved = await db.query<(Meetup & { rsvp: Rsvp | null })[]>(`
    SELECT m.*, organizer.display_name AS organizer_name, s.frequency AS series_frequency,
      COALESCE(r.answer, CASE WHEN m.series_id IS NULL AND m.organizer_id = viewer.id THEN 'yes' END) AS rsvp
    FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
    LEFT JOIN meetup_series s ON s.id = m.series_id
    JOIN members viewer ON viewer.id = ?
    LEFT JOIN meetup_rsvps r ON r.meetup_id = m.id AND r.member_id = viewer.id
      AND r.proposal_version = m.proposal_version
      AND COALESCE(m.confirmed_start, m.proposed_start) IS NOT NULL
    ${seriesId === undefined ? '' : 'WHERE m.series_id = ?'}
    ORDER BY m.start_date, m.id
  `, [member.id, ...(seriesId === undefined ? [] : [id(seriesId)])]);
  const rows = include ? saved.filter(include) : saved;
  const now = Date.now();
  // A confirmed time can still await this member's reply, so the list compares it with their free time too.
  const fits = await proposalScheduleFits(db, member, rows.flatMap(row => inviteeProposal(row, member.id,
    row.confirmed_start !== null && row.confirmed_start > now ? row.confirmed_start : undefined)));
  const counted = await viewerFreeTime(db, member, rows.filter(row => currentTime(row) === null));
  const scheduled = rows.filter(row => {
    const start = row.confirmed_start ?? row.proposed_start;
    return start !== null && start + row.duration_minutes * minute > now;
  });
  const counts = await rsvpCounts(db, scheduled.map(row => row.id));
  return rows.map(row => {
    const tally = counts.get(row.id);
    return { ...meetupSummary(row), rsvp: row.rsvp, proposalFitsSchedule: fits.get(row.id) ?? null,
      ...(currentTime(row) === null && { freeTimeCounted: counted.has(row.id) }),
      ...(tally && { rsvpTally: tally }) };
  });
}

// A series' dates that have no meetup yet.
// Up to `count` dates of each series, with the member's free time looked up once for all of them.
export async function seriesDateRows(db: EntityManager, member: Member, series: (MeetupSeries & { organizer_name: string })[],
  now: number, count?: number) {
  const dates = [];
  for (const one of series) {
    dates.push(...(await projectedSeriesDates(db, one, now)).slice(0, count)
      .map(date => ({ ...date, organizerName: one.organizer_name })));
  }
  const fits = await proposalScheduleFits(db, member, dates.map(({ slot }, index) => ({ ...slot, id: index })));
  return dates.map(({ rule, slot, organizerName }, index) => ({
    id: null, title: rule.title, description: rule.description, startDate: slot.start_date, endDate: slot.end_date,
    planningTimeZone: rule.planning_time_zone, durationMinutes: rule.duration_minutes, organizerId: rule.organizer_id,
    organizerName, confirmedStart: null, meetingSpot: rule.meeting_spot, meetingAddress: rule.meeting_address,
    meetupType: rule.meetup_type, hasVideoCall: false, proposedStart: new Date(slot.start).toISOString(), proposalVersion: 1,
    seriesId: rule.id, seriesOrdinal: slot.ordinal, seriesFrequency: rule.frequency, seriesAdjusted: slot.adjusted,
    rsvp: null, proposalFitsSchedule: fits.get(index) ?? null,
  }));
}

@Injectable()
export class MeetupChanges extends EventEmitter<{ change: [number] }> {}

async function saveRsvp(db: EntityManager, member: Member, meetup: Meetup, body: Record<string, unknown>, now = Date.now()) {
  const version = proposalVersion(body.proposalVersion);
  const start = meetup.confirmed_start ?? meetup.proposed_start;
  if (start === null || meetup.proposal_version !== version) {
    throw new ConflictException('The proposed time changed. Refresh and try again.');
  }
  if (start <= now) {
    throw new ConflictException('This meetup time has already started.');
  }
  if (body.answer !== null && !['yes', 'maybe', 'no'].includes(body.answer as string)) {
    throw new BadRequestException('Answer must be yes, maybe, no, or null.');
  }
  const hadNotice = body.answer !== 'yes' && await hasAttendanceNotice(db, member.id, meetup.id);
  const [changed] = body.answer === null ? await db.query<{ member_id: number }[]>(`
    DELETE FROM meetup_rsvps WHERE meetup_id = ? AND member_id = ? AND proposal_version = ? RETURNING member_id
  `, [meetup.id, member.id, version]) : await db.query<{ member_id: number }[]>(`
    INSERT INTO meetup_rsvps(meetup_id, proposal_version, member_id, answer, chat_notice_due_at, accepted_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(meetup_id, member_id) DO UPDATE SET proposal_version = excluded.proposal_version, answer = excluded.answer,
      chat_notice_due_at = excluded.chat_notice_due_at, accepted_at = excluded.accepted_at
      WHERE meetup_rsvps.proposal_version IS NOT excluded.proposal_version OR meetup_rsvps.answer IS NOT excluded.answer
    RETURNING member_id
  `, [meetup.id, version, member.id, body.answer, body.answer === 'yes' ? now + 10_000 : null, body.answer === 'yes' ? now : null]);
  if (!changed) return;
  const answer = body.answer ?? (meetup.series_id === null && member.id === meetup.organizer_id ? 'yes' : null);
  if (answer !== 'yes') await invalidateWelcome(db, { memberId: member.id, meetupId: meetup.id }, { actorId: member.id });
  const tag = meetupTag(meetup.id);
  const url = `/meetups/${meetup.id}`;
  if (meetup.confirmed_start !== null) {
    const deliverAt = meetup.confirmed_start - 60 * minute;
    if (answer === 'no' || answer === null) {
      await db.query("DELETE FROM push_jobs WHERE category = 'reminder' AND tag = ? AND member_id = ?", [tag, member.id]);
    } else if (deliverAt > now) {
      const time = formatMeetupTime(meetup.confirmed_start, meetup.planning_time_zone);
      await queueNotification(db, member.id, 'reminder', {
        title: 'Meetup reminder', body: `${meetup.title} starts at ${time}.`, url, tag,
      }, deliverAt);
    }
  }
  if (member.id !== meetup.organizer_id) await queueNotification(db, meetup.organizer_id, 'rsvp', {
    title: 'Meetup RSVP activity', body: `There are new or updated replies for ${meetup.title}.`,
    url, tag,
  });
  return { id: meetup.id, hadNotice };
}

@Controller('meetups')
export class MeetupController implements OnApplicationBootstrap, OnModuleDestroy {
  // shortcut: notices reach this server process only, add shared delivery if the app runs multiple replicas.
  private readonly streams = new Map<Response, { request: Request; memberId: number }>();
  private readonly publishExternalChange = (meetupId: number) => this.publishChange(meetupId);
  private welcomeCleanup?: NodeJS.Timeout;
  private stopping = false;

  constructor(private readonly accounts: Accounts, private readonly chatNotices: ChatNotices,
    private readonly database: Database, private readonly changes: MeetupChanges) {
    database.onMeetupsGenerated = ids => ids.forEach(id => this.publishChange(id));
  }

  async onApplicationBootstrap() {
    this.changes.on('change', this.publishExternalChange);
    const prune = () => this.database.run(db => db.transaction(tx => pruneWelcome(tx)));
    await prune();
    this.welcomeCleanup = setInterval(() => {
      void prune().catch(() => console.error('Meetup welcome cleanup failed.'));
    }, minute);
    this.welcomeCleanup.unref();
  }

  @Get('events')
  async events(@Req() request: Request, @Res() response: Response) {
    const memberId = await this.accounts.asMember(request, async (_db, member) => member.id);
    if (this.stopping) throw new ServiceUnavailableException();
    if (response.destroyed) return;

    response.set('Content-Type', 'text/event-stream');
    this.streams.set(response, { request, memberId });
    const heartbeat = setInterval(() => void this.sendEvent(response, request, ': keepalive\n\n'), 25_000);
    response.once('close', () => {
      clearInterval(heartbeat);
      this.streams.delete(response);
    });
    response.flushHeaders();
  }

  onModuleDestroy() {
    this.stopping = true;
    this.database.onMeetupsGenerated = undefined;
    this.changes.off('change', this.publishExternalChange);
    clearInterval(this.welcomeCleanup);
    for (const response of this.streams.keys()) response.end();
  }

  private async sendEvent(response: Response, request: Request, frame: string) {
    if (response.destroyed || response.writableEnded) return;
    try {
      await this.accounts.asMember(request, async () => {
        if (!response.destroyed && !response.writableEnded && !response.write(frame)) response.destroy();
      });
    } catch {
      response.end();
    }
  }

  private publishChange(meetupId: number) {
    for (const [response, { request }] of this.streams) {
      void this.sendEvent(response, request, `data: ${meetupId}\n\n`);
    }
  }

  @Get()
  meetups(@Req() request: Request, @Query('series') seriesId?: string) {
    return this.accounts.asMember(request, (db, member) => meetupRows(db, member, { seriesId }));
  }

  @Get('series/:seriesId/dates')
  seriesDates(@Req() request: Request, @Param('seriesId') seriesId: string) {
    return this.accounts.asMember(request, async (db, member) =>
      seriesDateRows(db, member, [await activeSeries(db, seriesId)], Date.now()));
  }

  @Post('series/:seriesId/dates/:ordinal')
  @HttpCode(200)
  async useSeriesDate(@Req() request: Request, @Param('seriesId') seriesId: string, @Param('ordinal') ordinalText: string, @Body() raw: unknown) {
    const result = await this.accounts.asMember(request, async (db, member) => {
      const series = await activeSeries(db, seriesId);
      const ordinal = proposalVersion(/^\d+$/.test(ordinalText) ? Number(ordinalText) : null);
      const body = object(raw);
      const start = timestamp(body.start);
      const version = proposalVersion(body.proposalVersion);
      const duration = meetupDuration(body.durationMinutes);
      const now = Date.now();
      if (start <= now) throw new ConflictException('This meetup time has already started.');
      if (body.answer !== undefined && !['yes', 'maybe', 'no'].includes(body.answer as string)) {
        throw new BadRequestException('Answer must be yes, maybe, or no.');
      }
      let [meetup] = await db.query<Meetup[]>(meetupSelect + ' WHERE m.series_id = ? AND m.series_ordinal = ?', [series.id, ordinal]);
      const created = !meetup;
      if (!meetup) {
        const date = (await projectedSeriesDates(db, series, now)).find(({ slot }) => slot.ordinal === ordinal && slot.start === start);
        if (!date || version !== 1 || date.rule.duration_minutes !== duration) {
          throw new ConflictException('This series date changed. Refresh and try again.');
        }
        meetup = await findMeetup(db, String(await insertSeriesSlot(db, date.rule, date.slot)));
      }
      if (currentTime(meetup) !== start || meetup.proposal_version !== version || meetup.duration_minutes !== duration) {
        throw new ConflictException('This series date changed. Refresh and try again.');
      }
      const updated = body.answer === undefined ? undefined : await saveRsvp(db, member, meetup, body, now);
      return { id: meetup.id, created, updated };
    }, { transaction: true });
    if (result.created || result.updated) this.publishChange(result.id);
    if (result.updated?.hadNotice) await this.chatNotices.publishAttendanceChange();
    return { id: result.id };
  }

  @Post()
  async createMeetup(@Req() request: Request, @Body() raw: unknown) {
    let replayed = false;
    let convertedIdea = false;
    const meetup = await this.accounts.asMember(request, async (db, organizer) => {
      const body = object(raw);
      const recurrence = body.recurrence === undefined ? null : object(body.recurrence);
      if (recurrence && body.sourceIdeaId !== undefined) {
        throw new BadRequestException('Create a single meetup from an activity idea.');
      }
      const key = recurrence && trimmed(recurrence.key, 'Creation key', 120);
      const [existing] = key ? await db.query<MeetupSeries[]>(
        'SELECT * FROM meetup_series WHERE organizer_id = ? AND creation_key = ?', [organizer.id, key],
      ) : [];
      const idea = body.sourceIdeaId === undefined ? null : await ideaForConversion(db, organizer, body.sourceIdeaId);
      if (idea?.meetup_id != null) {
        replayed = true;
        return { id: idea.meetup_id };
      }
      const title = trimmed(body.title, 'Title', 120);
      const description = optionalDescription(body.description);
      const welcomeNote = optionalWelcomeNote(body.welcomeNote);
      const homeZone = parseTimeZone(existing?.planning_time_zone ?? organizer.home_time_zone ?? legacyTimeZone);
      const schedule = meetupSchedule(body, recurrence ? { ...organizer, home_time_zone: homeZone } : organizer);
      const acknowledged = availabilityAcknowledged(body);
      const nearby = requestsNearby(body);
      const type = body.meetupType === undefined ? 'inPerson' : meetupType(body.meetupType);
      const meetingSpot = type === 'virtual' ? null : optionalLocation(body.meetingSpot, 'Location name');
      const meetingAddress = type === 'virtual' ? null : optionalLocation(body.meetingAddress, 'Location address');
      const duplicateAcknowledged = body.acknowledgeDuplicate === undefined ? false : flag(body.acknowledgeDuplicate, 'Duplicate acknowledgment');
      const now = Date.now();
      if (recurrence) {
        const frequency = recurrenceFrequency(recurrence.frequency);
        const start = timestamp(body.start);
        const hash = createHash('sha256').update(JSON.stringify([
          title, description, type, meetingSpot, schedule, start, nearby, acknowledged, duplicateAcknowledged,
          recurrence.endDate ?? null, recurrence.acknowledgeDst === true,
          ...(welcomeNote === null ? [] : [welcomeNote]), // Keep hashes for existing no-note requests.
          ...(meetingAddress === null ? [] : [{ meetingAddress }]), // Keep hashes for existing requests without an address.
          ...(frequency === 'daily' ? [{ frequency }] : []), // Existing weekly requests predate the frequency field.
        ])).digest('hex');
        if (existing) {
          if (hash !== existing.creation_hash) throw new ConflictException('This creation request was already used with different details.');
          replayed = true;
          return JSON.parse(existing.creation_result!) as { id: number; seriesId: number; occurrenceIds: number[] };
        }
        if (schedule.planning_time_zone !== homeZone) throw new BadRequestException(`${frequencyLabel(frequency)} meetups use your home time zone.`);
        requireDstAcknowledgment(recurrence.acknowledgeDst, frequency);
        const window = proposalWindow(schedule, body.start, nearby, now);
        const rule = seriesCreationRule(schedule, window, recurrence, frequency);
        const { slots } = upcomingSlots(rule, now);
        if (!duplicateAcknowledged && await duplicateStart(db, organizer.id, title, slots.map(slot => slot.start))) {
          throw duplicateMeetup('A meetup with this title already starts at one of these times. Review and acknowledge the duplicate.');
        }
        const [series] = await db.query<MeetupSeries[]>(`
          INSERT INTO meetup_series(organizer_id, creation_key, creation_hash, title, description, welcome_note, meetup_type,
            meeting_spot, meeting_address, planning_time_zone, duration_minutes, first_date, anchor_wall, end_date, frequency)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
        `, [organizer.id, key, hash, title, description, welcomeNote, type, meetingSpot, meetingAddress, homeZone, schedule.duration_minutes,
          rule.first_date, rule.anchor_wall, rule.end_date, frequency]);
        const occurrenceIds = await materializeSeries(db, series, now);
        if (!occurrenceIds.length) throw new BadRequestException('Choose a future first meetup.');
        const result = { id: occurrenceIds[0], seriesId: series.id, occurrenceIds };
        await db.query('UPDATE meetups SET created_at = ? WHERE id = ?', [now, result.id]);
        await db.query('UPDATE meetup_series SET creation_result = ? WHERE id = ?', [JSON.stringify(result), series.id]);
        const invited = await meetupAudience(db, { id: result.id, organizer_id: organizer.id, title, proposal_version: 1, series_id: series.id },
          { audience: 'invited' });
        const ids = new Set(invited.map(member => member.id));
        await queueMeetupSeriesSummary(db, {
          title: `${frequencyLabel(frequency)} meetup invitation`,
          body: `You’re invited to ${title}. Open Virtue Crew to see the dates and reply separately.`,
          tag: seriesTag(series.id), url: '/meetups',
        }, new Map([['proposal', ids], ['invitation', ids]]));
        return result;
      }
      const window = body.start === undefined ? null : proposalWindow(schedule, body.start, nearby);
      if (nearby && !window) throw new BadRequestException('Choose a time that fits on a nearby date.');
      if (acknowledged && (!window || nearby)) {
        throw new BadRequestException('Choose an exact time to acknowledge your availability.');
      }
      if (window) {
        const { evaluate } = await scheduleCoverage(db, organizer.id, window);
        requireOrganizerAvailability(evaluate(window).preview.organizerFits, acknowledged);
        if (!duplicateAcknowledged && await duplicateStart(db, organizer.id, title, [window.start])) {
          throw duplicateMeetup('A meetup with this title already starts at this time. Review and acknowledge the duplicate.');
        }
      }
      const [meetup] = await db.query<MeetupNotificationContext[]>(`
        INSERT INTO meetups(title, description, welcome_note, start_date, end_date, duration_minutes, organizer_id, meeting_spot, meeting_address,
          meetup_type, planning_time_zone, proposed_start, proposal_version, daily_room_name, created_at, photos_open)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) RETURNING id, title, organizer_id, proposal_version, series_id
      `, [title, description, welcomeNote, schedule.start_date, schedule.end_date, schedule.duration_minutes, organizer.id, meetingSpot,
        meetingAddress, type, schedule.planning_time_zone, window?.start ?? null, window ? 1 : 0,
        window && type === 'virtual' ? randomUUID() : null, now]);
      if (idea) {
        await linkIdeaMeetup(db, idea, meetup.id);
        convertedIdea = true;
      }
      const time = window ? formatMeetupTime(window.start, schedule.planning_time_zone) : null;
      if (time) await notifyMeetup(db, meetup, {
        category: 'proposal', audience: 'invited', title: 'Meetup time proposed',
        body: `${title} is proposed for ${time}. Open Virtue Crew to vote.`,
      });
      await notifyMeetup(db, meetup, {
        category: 'invitation', audience: 'invited', ...(time && { excludedCategory: 'proposal' }),
        title: 'New meetup invitation', body: `You’re invited to ${title}${time ? ` at ${time}` : ''}.`,
      });
      return { id: meetup.id };
    }, { transaction: true });
    if (!replayed) {
      for (const id of 'occurrenceIds' in meetup ? meetup.occurrenceIds : [meetup.id]) this.publishChange(id);
    }
    if (convertedIdea) await this.chatNotices.publishActivityIdeasChange();
    return meetup;
  }

  @Post('series-preview')
  @HttpCode(200)
  creationPreview(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      const recurrence = object(body.recurrence);
      const frequency = recurrenceFrequency(recurrence.frequency);
      const schedule = meetupSchedule(body, member);
      if (schedule.planning_time_zone !== parseTimeZone(member.home_time_zone ?? legacyTimeZone)) {
        throw new BadRequestException(`${frequencyLabel(frequency)} meetups use your home time zone.`);
      }
      const window = proposalWindow(schedule, body.start, requestsNearby(body));
      const rule = seriesCreationRule(schedule, window, recurrence, frequency);
      const { slots } = upcomingSlots(rule, Date.now());
      return {
        duplicate: await duplicateStart(db, member.id, trimmed(body.title, 'Title', 120), slots.map(slot => slot.start)),
        dates: await Promise.all(slots.map(async slot => {
          const { evaluate } = await scheduleCoverage(db, member.id, slot);
          return { start: new Date(slot.start).toISOString(), adjusted: slot.adjusted, organizerFits: evaluate(slot).preview.organizerFits };
        })),
      };
    });
  }

  @Post('time-options')
  @HttpCode(200)
  availableTimes(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      return timeOptions(db, member, meetupSchedule(body, member), body);
    });
  }

  @Post(':id/time-options')
  @HttpCode(200)
  replacementTimes(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const body = object(raw);
      requireOrganizerVersion(meetup, member, body.proposalVersion);
      return timeOptions(db, member, meetupSchedule(body, member, meetup), body, meetup);
    });
  }

  @Post(':id/series-preview')
  @HttpCode(200)
  seriesPreview(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const body = object(raw);
      const operation = body.operation;
      if (!['details', 'cancel', 'reschedule'].includes(operation as string)) {
        throw new BadRequestException('Choose a meetup series action.');
      }
      if (operation === 'reschedule') requireOrganizerVersion(meetup, member, body.proposalVersion);
      else requireMeetupManager(meetup, member);
      const series = await scopedSeries(db, meetup, body);
      if (!series) throw new BadRequestException('This meetup is not in a series.');
      const now = Date.now();
      const future = body.scope === 'future';
      if (operation === 'reschedule' && currentTime(meetup)! <= now) {
        throw new ConflictException('This meetup has already started. Choose an upcoming date to reschedule.');
      }
      const rows = future ? await futureOccurrences(db, meetup, now) : [meetup];
      const templates = future ? await Promise.all(rows.map(row => seriesTemplateAt(db, series, row.series_ordinal!))) : [];
      const customized = future && rows.some((row, index) => customizedOccurrence(row, templates[index]));
      const previewRows = rows.map(row => ({ id: row.id, start: new Date(currentTime(row)!).toISOString() }));
      if (operation === 'reschedule' && body.start !== undefined) {
        const schedule = meetupSchedule(body, member, meetup);
        const window = proposalWindow(schedule, body.start, requestsNearby(body));
        const slots = future ? (await futureProposal(db, meetup, series, rows, schedule, window, now)).slots
          : [{ meetup, slot: { ...window, adjusted: false } }];
        if (!future) await checkOneSeriesCollision(db, meetup, series, window.start);
        const dates = await Promise.all(slots.map(async ({ meetup: row, slot }, index) => {
          const date = previewRows[index];
          if (!slot) return { ...date, canceled: true };
          if (currentTime(row) === slot.start && row.duration_minutes === schedule.duration_minutes) return date;
          const { evaluate } = await scheduleCoverage(db, series.organizer_id, slot, row);
          const { organizerFits, impact } = evaluate(slot).preview;
          return { ...date, nextStart: new Date(slot.start).toISOString(), adjusted: slot.adjusted, organizerFits, impact };
        }));
        return { dates, customized };
      }
      const endDate = operation === 'details' && future && body.seriesEndDate !== undefined
        ? (await detailsTemplate(db, body, await seriesTemplateAt(db, series, meetup.series_ordinal!))).end_date : null;
      return {
        dates: previewRows.map((row, index) => ({ ...row,
          canceled: operation === 'cancel' || (endDate !== null && shortenedOccurrence(rows[index], templates[index], endDate)),
        })), customized,
      };
    });
  }

  @Patch(':id')
  @HttpCode(204)
  async editMeetup(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    let provisionedRoom: string | null = null;
    const updated = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      requireMeetupManager(meetup, member);
      const body = object(raw);
      // The photo setting is per occurrence and can be changed independently of the series editor.
      const photoSettingOnly = body.photosOpen !== undefined && Object.keys(body).length === 1;
      const series = photoSettingOnly ? null : await scopedSeries(db, meetup, body);
      if (series && body.scope === 'future') return editFutureDetails(db, meetup, series, body, member);
      if (body.seriesEndDate !== undefined) throw new BadRequestException('Use the future scope to change the series end date.');
      const photosOpen = body.photosOpen === undefined ? meetup.photos_open : Number(flag(body.photosOpen, 'Photo sharing'));
      const photosChanged = photosOpen !== meetup.photos_open;
      if ((body.startDate !== undefined) !== (body.endDate !== undefined)) {
        throw new BadRequestException('Enter both meetup dates.');
      }
      const schedule = meetupSchedule(body, member, meetup);
      const { start_date: startDate, end_date: endDate, duration_minutes: duration } = schedule;
      const title = body.title === undefined ? meetup.title : trimmed(body.title, 'Title', 120);
      const description = body.description === undefined ? meetup.description : optionalDescription(body.description);
      const welcomeNote = body.welcomeNote === undefined ? meetup.welcome_note : optionalWelcomeNote(body.welcomeNote);
      const type = body.meetupType === undefined ? meetup.meetup_type : meetupType(body.meetupType);
      const meetingSpot = type === 'virtual' ? null
        : body.meetingSpot === undefined ? meetup.meeting_spot : optionalLocation(body.meetingSpot, 'Location name');
      const meetingAddress = type === 'virtual' ? null
        : body.meetingAddress === undefined ? meetup.meeting_address : optionalLocation(body.meetingAddress, 'Location address');
      const datesChanged = startDate !== meetup.start_date || endDate !== meetup.end_date;
      const durationChanged = duration !== meetup.duration_minutes;
      const typeChanged = type !== meetup.meetup_type;
      const locationChanged = meetingSpot !== meetup.meeting_spot || meetingAddress !== meetup.meeting_address;
      const titleChanged = title !== meetup.title;
      const noteChanged = welcomeNote !== meetup.welcome_note;
      const detailsChanged = typeChanged || locationChanged || titleChanged || description !== meetup.description;
      if (body.photosOpen === true) requireMeetupPhotosStarted(meetup.confirmed_start);
      if (!datesChanged && !durationChanged && !detailsChanged && !noteChanged) {
        if (!photosChanged) return;
        await db.query('UPDATE meetups SET photos_open = ? WHERE id = ?', [photosOpen, meetup.id]);
        return { ids: [meetup.id], rooms: [], attendanceChanged: false };
      }

      const start = currentTime(meetup);
      const window = start === null ? null : { start, end: start + duration * minute };
      const scheduleChanged = datesChanged || durationChanged;
      if (window && scheduleChanged) {
        requireOrganizerVersion(meetup, member, body.proposalVersion);
        await requireReschedulable(db, meetup.id);
        const fitsDates = within(window, dateBounds(startDate, endDate, meetup.planning_time_zone))
          || (!datesChanged && nearbyDateBounds(schedule).flat().some(bounds => within(window, bounds)));
        if (!fitsDates) throw new BadRequestException('Propose a new time inside these dates.');
        if (durationChanged && window.start <= Date.now()) throw new BadRequestException('Choose a future start time.');
      } else if (body.proposalVersion !== undefined && proposalVersion(body.proposalVersion) !== meetup.proposal_version) {
        throw new ConflictException('The proposed time changed. Refresh and try again.');
      }
      const rePropose = window && durationChanged;
      const planDetails = { meetup_type: type, meeting_spot: meetingSpot, meeting_address: meetingAddress };
      if (!rePropose && (scheduleChanged || locationChanged || typeChanged)) {
        const detail = scheduleChanged ? 'Meetup schedule changed' : typeChanged ? 'Meetup format changed' : 'Meetup location changed';
        await recordHomeMeetupChange(db, meetup, detail, compareMeetupPlans(meetup, { ...meetup, ...schedule, ...planDetails }));
      }
      let roomName = meetup.daily_room_name;
      let roomUrl = meetup.daily_room_url;
      if (rePropose) {
        await saveProposal(db, { ...meetup, title }, schedule, window, false, undefined, Boolean(meetup.series_adjusted), planDetails);
      } else if (typeChanged) {
        roomName = type === 'virtual' && window ? randomUUID() : null;
        roomUrl = null;
        if (roomName && meetup.confirmed_start !== null) {
          const { opensAt, closesAt } = virtualMeetupWindow(meetup.confirmed_start, duration);
          // shortcut: holds the SQLite queue for one bounded Daily request, split if it causes contention.
          provisionedRoom = roomName;
          roomUrl = await createDailyRoom(roomName, opensAt, closesAt);
        }
      }
      await db.query(`
        UPDATE meetups SET title = ?, description = ?, welcome_note = ?, meeting_spot = ?, meeting_address = ?, start_date = ?, end_date = ?, duration_minutes = ?,
          meetup_type = ?, photos_open = ?, seed_edited = is_seeded
          ${rePropose ? '' : ', daily_room_name = ?, daily_room_url = ?'}
          ${!rePropose && scheduleChanged ? ', proposal_version = proposal_version + 1' : ''}
        WHERE id = ?
      `, [title, description, welcomeNote, meetingSpot, meetingAddress, startDate, endDate, duration, type, photosOpen,
        ...(rePropose ? [] : [roomName, roomUrl]), meetup.id]);
      const current = { ...meetup, title, proposal_version: meetup.proposal_version + Number(scheduleChanged) };
      if (!rePropose && scheduleChanged) {
        await db.query('UPDATE meetup_rsvps SET proposal_version = ? WHERE meetup_id = ? AND proposal_version = ?',
          [current.proposal_version, meetup.id, meetup.proposal_version]);
      }
      if (!rePropose && (scheduleChanged || typeChanged)) {
        await invalidateWelcome(db, { meetupId: meetup.id }, { actorId: member.id, notify: !typeChanged });
      } else if (!rePropose && (noteChanged || locationChanged)) {
        await pruneWelcome(db, Date.now(), meetup.id);
        await notifyWelcomeDetails(db, meetup, member.id);
      }
      if (!rePropose && start !== null && detailsChanged) {
        const confirmed = meetup.confirmed_start !== null;
        if (confirmed) await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed']);
        const changes = [];
        if (typeChanged) changes.push(`${title} is now ${type === 'virtual' ? 'virtual' : 'in person'}.`);
        if (locationChanged) {
          const location = [meetingSpot, meetingAddress].filter(Boolean).join(', ');
          changes.push(location ? `The location for ${title} is now ${location}.` : `The location for ${title} was removed.`);
        }
        if (!changes.length) changes.push(`The details for ${title} changed.`);
        changes.push('Your reply is unchanged.');
        await notifyMeetup(db, current, {
          category: confirmed ? 'confirmed' : 'proposal', audience: 'affected', actorId: member.id,
          title: typeChanged ? 'Meetup type changed' : locationChanged ? 'Meetup location changed' : 'Meetup details changed',
          body: changes.join(' '),
        });
      }
      if (!rePropose && titleChanged && meetup.confirmed_start !== null && meetup.confirmed_start - 60 * minute > Date.now()) {
        await notifyMeetup(db, current, {
          category: 'reminder', audience: 'attending', deliverAt: meetup.confirmed_start - 60 * minute,
          title: 'Meetup reminder', body: `${title} starts at ${formatMeetupTime(meetup.confirmed_start, meetup.planning_time_zone)}.`,
        });
      }
      if (detailsChanged || scheduleChanged) await refreshSeriesSummary(db, meetup.series_id);
      return { ids: [meetup.id], rooms: rePropose || typeChanged ? [meetup] : [],
        attendanceChanged: rePropose || titleChanged };
    }, { transaction: true }).catch(async error => {
      if (provisionedRoom && process.env.DAILY_API_KEY?.trim()) {
        await deleteDailyRooms([{ daily_room_name: provisionedRoom }]);
      }
      throw error;
    });
    if (updated) {
      for (const id of updated.ids) this.publishChange(id);
      await Promise.all([updated.attendanceChanged && this.chatNotices.publishAttendanceChange(), deleteDailyRooms(updated.rooms)]);
    }
  }

  @Delete(':id')
  @HttpCode(204)
  async deleteMeetup(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const deleted = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      requireMeetupManager(meetup, member);
      const body = raw === undefined ? {} : object(raw);
      const series = await scopedSeries(db, meetup, body);
      if (series && Object.keys(body).some(field => !['reason', 'scope', 'seriesRevision', 'proposalVersion'].includes(field))) {
        throw new BadRequestException('Unknown removal field.');
      }
      const reason = meetup.organizer_id === member.id ? undefined : removalReason(series ? { reason: body.reason } : raw);
      let removed = [meetup];
      let generated: number[] = [];
      if (series && body.scope === 'future') {
        const ordinal = meetup.series_ordinal!;
        removed = await futureOccurrences(db, meetup, Date.now());
        const stop = Math.min(series.stop_before_ordinal ?? ordinal, ordinal);
        const audiences: SeriesAudiences = new Map([['confirmed', new Set()]]);
        for (const row of removed) await removeMeetup(db, row, member.id, audiences);
        if (stop !== series.stop_before_ordinal) {
          await db.query('UPDATE meetup_series SET stop_before_ordinal = ?, revision = revision + 1 WHERE id = ?', [stop, series.id]);
        }
        if (removed.length || stop !== series.stop_before_ordinal) await sendSeriesUpdate(db, series.id, audiences, true);
      } else {
        await removeMeetup(db, meetup, member.id);
        if (series) {
          const [active] = await db.query('SELECT 1 FROM members WHERE id = ? AND active = 1', [series.organizer_id]);
          if (active) generated = await materializeSeries(db, series, Date.now());
          await refreshSeriesSummary(db, series.id);
        }
      }
      if (reason) {
        await recordActivity(db, { type: 'meetup_removed', accountId: meetup.organizer_id, actorId: member.id, reason });
      }
      return { removed, generated, id: meetup.id };
    }, { transaction: true });
    for (const id of new Set([deleted.id, ...deleted.removed.map(row => row.id), ...deleted.generated])) this.publishChange(id);
    await Promise.all([this.chatNotices.publishAttendanceChange(), deleteDailyRooms(deleted.removed)]);
  }

  @Get(':id')
  async meetup(@Req() request: Request, @Param('id') meetupId: string) {
    const { meetup, bounds, schedules, memberId, canManage, total, rsvp, tally, attendees, proposalFitsSchedule, series } = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const members = await activeMembers(db);
      const bounds = dateBounds(meetup.start_date, meetup.end_date, meetup.planning_time_zone);
      const schedules = await activeAvailability(db, members, bounds);
      const [saved] = await db.query<{ answer: string }[]>(
        'SELECT answer FROM meetup_rsvps WHERE meetup_id = ? AND member_id = ? AND proposal_version = ?',
        [meetup.id, member.id, meetup.proposal_version],
      );
      const implicitOrganizer = meetup.series_id === null ? meetup.organizer_id : null;
      const responses = await db.query<{ id: number | null; displayName: string; answer: 'yes' | 'maybe' | 'no' }[]>(`
        SELECT CASE WHEN m.show_meetup_attendance = 1 THEN m.id END AS id,
          CASE WHEN m.show_meetup_attendance = 1 THEN m.display_name ELSE 'Crew member' END AS displayName,
          COALESCE(r.answer, CASE WHEN m.id = ? THEN 'yes' END) AS answer
        FROM members m LEFT JOIN meetup_rsvps r ON r.member_id = m.id
          AND r.meetup_id = ? AND r.proposal_version = ?
        WHERE m.active = 1 AND (m.id = ? OR r.answer IS NOT NULL)
      `, [implicitOrganizer, meetup.id, meetup.proposal_version, implicitOrganizer]);
      const attendees: Record<'yes' | 'maybe' | 'no', { id?: number; displayName: string }[]> = { yes: [], maybe: [], no: [] };
      for (const { id, displayName, answer } of responses) {
        attendees[answer].push(id === null ? { displayName } : { id, displayName });
      }
      for (const names of Object.values(attendees)) names.sort((a, b) => a.displayName.localeCompare(b.displayName));
      let tally;
      if (member.id === meetup.organizer_id && currentTime(meetup) !== null) {
        const counts = (await rsvpCounts(db, [meetup.id])).get(meetup.id);
        tally = counts && {
          ...counts, awaitingReply: members.length - counts.canMakeIt - counts.maybe - counts.cantMakeIt,
        };
      }
      const fits = await proposalScheduleFits(db, member, inviteeProposal(meetup, member.id));
      const template = canManageMeetup(meetup, member) ? await seriesFor(db, meetup) : null;
      const series = template ? await seriesTemplateAt(db, template, meetup.series_ordinal!) : null;
      return {
        meetup, bounds, schedules, memberId: member.id, canManage: canManageMeetup(meetup, member), total: members.length,
        rsvp: saved?.answer ?? (implicitOrganizer === member.id ? 'yes' : null), tally, attendees, proposalFitsSchedule: fits.get(meetup.id) ?? null, series,
      };
    });
    const organizer = memberId === meetup.organizer_id;
    const available = availableMembers(schedules, bounds);
    return {
      ...meetupSummary(meetup),
      canManage,
      photosOpen: Boolean(meetup.photos_open),
      description: meetup.description,
      welcomeNote: meetup.welcome_note,
      ...(series && { series: { revision: series.revision, endDate: series.end_date, stopped: series.stop_before_ordinal !== null } }),
      suggestions: organizer && meetup.confirmed_start === null && available.has(memberId)
        ? await meetupSuggestions(schedules, bounds, memberId, meetup.duration_minutes * minute, Date.now(), available.size)
        : [],
      responded: available.size,
      ...(currentTime(meetup) === null && { freeTimeCounted: available.has(memberId) }),
      total,
      rsvp,
      proposalFitsSchedule,
      attendees,
      ...(organizer && { rsvpTally: tally }),
    };
  }

  @Get(':id/photos')
  photos(@Req() request: Request, @Param('id') meetupId: string) {
    return this.accounts.asMember(request, async (db, member) => listMeetupPhotos(db, await findMeetup(db, meetupId), member));
  }

  @Post(':id/photos')
  async uploadPhoto(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const { photo, inserted } = await this.accounts.asMember(request, async (db, member) =>
      saveMeetupPhoto(db, await findMeetup(db, meetupId), member, raw), { transaction: true });
    if (inserted) this.publishChange(id(meetupId));
    return photo;
  }

  @Get(':id/photos/:photoId/image')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  photoImage(@Req() request: Request, @Param('id') meetupId: string, @Param('photoId') photoId: string) {
    return this.accounts.asMember(request, db => meetupPhotoImage(db, id(meetupId), id(photoId)));
  }

  @Delete(':id/photos/:photoId')
  @HttpCode(204)
  async deletePhoto(@Req() request: Request, @Param('id') meetupId: string, @Param('photoId') photoId: string, @Body() raw: unknown) {
    const removed = await this.accounts.asMember(request, (db, member) => removeMeetupPhoto(db, id(meetupId), id(photoId), member, raw),
      { transaction: true });
    if (removed) this.publishChange(id(meetupId));
  }

  @Post(':id/photos/:photoId/report')
  reportPhoto(@Req() request: Request, @Param('id') meetupId: string, @Param('photoId') photoId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, (db, member) => submitMeetupPhotoReport(db, member, id(meetupId), id(photoId), raw ?? {}),
      { transaction: true });
  }

  @Get(':id/welcome')
  welcome(@Req() request: Request, @Param('id') meetupId: string) {
    return this.accounts.asMember(request, async (db, member) =>
      readWelcome(db, await findMeetup(db, meetupId), member.id), { transaction: true });
  }

  @Post(':id/welcome/volunteer')
  @HttpCode(204)
  volunteerWelcome(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.updateWelcome(request, meetupId, raw, 'volunteer');
  }

  @Post(':id/welcome/requests')
  @HttpCode(204)
  requestWelcome(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.updateWelcome(request, meetupId, raw, 'request');
  }

  @Post(':id/welcome/requests/:requestId')
  @HttpCode(204)
  respondToWelcome(@Req() request: Request, @Param('id') meetupId: string, @Param('requestId') requestId: string, @Body() raw: unknown) {
    return this.updateWelcome(request, meetupId, raw, 'respond', requestId);
  }

  private async updateWelcome(request: Request, meetupId: string, raw: unknown,
    kind: 'volunteer' | 'request' | 'respond', requestId?: string) {
    const changed = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const body = object(raw);
      if (proposalVersion(body.proposalVersion) !== meetup.proposal_version) {
        throw new ConflictException('The meetup time changed. Refresh and try again.');
      }
      return await changeWelcome(db, meetup, member.id, body, kind, requestId === undefined ? undefined : id(requestId))
        ? meetup.id : null;
    }, { transaction: true });
    if (changed !== null) this.publishChange(changed);
  }

  @Get(':id/feedback')
  feedback(@Req() request: Request, @Param('id') meetupId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      const expected = request.get('x-meetup-feedback-member-id');
      if (expected !== undefined && expected !== String(member.id)) {
        throw new ConflictException('Your signed-in account changed. Reload to continue.');
      }
      const meetup = await findMeetup(db, meetupId);
      if (!feedbackAvailable(meetup)) {
        if (meetup.confirmed_start === null || (meetup.organizer_id !== member.id && !await hasFeedbackRsvp(db, meetup, member.id))) {
          throw new NotFoundException(feedbackNotFound);
        }
        return { role: 'pending' as const, retryAfterMs: Math.max(0, meetup.confirmed_start + meetup.duration_minutes * minute - Date.now()) };
      }
      if (meetup.organizer_id === member.id) {
        return { role: 'organizer' as const, entries: await feedbackEntries(db, meetup.id) };
      }
      const [entry] = await feedbackEntries(db, meetup.id, member.id);
      const eligible = await hasFeedbackRsvp(db, meetup, member.id);
      if (!entry && !eligible) throw new NotFoundException(feedbackNotFound);
      const blocked = eligible && await isBlocked(db, member.id, meetup.organizer_id);
      return { role: 'attendee' as const, entry: entry ?? null, canWrite: eligible && !blocked, blocked };
    });
  }

  @Post(':id/feedback')
  createFeedback(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.saveFeedback(request, meetupId, raw, true);
  }

  @Patch(':id/feedback')
  editFeedback(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.saveFeedback(request, meetupId, raw, false);
  }

  private saveFeedback(request: Request, meetupId: string, raw: unknown, creating: boolean) {
    return this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      requireBoundaryOwner(body, member.id, creating ? ['workedWell', 'couldImprove', 'attended', 'proposalVersion'] : ['workedWell', 'couldImprove', 'proposalVersion']);
      const meetup = await findMeetup(db, meetupId);
      if (proposalVersion(body.proposalVersion) !== meetup.proposal_version) {
        throw new ConflictException('The meetup time changed. Reload before giving feedback.');
      }
      if (!feedbackAvailable(meetup)) throw new ConflictException('Private feedback opens after the confirmed meetup ends.');
      if (member.id === meetup.organizer_id || !await hasFeedbackRsvp(db, meetup, member.id)) {
        throw new ForbiddenException('Only attendees with a current Yes or Maybe reply can give private feedback.');
      }
      await requireOpenPair(db, member.id, meetup.organizer_id, feedbackBlocked);
      if (creating && body.attended !== true) throw new BadRequestException('Confirm that you attended this meetup.');
      const workedWell = trimmed(body.workedWell === undefined ? '' : body.workedWell, 'What worked well?', meetupFeedbackMaxLength, 0);
      const couldImprove = trimmed(body.couldImprove === undefined ? '' : body.couldImprove, 'What could improve?', meetupFeedbackMaxLength, 0);
      if (!workedWell && !couldImprove) throw new BadRequestException('Answer at least one feedback question.');
      const now = Date.now();
      if (creating) {
        await db.query(`INSERT INTO meetup_feedback(meetup_id, author_id, worked_well, could_improve, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(meetup_id, author_id) DO NOTHING`,
        [meetup.id, member.id, workedWell, couldImprove, now, now]);
      } else {
        await db.query(`UPDATE meetup_feedback SET worked_well = ?, could_improve = ?, updated_at = ?
          WHERE meetup_id = ? AND author_id = ?`, [workedWell, couldImprove, now, meetup.id, member.id]);
      }
      const [entry] = await feedbackEntries(db, meetup.id, member.id);
      if (!entry) throw new NotFoundException(feedbackNotFound);
      if (creating && (entry.workedWell !== workedWell || entry.couldImprove !== couldImprove)) {
        throw new ConflictException('You already sent private feedback. Reload to edit it.');
      }
      return entry;
    }, { transaction: true });
  }

  @Delete(':id/feedback')
  @HttpCode(204)
  deleteFeedback(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      requireBoundaryOwner(object(raw), member.id, []);
      const [deleted] = await db.query(`DELETE FROM meetup_feedback WHERE meetup_id = ? AND author_id = ? RETURNING author_id`,
        [id(meetupId), member.id]);
      if (!deleted) throw new NotFoundException(feedbackNotFound);
    }, { transaction: true });
  }

  @Get(':id/nearby')
  nearby(@Req() request: Request, @Param('id') meetupId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      if (meetup.organizer_id !== member.id) throw new ForbiddenException('Only the organizer can look for nearby dates.');
      return nearbySuggestions(db, member.id, meetup, meetup);
    });
  }

  @Post(':id/confirm')
  @HttpCode(204)
  async confirm(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const confirmed = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      if (meetup.organizer_id !== member.id) throw new ForbiddenException('Only the organizer can confirm this meetup.');
      requirePending(meetup);
      const { proposalVersion: rawVersion, meetingSpot, meetingAddress } = object(raw);
      const version = proposalVersion(rawVersion);
      if (meetup.proposed_start === null || meetup.proposal_version !== version) {
        throw new ConflictException('The proposed time changed. Refresh and try again.');
      }
      if (meetup.proposed_start + meetup.duration_minutes * minute <= Date.now()) {
        throw new BadRequestException('The proposed meetup has already ended.');
      }
      const virtual = meetup.meetup_type === 'virtual';
      const spot = virtual ? null : meetingSpot === undefined ? meetup.meeting_spot : optionalLocation(meetingSpot, 'Location name');
      const address = virtual ? null : meetingAddress === undefined ? meetup.meeting_address : optionalLocation(meetingAddress, 'Location address');
      let roomUrl = null;
      if (virtual) {
        if (!meetup.daily_room_name) throw new ConflictException('Propose a new time before confirming this virtual meetup.');
        const { opensAt, closesAt } = virtualMeetupWindow(meetup.proposed_start, meetup.duration_minutes);
        // shortcut: confirmation holds the SQLite queue for one bounded Daily request, split provisioning from confirmation if this causes contention.
        roomUrl = await createDailyRoom(meetup.daily_room_name, opensAt, closesAt);
      }
      const [confirmed] = await db.query<{ id: number }[]>(`
        UPDATE meetups SET confirmed_start = proposed_start, meeting_spot = ?, meeting_address = ?, daily_room_url = ?, seed_confirmed = is_seeded
        WHERE id = ? AND confirmed_start IS NULL AND proposed_start IS NOT NULL AND proposal_version = ? RETURNING id
      `, [spot, address, roomUrl, meetup.id, version]);
      if (!confirmed) throw new ConflictException('The proposed time changed. Refresh and try again.');
      await recordHomeMeetupChange(db, meetup, 'Meetup time confirmed',
        compareMeetupPlans(meetup, { ...meetup, meeting_spot: spot, meeting_address: address }));
      await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed', 'proposal', 'rsvp', 'reminder']);
      const time = formatMeetupTime(meetup.proposed_start, meetup.planning_time_zone);
      const location = [spot, address].filter(Boolean).join(', ');
      await notifyMeetup(db, meetup, {
        category: 'confirmed', audience: 'affected', actorId: member.id,
        title: 'Meetup confirmed', body: `${meetup.title} is confirmed for ${time}${location ? ` at ${location}` : ''}.`,
      });
      await notifyMeetup(db, meetup, {
        category: 'reminder', audience: 'attending', deliverAt: meetup.proposed_start - 60 * minute,
        title: 'Meetup reminder', body: `${meetup.title} starts at ${time}.`,
      });
      return confirmed;
    }, { transaction: true });
    this.publishChange(confirmed.id);
  }

  @Post(':id/join')
  @HttpCode(200)
  async join(@Req() request: Request, @Param('id') meetupId: string) {
    const authorize = () => this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const { daily_room_name: name, daily_room_url: url, confirmed_start: start } = meetup;
      if (meetup.meetup_type !== 'virtual' || start === null || !name || !url) {
        throw new ConflictException('This meetup does not have a confirmed video call.');
      }
      const { opensAt, closesAt } = virtualMeetupWindow(start, meetup.duration_minutes);
      const now = Date.now();
      if (now < opensAt) throw new ConflictException('The video call opens 15 minutes before the meetup starts.');
      if (now >= closesAt) throw new ConflictException('The video call has ended.');
      return { name, url, member, isOwner: member.id === meetup.organizer_id,
        expiresAt: Math.min(closesAt, Math.floor(now / 1000) * 1000 + 5 * minute) };
    });
    const { name, url, member, isOwner, expiresAt } = await authorize();
    const joinUrl = await dailyJoinUrl(name, url, member.display_name, isOwner, expiresAt);
    const current = await authorize();
    if (current.name !== name || current.member.id !== member.id || current.isOwner !== isOwner) {
      throw new ConflictException('The video call changed. Refresh and try again.');
    }
    return { url: joinUrl };
  }

  @Post(':id/proposal')
  @HttpCode(204)
  async propose(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const previous = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const body = object(raw);
      requireOrganizerVersion(meetup, member, body.proposalVersion);
      const series = await scopedSeries(db, meetup, body);
      if (series && currentTime(meetup)! <= Date.now()) {
        throw new ConflictException('This meetup has already started. Choose an upcoming date to reschedule.');
      }
      await requireReschedulable(db, meetup.id);
      const acknowledged = availabilityAcknowledged(body);
      const schedule = meetupSchedule(body, member, meetup);
      const nearby = requestsNearby(body);
      const window = proposalWindow(schedule, body.start, nearby);
      if (series && body.scope === 'future') {
        requireDstAcknowledgment(body.acknowledgeDst, series.frequency);
        const now = Date.now();
        const rows = await futureOccurrences(db, meetup, now);
        const { rule, slots } = await futureProposal(db, meetup, series, rows, schedule, window, now);
        const audiences: SeriesAudiences = new Map([['proposal', new Set()], ['confirmed', new Set()]]);
        const changed: Meetup[] = [];
        for (const { meetup: row, slot } of slots) {
          if (!slot) {
            await removeMeetup(db, row, member.id, audiences);
          } else if (slot.start !== currentTime(row) || rule.duration_minutes !== row.duration_minutes) {
            await saveProposal(db, row, { ...schedule, ...slot }, slot, acknowledged && (!nearby || row.id !== meetup.id),
              audiences, slot.adjusted);
          } else {
            if (Boolean(row.series_adjusted) !== slot.adjusted) {
              await db.query('UPDATE meetups SET series_adjusted = ? WHERE id = ?', [Number(slot.adjusted), row.id]);
              changed.push({ ...row, daily_room_name: null });
            }
            continue;
          }
          changed.push(row);
        }
        const { anchor_wall, anchor_ordinal, duration_minutes } = rule;
        const templateChanged = await updateSeriesSuffix(db, series, meetup.series_ordinal!, { anchor_wall, anchor_ordinal, duration_minutes });
        if (changed.length || templateChanged) await sendSeriesUpdate(db, series.id, audiences);
        return { id: meetup.id, changed };
      }
      if (acknowledged && nearby) {
        throw new BadRequestException('Choose an exact time to acknowledge your availability.');
      }
      if (window.start === currentTime(meetup) && schedule.duration_minutes === meetup.duration_minutes) {
        throw new ConflictException('This time is already scheduled.');
      }
      if (series) await checkOneSeriesCollision(db, meetup, series, window.start);
      const actualSchedule = series ? { ...schedule,
        start_date: seriesDate(zonedDate(window.start, series.planning_time_zone)),
        end_date: seriesDate(zonedDate(window.end - 1, series.planning_time_zone)),
      } : schedule;
      await saveProposal(db, meetup, actualSchedule, window, acknowledged);
      await refreshSeriesSummary(db, meetup.series_id);
      return { id: meetup.id, changed: [meetup] };
    }, { transaction: true });
    for (const id of new Set([previous.id, ...previous.changed.map(row => row.id)])) this.publishChange(id);
    if (previous.changed.length) {
      await Promise.all([this.chatNotices.publishAttendanceChange(), deleteDailyRooms(previous.changed)]);
    }
  }

  @Post(':id/rsvp')
  @HttpCode(204)
  async rsvp(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const updated = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const body = object(raw);
      return saveRsvp(db, member, meetup, body);
    }, { transaction: true });
    if (!updated) return;
    this.publishChange(updated.id);
    if (updated.hadNotice) await this.chatNotices.publishAttendanceChange();
  }
}
