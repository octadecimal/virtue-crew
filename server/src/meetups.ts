import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get,
  HttpCode, NotFoundException, Param, Patch, Post, Req, Res, ServiceUnavailableException, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { recordActivity, removalReason } from './admin-activity';
import { activeAvailability, availableMembers, bestDailySuggestion, meetupSuggestions, proposalScheduleFits, suggestionDetails } from './availability';
import { Accounts, type Member } from './auth';
import { createDailyRoom, dailyJoinUrl, deleteDailyRooms } from './daily';
import { flag, id, object, trimmed } from './input';
import { meetupDescriptionMaxLength, virtualMeetupWindow, type MeetupType } from './meetup-limits';
import { invalidateNotifications, queueNotification } from './notifications';
import { dateBounds, day, formatMeetupTime, legacyTimeZone, minute, parseTimeZone, timestamp, utcDate, zonedTime, type Suggestion, type Window } from './schedule';

interface Meetup {
  id: number;
  title: string;
  description: string | null;
  start_date: string;
  end_date: string;
  planning_time_zone: string;
  duration_minutes: number;
  organizer_id: number;
  organizer_name: string;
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
  audience: 'invited' | 'affected' | 'attending';
  title: string;
  body: string;
  actorId?: number;
  deliverAt?: number;
  url?: string;
};

const meetupTag = (meetupId: number) => `meetup-${meetupId}`;

async function notifyMeetup(db: EntityManager, meetup: MeetupNotificationContext, notice: MeetupNotification) {
  const audience = {
    invited: 'm.id <> ?',
    affected: "(m.id = ? OR r.answer IS NOT 'no')",
    attending: "(m.id = ? OR r.answer IN ('yes', 'maybe'))",
  }[notice.audience];
  const members = await db.query<{ id: number }[]>(`
    SELECT m.id FROM members m LEFT JOIN meetup_rsvps r ON r.member_id = m.id
      AND r.meetup_id = ? AND r.proposal_version = ?
    WHERE m.active = 1 AND ${audience} AND m.id IS NOT ?
  `, [meetup.id, meetup.proposal_version, meetup.organizer_id, notice.actorId ?? null]);
  const payload = {
    title: notice.title, body: notice.body, url: notice.url ?? `/meetups/${meetup.id}`, tag: meetupTag(meetup.id),
  };
  for (const member of members) await queueNotification(db, member.id, notice.category, payload, notice.deliverAt);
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

function optionalDescription(value: unknown) {
  return value == null ? null : trimmed(value, 'Description', meetupDescriptionMaxLength, 0) || null;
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

function proposalWindow(meetup: Meetup, value: unknown, nearby: unknown) {
  const start = timestamp(value);
  if (start <= Date.now()) throw new BadRequestException('Choose a future start time.');
  const window = { start, end: start + meetup.duration_minutes * minute };
  if (nearby !== undefined && flag(nearby, 'Nearby')) {
    if (!nearbyDateBounds(meetup).flat().some(bounds => within(window, bounds))) {
      throw new BadRequestException('Choose a time that fits on a nearby date.');
    }
  } else if (!within(window, dateBounds(meetup.start_date, meetup.end_date, meetup.planning_time_zone))) {
    throw new BadRequestException('Start and end must be in order and inside the meetup dates.');
  }
  return window;
}

function nearbyDateBounds(meetup: Meetup) {
  const start = utcDate(meetup.start_date);
  const end = utcDate(meetup.end_date);
  return [start - 3 * day, end + day].map(first => [first, first + day, first + 2 * day]
    .map(date => ({ start: zonedTime(date, meetup.planning_time_zone), end: zonedTime(date + day, meetup.planning_time_zone) })));
}

@Controller('meetups')
export class MeetupController implements OnModuleDestroy {
  // shortcut: notices reach this server process only, add shared delivery if the app runs multiple replicas.
  private readonly streams = new Map<Response, Request>();
  private stopping = false;

  constructor(private readonly accounts: Accounts) {}

  @Get('events')
  async events(@Req() request: Request, @Res() response: Response) {
    await this.accounts.asMember(request, async () => {});
    if (this.stopping) throw new ServiceUnavailableException();
    if (response.destroyed) return;

    response.set('Content-Type', 'text/event-stream');
    this.streams.set(response, request);
    const heartbeat = setInterval(() => void this.sendEvent(response, request, ': keepalive\n\n'), 25_000);
    response.once('close', () => {
      clearInterval(heartbeat);
      this.streams.delete(response);
    });
    response.flushHeaders();
  }

  onModuleDestroy() {
    this.stopping = true;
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
    for (const [response, request] of this.streams) {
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
          AND m.confirmed_start IS NULL AND m.proposed_start IS NOT NULL
        ORDER BY m.start_date, m.id
      `, [member.id]);
      const fits = await proposalScheduleFits(db, member, rows.flatMap(row => inviteeProposal(row, member.id)));
      return rows.map(row => ({ ...meetupSummary(row), rsvp: row.rsvp, proposalFitsSchedule: fits.get(row.id) ?? null }));
    });
  }

  @Post()
  async createMeetup(@Req() request: Request, @Body() raw: unknown) {
    const meetup = await this.accounts.asMember(request, async (db, organizer) => {
      const body = object(raw);
      const title = trimmed(body.title, 'Title', 120);
      const description = optionalDescription(body.description);
      const planningTimeZone = 'planningTimeZone' in body
        ? parseTimeZone(body.planningTimeZone) : organizer.home_time_zone ?? legacyTimeZone;
      dateBounds(body.startDate, body.endDate, planningTimeZone);
      const duration = meetupDuration(body.durationMinutes);
      const type = body.meetupType === undefined ? 'inPerson' : meetupType(body.meetupType);
      const meetingSpot = type === 'virtual' ? null : optionalMeetingSpot(body.meetingSpot);
      const [meetup] = await db.query<MeetupNotificationContext[]>(`
        INSERT INTO meetups(title, description, start_date, end_date, duration_minutes, organizer_id, meeting_spot, meetup_type, planning_time_zone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, title, organizer_id, proposal_version
      `, [title, description, body.startDate, body.endDate, duration, organizer.id, meetingSpot, type, planningTimeZone]);
      await notifyMeetup(db, meetup, {
        category: 'invitation', audience: 'invited', actorId: organizer.id,
        title: 'New meetup invitation', body: `You’re invited to ${meetup.title}.`,
      });
      return { id: meetup.id };
    }, { transaction: true });
    this.publishChange(meetup.id);
    return meetup;
  }

  @Patch(':id')
  @HttpCode(204)
  async editMeetup(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    const updated = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      requireMeetupManager(meetup, member);
      const body = object(raw);
      if ('planningTimeZone' in body && parseTimeZone(body.planningTimeZone) !== meetup.planning_time_zone) {
        throw new BadRequestException('The planning time zone is set when the meetup is created.');
      }
      const title = body.title === undefined ? meetup.title : trimmed(body.title, 'Title', 120);
      const description = body.description === undefined ? meetup.description : optionalDescription(body.description);
      const type = body.meetupType === undefined ? meetup.meetup_type : meetupType(body.meetupType);
      const meetingSpot = type === 'virtual' ? null
        : body.meetingSpot === undefined ? meetup.meeting_spot : optionalMeetingSpot(body.meetingSpot);
      if (body.startDate !== undefined || body.endDate !== undefined) dateBounds(body.startDate, body.endDate, meetup.planning_time_zone);
      const startDate = body.startDate === undefined ? meetup.start_date : body.startDate;
      const endDate = body.endDate === undefined ? meetup.end_date : body.endDate;
      const duration = body.durationMinutes === undefined ? meetup.duration_minutes : meetupDuration(body.durationMinutes);
      const scheduleChanged = startDate !== meetup.start_date || endDate !== meetup.end_date || duration !== meetup.duration_minutes;
      const typeChanged = type !== meetup.meetup_type;
      const resetProposal = scheduleChanged || typeChanged;
      const spotChanged = meetingSpot !== meetup.meeting_spot;
      if (!resetProposal && title === meetup.title && description === meetup.description && !spotChanged) return;

      await db.query(`
        UPDATE meetups SET title = ?, description = ?, meeting_spot = ?, start_date = ?, end_date = ?, duration_minutes = ?,
          meetup_type = ?, seed_edited = is_seeded
          ${resetProposal ? `, proposed_start = NULL, confirmed_start = NULL, proposal_version = proposal_version + 1,
            seed_confirmed = 0, daily_room_name = NULL, daily_room_url = NULL` : ''}
        WHERE id = ?
      `, [title, description, meetingSpot, startDate, endDate, duration, type, meetup.id]);
      if (meetup.confirmed_start !== null && (resetProposal || spotChanged)) {
        await invalidateNotifications(db, meetupTag(meetup.id), ['confirmed']);
        const changes = [];
        if (resetProposal) changes.push(`${title} is no longer confirmed for ${formatMeetupTime(meetup.confirmed_start, meetup.planning_time_zone)}.`);
        if (spotChanged) changes.push(meetingSpot ? `The meeting spot for ${title} is now ${meetingSpot}.`
          : `The meeting spot for ${title} was removed.`);
        await notifyMeetup(db, meetup, {
          category: 'confirmed', audience: 'affected', actorId: member.id,
          title: scheduleChanged ? 'Meetup time changed' : typeChanged ? 'Meetup type changed' : 'Meeting spot changed',
          body: changes.join(' '),
        });
      }
      if (resetProposal) {
        await invalidateNotifications(db, meetupTag(meetup.id), ['proposal', 'rsvp', 'reminder']);
        await db.query('DELETE FROM meetup_rsvps WHERE meetup_id = ?', [meetup.id]);
      }
      return { id: meetup.id, daily_room_name: resetProposal ? meetup.daily_room_name : null };
    }, { transaction: true });
    if (updated) {
      this.publishChange(updated.id);
      await deleteDailyRooms([updated]);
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
    await deleteDailyRooms([deleted]);
  }

  @Get(':id')
  async meetup(@Req() request: Request, @Param('id') meetupId: string) {
    const { meetup, bounds, schedules, memberId, canManage, total, rsvp, tally, proposalFitsSchedule } = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const members = await activeMembers(db);
      const bounds = dateBounds(meetup.start_date, meetup.end_date, meetup.planning_time_zone);
      const schedules = await activeAvailability(db, members, bounds);
      const [saved] = await db.query<{ answer: string }[]>(
        'SELECT answer FROM meetup_rsvps WHERE meetup_id = ? AND member_id = ? AND proposal_version = ?',
        [meetup.id, member.id, meetup.proposal_version],
      );
      let tally;
      if (member.id === meetup.organizer_id) {
        const [counts] = await db.query<{ yes: number; maybe: number; no: number }[]>(`
          SELECT COUNT(CASE WHEN answer = 'yes' THEN 1 END) AS yes,
            COUNT(CASE WHEN answer = 'maybe' THEN 1 END) AS maybe,
            COUNT(CASE WHEN answer = 'no' THEN 1 END) AS no
          FROM meetup_rsvps r JOIN members m ON m.id = r.member_id
          WHERE r.meetup_id = ? AND r.proposal_version = ? AND m.active = 1 AND m.id <> ?
        `, [meetup.id, meetup.proposal_version, meetup.organizer_id]);
        const invitees = members.filter(candidate => candidate.id !== meetup.organizer_id).length;
        tally = {
          canMakeIt: counts.yes, maybe: counts.maybe, cantMakeIt: counts.no,
          awaitingReply: invitees - counts.yes - counts.maybe - counts.no,
        };
      }
      const fits = await proposalScheduleFits(db, member, inviteeProposal(meetup, member.id));
      return {
        meetup, bounds, schedules, memberId: member.id, canManage: canManageMeetup(meetup, member), total: members.length,
        rsvp: saved?.answer ?? null, tally, proposalFitsSchedule: fits.get(meetup.id) ?? null,
      };
    });
    const organizer = memberId === meetup.organizer_id;
    const available = availableMembers(schedules, bounds);
    return {
      ...meetupSummary(meetup),
      canManage,
      description: meetup.description,
      suggestions: organizer && meetup.confirmed_start === null && available.has(memberId)
        ? await meetupSuggestions(schedules, bounds, memberId, meetup.duration_minutes * minute, Date.now(), available.size)
        : [],
      responded: available.size,
      total,
      rsvp,
      proposalFitsSchedule,
      ...(organizer && { rsvpTally: tally }),
    };
  }

  @Get(':id/nearby')
  nearby(@Req() request: Request, @Param('id') meetupId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      if (meetup.organizer_id !== member.id) throw new ForbiddenException('Only the organizer can look for nearby dates.');
      requirePending(meetup);
      const members = await activeMembers(db);
      const now = Date.now();
      const duration = meetup.duration_minutes * minute;
      const suggestions: Suggestion[] = [];
      for (const dates of nearbyDateBounds(meetup)) {
        const end = dates[2].end;
        if (end <= now) continue;
        const schedules = await activeAvailability(db, members, { start: dates[0].start, end });
        for (const bounds of dates) {
          if (bounds.end <= now) continue;
          const suggestion = bestDailySuggestion(schedules, bounds, member.id, duration, now);
          if (suggestion) suggestions.push(suggestion);
        }
      }
      suggestions.sort((a, b) => b.count - a.count || a.start - b.start);
      return { total: members.length, suggestions: suggestions.slice(0, 3).map(suggestionDetails) };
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
      if (meetup.organizer_id !== member.id) throw new ForbiddenException('Only the organizer can propose a time.');
      requirePending(meetup);
      const body = object(raw);
      const version = proposalVersion(body.proposalVersion);
      const window = proposalWindow(meetup, body.start, body.nearby);
      const { start } = window;
      if (start === meetup.proposed_start) throw new ConflictException('This time is already proposed.');
      if (version !== meetup.proposal_version) throw new ConflictException('The proposed time changed. Refresh and try again.');
      const fits = await proposalScheduleFits(db, member, [{ id: meetup.id, ...window }]);
      if (!fits.get(meetup.id)) throw new BadRequestException('Choose a time that fits your saved availability for the full meetup.');
      const roomName = meetup.meetup_type === 'virtual' ? randomUUID() : null;
      const [updated] = await db.query<{ id: number }[]>(`
        UPDATE meetups SET proposed_start = ?, proposal_version = proposal_version + 1, daily_room_name = ?
        WHERE id = ? AND confirmed_start IS NULL AND proposal_version = ? RETURNING id
      `, [start, roomName, meetup.id, version]);
      if (!updated) throw new ConflictException('The proposed time changed. Refresh and try again.');
      await db.query('DELETE FROM meetup_rsvps WHERE meetup_id = ?', [meetup.id]);
      await invalidateNotifications(db, meetupTag(meetup.id), ['proposal', 'rsvp']);
      const time = formatMeetupTime(start, meetup.planning_time_zone);
      await notifyMeetup(db, meetup, {
        category: 'proposal', audience: 'invited', actorId: member.id, title: 'Meetup time proposed',
        body: meetup.proposed_start === null ? `${meetup.title} is proposed for ${time}. Open Virtue Crew to vote.`
          : `The proposed time for ${meetup.title} changed from ${formatMeetupTime(meetup.proposed_start, meetup.planning_time_zone)} to ${time}. Vote again.`,
      });
      return meetup;
    }, { transaction: true });
    this.publishChange(previous.id);
    await deleteDailyRooms([previous]);
  }

  @Post(':id/rsvp')
  @HttpCode(204)
  rsvp(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      if (meetup.organizer_id === member.id) throw new ForbiddenException('The organizer does not RSVP.');
      requirePending(meetup);
      const body = object(raw);
      const version = proposalVersion(body.proposalVersion);
      if (meetup.proposed_start === null || meetup.proposal_version !== version) {
        throw new ConflictException('The proposed time changed. Refresh and try again.');
      }
      if (body.answer !== null && !['yes', 'maybe', 'no'].includes(body.answer as string)) {
        throw new BadRequestException('Answer must be yes, maybe, no, or null.');
      }
      const [changed] = body.answer === null ? await db.query<{ member_id: number }[]>(`
        DELETE FROM meetup_rsvps WHERE meetup_id = ? AND member_id = ? AND proposal_version = ? RETURNING member_id
      `, [meetup.id, member.id, version]) : await db.query<{ member_id: number }[]>(`
        INSERT INTO meetup_rsvps(meetup_id, proposal_version, member_id, answer) VALUES (?, ?, ?, ?)
        ON CONFLICT(meetup_id, member_id) DO UPDATE SET proposal_version = excluded.proposal_version, answer = excluded.answer
          WHERE meetup_rsvps.proposal_version IS NOT excluded.proposal_version OR meetup_rsvps.answer IS NOT excluded.answer
        RETURNING member_id
      `, [meetup.id, version, member.id, body.answer]);
      if (changed) await queueNotification(db, meetup.organizer_id, 'rsvp', {
        title: 'Meetup RSVP activity', body: `There are new or updated replies for ${meetup.title}.`,
        url: `/meetups/${meetup.id}`, tag: meetupTag(meetup.id),
      });
    }, { transaction: true });
  }
}
