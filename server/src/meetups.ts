import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  HttpCode, NotFoundException, Param, Post, Req, Res, ServiceUnavailableException, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { EntityManager } from 'typeorm';
import { activeAvailability, availableMembers, bestDailySuggestion, meetupSuggestions, suggestionDetails } from './availability';
import { Accounts } from './auth';
import { flag, id, object, trimmed } from './input';
import { dateBounds, day, minute, pacificTime, timestamp, utcDate, type Suggestion, type Window } from './schedule';

interface Meetup {
  id: number;
  title: string;
  start_date: string;
  end_date: string;
  duration_minutes: number;
  organizer_id: number;
  organizer_name: string;
  confirmed_start: number | null;
  meeting_spot: string | null;
}

const meetupSelect = `
  SELECT m.*, organizer.display_name AS organizer_name
  FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
`;

function activeMembers(db: EntityManager) {
  return db.query<{ id: number; weekly_availability: string }[]>(
    'SELECT id, weekly_availability FROM members WHERE active = 1',
  );
}

function meetupSummary(meetup: Meetup) {
  return {
    id: meetup.id,
    title: meetup.title,
    startDate: meetup.start_date,
    endDate: meetup.end_date,
    durationMinutes: meetup.duration_minutes,
    organizerId: meetup.organizer_id,
    organizerName: meetup.organizer_name,
    confirmedStart: meetup.confirmed_start === null ? null : new Date(meetup.confirmed_start).toISOString(),
    meetingSpot: meetup.meeting_spot,
  };
}

async function findMeetup(db: EntityManager, meetupId: string) {
  const [meetup] = await db.query<Meetup[]>(meetupSelect + ' WHERE m.id = ?', [id(meetupId)]);
  if (!meetup) throw new NotFoundException('Meetup not found.');
  return meetup;
}

function requirePending(meetup: Meetup) {
  if (meetup.confirmed_start !== null) throw new ConflictException('This meetup is already confirmed.');
}

function optionalMeetingSpot(value: unknown) {
  return value == null ? null : trimmed(value, 'Meeting spot', 200, 0) || null;
}

function within(window: Window, bounds: Window) {
  return window.start >= bounds.start && window.end <= bounds.end;
}

function nearbyDateBounds(meetup: Meetup) {
  const start = utcDate(meetup.start_date);
  const end = utcDate(meetup.end_date);
  return [start - 3 * day, end + day].map(first => [first, first + day, first + 2 * day]
    .map(date => ({ start: pacificTime(date), end: pacificTime(date + day) })));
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
    return this.accounts.asMember(request, async db => {
      const rows = await db.query<Meetup[]>(meetupSelect + ' ORDER BY m.start_date, m.id');
      return rows.map(meetupSummary);
    });
  }

  @Post()
  async createMeetup(@Req() request: Request, @Body() raw: unknown) {
    const meetup = await this.accounts.asMember(request, async (db, organizer) => {
      const body = object(raw);
      const title = trimmed(body.title, 'Title', 120);
      dateBounds(body.startDate, body.endDate);
      const duration = body.durationMinutes;
      if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 || duration > 1440) {
        throw new BadRequestException('Duration must be 1–1440 whole minutes.');
      }
      const meetingSpot = optionalMeetingSpot(body.meetingSpot);
      const [meetup] = await db.query<{ id: number }[]>(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id, meeting_spot)
        VALUES (?, ?, ?, ?, ?, ?) RETURNING id
      `, [title, body.startDate, body.endDate, duration, organizer.id, meetingSpot]);
      return meetup;
    });
    this.publishChange(meetup.id);
    return meetup;
  }

  @Get(':id')
  async meetup(@Req() request: Request, @Param('id') meetupId: string) {
    const { meetup, bounds, schedules, memberId, total } = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const members = await activeMembers(db);
      const bounds = dateBounds(meetup.start_date, meetup.end_date);
      const schedules = await activeAvailability(db, members, bounds);
      return { meetup, bounds, schedules, memberId: member.id, total: members.length };
    });
    return {
      ...meetupSummary(meetup),
      suggestions: meetup.confirmed_start === null
        ? await meetupSuggestions(schedules, bounds, memberId, meetup.duration_minutes * minute, Date.now())
        : [],
      responded: availableMembers(schedules, bounds).size,
      total,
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
      const { start: value, nearby, meetingSpot } = object(raw);
      const start = timestamp(value);
      if (start <= Date.now()) throw new BadRequestException('Choose a future start time.');
      const window = { start, end: start + meetup.duration_minutes * minute };
      if (nearby !== undefined && flag(nearby, 'Nearby')) {
        if (!nearbyDateBounds(meetup).flat().some(bounds => within(window, bounds))) {
          throw new BadRequestException('Choose a time that fits on a nearby date.');
        }
      } else if (!within(window, dateBounds(meetup.start_date, meetup.end_date))) {
        throw new BadRequestException('Start and end must be in order and inside the meetup dates.');
      }
      const spot = meetingSpot === undefined ? meetup.meeting_spot : optionalMeetingSpot(meetingSpot);
      const [confirmed] = await db.query<{ id: number }[]>(`
        UPDATE meetups SET confirmed_start = ?, meeting_spot = ?, seed_confirmed = is_seeded
        WHERE id = ? AND confirmed_start IS NULL RETURNING id
      `, [start, spot, meetup.id]);
      if (!confirmed) throw new ConflictException('This meetup is already confirmed.');
      return confirmed;
    });
    this.publishChange(confirmed.id);
  }
}
