import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header,
  HttpCode, Injectable, NotFoundException, Param, Patch, Post, Req, Res, ServiceUnavailableException,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { EntityManager } from 'typeorm';
import { recordActivity, removalReason } from './admin-activity';
import { ideaForConversion, linkIdeaMeetup } from './activity-ideas';
import { activeAvailability, availableMembers, bestDailySuggestion, fullDurationMembers, meetupSuggestions, proposalScheduleFits, suggestionDetails } from './availability';
import { Accounts, type Member } from './auth';
import { ChatNotices, hasAttendanceNotice } from './chat';
import { createDailyRoom, dailyJoinUrl, deleteDailyRooms } from './daily';
import { Database } from './database';
import { flag, id, object, optionalDescription, trimmed } from './input';
import { isBlocked, requireBoundaryOwner, requireOpenPair } from './member-boundaries';
import { meetupFeedbackMaxLength, meetupWelcomeNoteMaxLength, virtualMeetupWindow, type MeetupType } from './meetup-limits';
import { listMeetupPhotos, meetupPhotoImage, removeMeetupPhoto, saveMeetupPhoto } from './meetup-photos';
import { submitMeetupPhotoReport } from './message-reports';
import { changeWelcome, invalidateWelcome, notifyWelcomeDetails, pruneWelcome, readWelcome } from './meetup-welcome';
import { invalidateNotifications, queueNotification } from './notifications';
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
  meetup_type: MeetupType;
  daily_room_name: string | null;
  daily_room_url: string | null;
  proposed_start: number | null;
  proposal_version: number;
}

const meetupSelect = `
  SELECT m.*, organizer.display_name AS organizer_name
  FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
`;

type MeetupNotificationContext = Pick<Meetup, 'id' | 'title' | 'organizer_id' | 'proposal_version'>;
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

async function notifyMeetup(db: EntityManager, meetup: MeetupNotificationContext, notice: MeetupNotification) {
  const audience = {
    invited: 'm.id <> ?',
    affected: "(m.id = ? OR r.answer IS NOT 'no')",
    attending: "(m.id = ? OR r.answer IN ('yes', 'maybe'))",
    retained: "(m.id <> ? AND r.answer = 'yes')",
    replyAgain: '(m.id <> ? AND r.answer IS NULL)',
  }[notice.audience];
  const members = await db.query<{ id: number }[]>(`
    SELECT m.id FROM members m LEFT JOIN meetup_rsvps r ON r.member_id = m.id
      AND r.meetup_id = ? AND r.proposal_version = ?
    WHERE m.active = 1 AND ${audience} AND m.id IS NOT ?
  `, [meetup.id, meetup.proposal_version, meetup.organizer_id, notice.actorId ?? null]);
  const payload = {
    title: notice.title, body: notice.body, url: notice.url ?? `/meetups/${meetup.id}`, tag: meetupTag(meetup.id),
  };
  for (const member of members) {
    await queueNotification(db, member.id, notice.category, payload, notice.deliverAt, notice.excludedCategory);
  }
}

async function removeMeetup(
  db: EntityManager, meetup: MeetupNotificationContext & Pick<Meetup, 'confirmed_start'>, actorId: number,
) {
  await invalidateNotifications(db, meetupTag(meetup.id), ['invitation', 'proposal', 'confirmed', 'rsvp', 'reminder']);
  await notifyMeetup(db, meetup, {
    category: 'confirmed', audience: meetup.confirmed_start === null ? 'invited' : 'affected', actorId,
    title: 'Meetup canceled', body: `${meetup.title} was canceled.`, url: '/meetups',
  });
  await db.query('DELETE FROM meetups WHERE id = ?', [meetup.id]);
}

export async function removeOrganizedMeetups(db: EntityManager, organizerId: number, actorId: number) {
  const meetups = await db.query<(MeetupNotificationContext & Pick<Meetup, 'confirmed_start' | 'daily_room_name'>)[]>(`
    SELECT id, title, organizer_id, proposal_version, confirmed_start, daily_room_name FROM meetups WHERE organizer_id = ?
  `, [organizerId]);
  for (const meetup of meetups) await removeMeetup(db, meetup, actorId);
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
    SELECT m.id, COUNT(CASE WHEN r.answer = 'yes' THEN 1 END) AS canMakeIt,
      COUNT(CASE WHEN r.answer = 'maybe' THEN 1 END) AS maybe,
      COUNT(CASE WHEN r.answer = 'no' THEN 1 END) AS cantMakeIt
    FROM meetups m LEFT JOIN meetup_rsvps r ON r.meetup_id = m.id AND r.proposal_version = m.proposal_version
      AND r.member_id <> m.organizer_id AND r.member_id IN (SELECT id FROM members WHERE active = 1)
    WHERE m.id IN (SELECT value FROM json_each(?))
    GROUP BY m.id
  `, [JSON.stringify(meetupIds)]);
  return new Map(counts.map(({ id, ...tally }) => [id, tally]));
}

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
    meetupType: meetup.meetup_type,
    proposedStart: meetup.proposed_start === null ? null : new Date(meetup.proposed_start).toISOString(),
    proposalVersion: meetup.proposal_version,
  };
}

function inviteeProposal(meetup: Meetup, memberId: number) {
  if (meetup.organizer_id === memberId || meetup.confirmed_start !== null || meetup.proposed_start === null) return [];
  const start = meetup.proposed_start;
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

function optionalMeetingSpot(value: unknown) {
  return value == null ? null : trimmed(value, 'Meeting spot', 200, 0) || null;
}

function meetupType(value: unknown): MeetupType {
  if (value !== 'inPerson' && value !== 'virtual') throw new BadRequestException('Choose In Person or Virtual.');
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

function proposalWindow(meetup: MeetupSchedule, value: unknown, nearby: boolean) {
  const start = timestamp(value);
  if (start <= Date.now()) throw new BadRequestException('Choose a future start time.');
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
    WHERE r.meetup_id = ? AND r.proposal_version = ? AND r.answer = 'yes' AND m.active = 1 AND m.id <> ?
  `, [meetup.id, meetup.proposal_version, organizer]) : [];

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
          replyAgain: members.length - 1 - retained.length,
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

async function saveProposal(db: EntityManager, meetup: Meetup, schedule: MeetupSchedule, window: Window, acknowledged = false) {
  const { evaluate } = await scheduleCoverage(db, meetup.organizer_id, window, meetup);
  const { retained, preview } = evaluate(window);
  requireOrganizerAvailability(preview.organizerFits, acknowledged);
  await pruneWelcome(db, Date.now(), meetup.id);
  const version = meetup.proposal_version + 1;
  const roomName = meetup.meetup_type === 'virtual' ? randomUUID() : null;
  const [updated] = await db.query<{ id: number }[]>(`
    UPDATE meetups SET start_date = ?, end_date = ?, duration_minutes = ?, proposed_start = ?, proposal_version = ?,
      confirmed_start = NULL, daily_room_name = ?, daily_room_url = NULL, seed_confirmed = 0
    WHERE id = ? AND proposal_version = ? RETURNING id
  `, [schedule.start_date, schedule.end_date, schedule.duration_minutes, window.start, version, roomName,
    meetup.id, meetup.proposal_version]);
  if (!updated) throw new ConflictException('The proposed time changed. Refresh and try again.');
  await invalidateWelcome(db, { meetupId: meetup.id }, { notify: false });
  await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed', 'proposal', 'rsvp', 'reminder']);
  const time = formatMeetupTime(window.start, schedule.planning_time_zone);
  const previous = currentTime(meetup);
  const title = previous === null ? 'Meetup time proposed' : 'Meetup time changed';
  const body = previous === null ? `${meetup.title} is proposed for ${time}.`
    : previous === window.start
      ? `${meetup.title} is now ${schedule.duration_minutes} minutes long, starting at ${time}.`
      : `${meetup.title} moved from ${formatMeetupTime(previous, schedule.planning_time_zone)} to ${time}.`;
  if (meetup.confirmed_start !== null) await notifyMeetup(db, meetup, {
    category: 'confirmed', audience: 'affected', actorId: meetup.organizer_id, excludedCategory: 'proposal', title,
    body: `${body} The new time is open for replies.`,
  });
  await db.query(`
    DELETE FROM meetup_rsvps WHERE meetup_id = ? AND member_id NOT IN (SELECT value FROM json_each(?))
  `, [meetup.id, JSON.stringify(retained)]);
  await db.query('UPDATE meetup_rsvps SET proposal_version = ? WHERE meetup_id = ?', [version, meetup.id]);
  const revised = { ...meetup, proposal_version: version };
  await notifyMeetup(db, revised, {
    category: 'proposal', audience: 'replyAgain', title,
    body: `${body} ${previous === null ? 'Open Virtue Crew to vote.' : 'Vote again.'}`,
  });
  if (retained.length) await notifyMeetup(db, revised, {
    category: 'proposal', audience: 'retained', title, body: `${body} Your Yes reply is still saved.`,
  });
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

async function timeOptions(db: EntityManager, organizer: number, schedule: MeetupSchedule, body: Record<string, unknown>, meetup?: Meetup) {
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
    total, responded, suggestions: suggestions
      .filter(row => Date.parse(row.start) !== currentTime(meetup) || schedule.duration_minutes !== meetup?.duration_minutes)
      .map(row => ({ ...row, impact: evaluate({ start: Date.parse(row.start), end: Date.parse(row.end) }).preview.impact })),
  };
}

@Injectable()
export class MeetupChanges extends EventEmitter<{ change: [number] }> {}

@Controller('meetups')
export class MeetupController implements OnApplicationBootstrap, OnModuleDestroy {
  // shortcut: notices reach this server process only, add shared delivery if the app runs multiple replicas.
  private readonly streams = new Map<Response, { request: Request; memberId: number }>();
  private readonly publishExternalChange = (meetupId: number) => this.publishChange(meetupId);
  private welcomeCleanup?: NodeJS.Timeout;
  private stopping = false;

  constructor(private readonly accounts: Accounts, private readonly chatNotices: ChatNotices,
    private readonly database: Database, private readonly changes: MeetupChanges) {}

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
  meetups(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      const rows = await db.query<(Meetup & { rsvp: string | null })[]>(`
        SELECT m.*, organizer.display_name AS organizer_name, r.answer AS rsvp
        FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
        LEFT JOIN meetup_rsvps r ON r.meetup_id = m.id AND r.member_id = ?
          AND r.member_id <> m.organizer_id AND r.proposal_version = m.proposal_version
          AND COALESCE(m.confirmed_start, m.proposed_start) IS NOT NULL
        ORDER BY m.start_date, m.id
      `, [member.id]);
      const fits = await proposalScheduleFits(db, member, rows.flatMap(row => inviteeProposal(row, member.id)));
      const now = Date.now();
      const scheduled = rows.filter(row => {
        const start = row.confirmed_start ?? row.proposed_start;
        return start !== null && start + row.duration_minutes * minute > now;
      });
      const counts = await rsvpCounts(db, scheduled.map(row => row.id));
      return rows.map(row => {
        const tally = counts.get(row.id);
        return { ...meetupSummary(row), rsvp: row.rsvp, proposalFitsSchedule: fits.get(row.id) ?? null,
          ...(tally && { rsvpTally: tally }) };
      });
    });
  }

  @Post()
  async createMeetup(@Req() request: Request, @Body() raw: unknown) {
    const meetup = await this.accounts.asMember(request, async (db, organizer) => {
      const body = object(raw);
      const idea = body.sourceIdeaId === undefined ? null : await ideaForConversion(db, organizer, body.sourceIdeaId);
      if (idea?.meetup_id != null) return { id: idea.meetup_id, created: false };
      const title = trimmed(body.title, 'Title', 120);
      const description = optionalDescription(body.description);
      const welcomeNote = optionalWelcomeNote(body.welcomeNote);
      const schedule = meetupSchedule(body, organizer);
      const acknowledged = availabilityAcknowledged(body);
      const nearby = requestsNearby(body);
      const window = body.start === undefined ? null : proposalWindow(schedule, body.start, nearby);
      if (nearby && !window) throw new BadRequestException('Choose a time that fits on a nearby date.');
      if (acknowledged && (!window || nearby)) {
        throw new BadRequestException('Choose an exact time to acknowledge your availability.');
      }
      if (window) {
        const { evaluate } = await scheduleCoverage(db, organizer.id, window);
        requireOrganizerAvailability(evaluate(window).preview.organizerFits, acknowledged);
      }
      const type = body.meetupType === undefined ? 'inPerson' : meetupType(body.meetupType);
      const meetingSpot = type === 'virtual' ? null : optionalMeetingSpot(body.meetingSpot);
      const [meetup] = await db.query<MeetupNotificationContext[]>(`
        INSERT INTO meetups(title, description, welcome_note, start_date, end_date, duration_minutes, organizer_id, meeting_spot,
          meetup_type, planning_time_zone, proposed_start, proposal_version, daily_room_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, title, organizer_id, proposal_version
      `, [title, description, welcomeNote, schedule.start_date, schedule.end_date, schedule.duration_minutes, organizer.id, meetingSpot,
        type, schedule.planning_time_zone, window?.start ?? null, window ? 1 : 0,
        window && type === 'virtual' ? randomUUID() : null]);
      if (idea) await linkIdeaMeetup(db, idea, meetup.id);
      const time = window ? formatMeetupTime(window.start, schedule.planning_time_zone) : null;
      if (time) await notifyMeetup(db, meetup, {
        category: 'proposal', audience: 'invited', title: 'Meetup time proposed',
        body: `${title} is proposed for ${time}. Open Virtue Crew to vote.`,
      });
      await notifyMeetup(db, meetup, {
        category: 'invitation', audience: 'invited', ...(time && { excludedCategory: 'proposal' }),
        title: 'New meetup invitation', body: `You’re invited to ${title}${time ? ` at ${time}` : ''}.`,
      });
      return { id: meetup.id, created: true };
    }, { transaction: true });
    if (meetup.created) this.publishChange(meetup.id);
    return { id: meetup.id };
  }

  @Post('time-options')
  @HttpCode(200)
  availableTimes(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      return timeOptions(db, member.id, meetupSchedule(body, member), body);
    });
  }

  @Post(':id/time-options')
  @HttpCode(200)
  replacementTimes(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const body = object(raw);
      requireOrganizerVersion(meetup, member, body.proposalVersion);
      return timeOptions(db, member.id, meetupSchedule(body, member, meetup), body, meetup);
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
      const photosOpen = body.photosOpen === undefined ? meetup.photos_open : Number(flag(body.photosOpen, 'Photo sharing'));
      const photosChanged = photosOpen !== meetup.photos_open;
      if (photosChanged) await db.query('UPDATE meetups SET photos_open = ? WHERE id = ?', [photosOpen, meetup.id]);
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
        : body.meetingSpot === undefined ? meetup.meeting_spot : optionalMeetingSpot(body.meetingSpot);
      const datesChanged = startDate !== meetup.start_date || endDate !== meetup.end_date;
      const durationChanged = duration !== meetup.duration_minutes;
      const typeChanged = type !== meetup.meetup_type;
      const spotChanged = meetingSpot !== meetup.meeting_spot;
      const titleChanged = title !== meetup.title;
      const noteChanged = welcomeNote !== meetup.welcome_note;
      const detailsChanged = typeChanged || spotChanged || titleChanged || description !== meetup.description;
      if (!datesChanged && !durationChanged && !detailsChanged && !noteChanged) return photosChanged
        ? { id: meetup.id, daily_room_name: null, attendanceChanged: false } : undefined;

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
      let roomName = meetup.daily_room_name;
      let roomUrl = meetup.daily_room_url;
      if (rePropose) {
        await saveProposal(db, { ...meetup, title, meetup_type: type }, schedule, window);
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
        UPDATE meetups SET title = ?, description = ?, welcome_note = ?, meeting_spot = ?, start_date = ?, end_date = ?, duration_minutes = ?,
          meetup_type = ?, seed_edited = is_seeded
          ${rePropose ? '' : ', daily_room_name = ?, daily_room_url = ?'}
          ${!rePropose && scheduleChanged ? ', proposal_version = proposal_version + 1' : ''}
        WHERE id = ?
      `, [title, description, welcomeNote, meetingSpot, startDate, endDate, duration, type, ...(rePropose ? [] : [roomName, roomUrl]), meetup.id]);
      const current = { ...meetup, title, proposal_version: meetup.proposal_version + Number(scheduleChanged) };
      if (!rePropose && scheduleChanged) {
        await db.query('UPDATE meetup_rsvps SET proposal_version = ? WHERE meetup_id = ? AND proposal_version = ?',
          [current.proposal_version, meetup.id, meetup.proposal_version]);
      }
      if (!rePropose && (scheduleChanged || typeChanged)) {
        await invalidateWelcome(db, { meetupId: meetup.id }, { actorId: member.id, notify: !typeChanged });
      } else if (!rePropose && (noteChanged || spotChanged)) {
        await pruneWelcome(db, Date.now(), meetup.id);
        await notifyWelcomeDetails(db, meetup, member.id);
      }
      if (!rePropose && start !== null && detailsChanged) {
        const confirmed = meetup.confirmed_start !== null;
        if (confirmed) await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed']);
        const changes = [];
        if (typeChanged) changes.push(`${title} is now ${type === 'virtual' ? 'virtual' : 'in person'}.`);
        if (spotChanged) changes.push(meetingSpot ? `The meeting spot for ${title} is now ${meetingSpot}.`
          : `The meeting spot for ${title} was removed.`);
        if (!changes.length) changes.push(`The details for ${title} changed.`);
        changes.push('Your reply is unchanged.');
        await notifyMeetup(db, current, {
          category: confirmed ? 'confirmed' : 'proposal', audience: 'affected', actorId: member.id,
          title: typeChanged ? 'Meetup type changed' : spotChanged ? 'Meeting spot changed' : 'Meetup details changed',
          body: changes.join(' '),
        });
      }
      if (!rePropose && titleChanged && meetup.confirmed_start !== null && meetup.confirmed_start - 60 * minute > Date.now()) {
        await notifyMeetup(db, current, {
          category: 'reminder', audience: 'attending', deliverAt: meetup.confirmed_start - 60 * minute,
          title: 'Meetup reminder', body: `${title} starts at ${formatMeetupTime(meetup.confirmed_start, meetup.planning_time_zone)}.`,
        });
      }
      return { id: meetup.id, daily_room_name: rePropose || typeChanged ? meetup.daily_room_name : null,
        attendanceChanged: rePropose || titleChanged };
    }, { transaction: true }).catch(async error => {
      if (provisionedRoom && process.env.DAILY_API_KEY?.trim()) {
        await deleteDailyRooms([{ daily_room_name: provisionedRoom }]);
      }
      throw error;
    });
    if (updated) {
      this.publishChange(updated.id);
      await Promise.all([updated.attendanceChanged && this.chatNotices.publishAttendanceChange(), deleteDailyRooms([updated])]);
    }
  }

  @Delete(':id')
  @HttpCode(204)
  async deleteMeetup(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const deleted = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      requireMeetupManager(meetup, member);
      const reason = meetup.organizer_id === member.id ? undefined : removalReason(raw);
      await removeMeetup(db, meetup, member.id);
      if (reason) {
        await recordActivity(db, { type: 'meetup_removed', accountId: meetup.organizer_id, actorId: member.id, reason });
      }
      return meetup;
    }, { transaction: true });
    this.publishChange(deleted.id);
    await Promise.all([this.chatNotices.publishAttendanceChange(), deleteDailyRooms([deleted])]);
  }

  @Get(':id')
  async meetup(@Req() request: Request, @Param('id') meetupId: string) {
    const { meetup, bounds, schedules, memberId, canManage, total, rsvp, tally, attendees, proposalFitsSchedule } = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const members = await activeMembers(db);
      const bounds = dateBounds(meetup.start_date, meetup.end_date, meetup.planning_time_zone);
      const schedules = await activeAvailability(db, members, bounds);
      const [saved] = await db.query<{ answer: string }[]>(
        'SELECT answer FROM meetup_rsvps WHERE meetup_id = ? AND member_id = ? AND proposal_version = ?',
        [meetup.id, member.id, meetup.proposal_version],
      );
      const responses = await db.query<{ id: number | null; displayName: string; answer: 'yes' | 'maybe' | 'no' }[]>(`
        SELECT CASE WHEN m.show_meetup_attendance = 1 THEN m.id END AS id,
          CASE WHEN m.show_meetup_attendance = 1 THEN m.display_name ELSE 'Crew member' END AS displayName,
          CASE WHEN m.id = ? THEN 'yes' ELSE r.answer END AS answer
        FROM members m LEFT JOIN meetup_rsvps r ON r.member_id = m.id
          AND r.meetup_id = ? AND r.proposal_version = ?
        WHERE m.active = 1 AND (m.id = ? OR r.answer IS NOT NULL)
      `, [meetup.organizer_id, meetup.id, meetup.proposal_version, meetup.organizer_id]);
      const attendees: Record<'yes' | 'maybe' | 'no', { id?: number; displayName: string }[]> = { yes: [], maybe: [], no: [] };
      for (const { id, displayName, answer } of responses) {
        attendees[answer].push(id === null ? { displayName } : { id, displayName });
      }
      for (const names of Object.values(attendees)) names.sort((a, b) => a.displayName.localeCompare(b.displayName));
      let tally;
      if (member.id === meetup.organizer_id) {
        const counts = (await rsvpCounts(db, [meetup.id])).get(meetup.id);
        const invitees = members.filter(candidate => candidate.id !== meetup.organizer_id).length;
        tally = counts && {
          ...counts, awaitingReply: invitees - counts.canMakeIt - counts.maybe - counts.cantMakeIt,
        };
      }
      const fits = await proposalScheduleFits(db, member, inviteeProposal(meetup, member.id));
      return {
        meetup, bounds, schedules, memberId: member.id, canManage: canManageMeetup(meetup, member), total: members.length,
        rsvp: saved?.answer ?? null, tally, attendees, proposalFitsSchedule: fits.get(meetup.id) ?? null,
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
      suggestions: organizer && meetup.confirmed_start === null && available.has(memberId)
        ? await meetupSuggestions(schedules, bounds, memberId, meetup.duration_minutes * minute, Date.now(), available.size)
        : [],
      responded: available.size,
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
      const { proposalVersion: rawVersion, meetingSpot } = object(raw);
      const version = proposalVersion(rawVersion);
      if (meetup.proposed_start === null || meetup.proposal_version !== version) {
        throw new ConflictException('The proposed time changed. Refresh and try again.');
      }
      if (meetup.proposed_start <= Date.now()) throw new BadRequestException('Choose a future start time.');
      const virtual = meetup.meetup_type === 'virtual';
      const spot = virtual ? null : meetingSpot === undefined ? meetup.meeting_spot : optionalMeetingSpot(meetingSpot);
      let roomUrl = null;
      if (virtual) {
        if (!meetup.daily_room_name) throw new ConflictException('Propose a new time before confirming this virtual meetup.');
        const { opensAt, closesAt } = virtualMeetupWindow(meetup.proposed_start, meetup.duration_minutes);
        // shortcut: confirmation holds the SQLite queue for one bounded Daily request, split provisioning from confirmation if this causes contention.
        roomUrl = await createDailyRoom(meetup.daily_room_name, opensAt, closesAt);
      }
      const [confirmed] = await db.query<{ id: number }[]>(`
        UPDATE meetups SET confirmed_start = proposed_start, meeting_spot = ?, daily_room_url = ?, seed_confirmed = is_seeded
        WHERE id = ? AND confirmed_start IS NULL AND proposed_start IS NOT NULL AND proposal_version = ? RETURNING id
      `, [spot, roomUrl, meetup.id, version]);
      if (!confirmed) throw new ConflictException('The proposed time changed. Refresh and try again.');
      await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed', 'proposal', 'rsvp', 'reminder']);
      const time = formatMeetupTime(meetup.proposed_start, meetup.planning_time_zone);
      await notifyMeetup(db, meetup, {
        category: 'confirmed', audience: 'affected', actorId: member.id,
        title: 'Meetup confirmed', body: `${meetup.title} is confirmed for ${time}${spot ? ` at ${spot}` : ''}.`,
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
      await requireReschedulable(db, meetup.id);
      const acknowledged = availabilityAcknowledged(body);
      const schedule = meetupSchedule(body, member, meetup);
      const nearby = requestsNearby(body);
      const window = proposalWindow(schedule, body.start, nearby);
      if (acknowledged && nearby) {
        throw new BadRequestException('Choose an exact time to acknowledge your availability.');
      }
      if (window.start === currentTime(meetup) && schedule.duration_minutes === meetup.duration_minutes) {
        throw new ConflictException('This time is already scheduled.');
      }
      await saveProposal(db, meetup, schedule, window, acknowledged);
      return meetup;
    }, { transaction: true });
    this.publishChange(previous.id);
    await Promise.all([this.chatNotices.publishAttendanceChange(), deleteDailyRooms([previous])]);
  }

  @Post(':id/rsvp')
  @HttpCode(204)
  async rsvp(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const updated = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      if (meetup.organizer_id === member.id) throw new ForbiddenException('The organizer does not RSVP.');
      const body = object(raw);
      const version = proposalVersion(body.proposalVersion);
      const start = meetup.confirmed_start ?? meetup.proposed_start;
      if (start === null || meetup.proposal_version !== version) {
        throw new ConflictException('The proposed time changed. Refresh and try again.');
      }
      const now = Date.now();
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
        INSERT INTO meetup_rsvps(meetup_id, proposal_version, member_id, answer, chat_notice_due_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(meetup_id, member_id) DO UPDATE SET proposal_version = excluded.proposal_version, answer = excluded.answer,
          chat_notice_due_at = excluded.chat_notice_due_at
          WHERE meetup_rsvps.proposal_version IS NOT excluded.proposal_version OR meetup_rsvps.answer IS NOT excluded.answer
        RETURNING member_id
      `, [meetup.id, version, member.id, body.answer, body.answer === 'yes' ? now + 10_000 : null]);
      if (!changed) return;
      if (body.answer !== 'yes') await invalidateWelcome(db, { memberId: member.id, meetupId: meetup.id }, { actorId: member.id });
      const tag = meetupTag(meetup.id);
      const url = `/meetups/${meetup.id}`;
      if (meetup.confirmed_start !== null) {
        const deliverAt = meetup.confirmed_start - 60 * minute;
        if (body.answer === 'no' || body.answer === null) {
          await db.query("DELETE FROM push_jobs WHERE category = 'reminder' AND tag = ? AND member_id = ?", [tag, member.id]);
        } else if (deliverAt > now) {
          const time = formatMeetupTime(meetup.confirmed_start, meetup.planning_time_zone);
          await queueNotification(db, member.id, 'reminder', {
            title: 'Meetup reminder', body: `${meetup.title} starts at ${time}.`, url, tag,
          }, deliverAt);
        }
      }
      await queueNotification(db, meetup.organizer_id, 'rsvp', {
        title: 'Meetup RSVP activity', body: `There are new or updated replies for ${meetup.title}.`,
        url, tag,
      });
      return { id: meetup.id, hadNotice };
    }, { transaction: true });
    if (!updated) return;
    this.publishChange(updated.id);
    if (updated.hadNotice) await this.chatNotices.publishAttendanceChange();
  }
}
