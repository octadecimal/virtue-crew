import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  HttpCode, NotFoundException, Param, Post, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { activeAvailability, availableMembers, meetupSuggestions } from './availability';
import { Accounts } from './auth';
import { id, object, trimmed } from './input';
import { dateBounds, minute, timestamp, type Window } from './schedule';

interface Meetup {
  id: number;
  title: string;
  start_date: string;
  end_date: string;
  duration_minutes: number;
  organizer_id: number;
  organizer_name: string;
  confirmed_start: number | null;
}

const meetupSelect = `
  SELECT m.*, organizer.display_name AS organizer_name
  FROM meetups m JOIN members organizer ON organizer.id = m.organizer_id
`;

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

function requireWithin(window: Window, bounds: Window) {
  if (window.start >= window.end || window.start < bounds.start || window.end > bounds.end) {
    throw new BadRequestException('Start and end must be in order and inside the meetup dates.');
  }
}

@Controller('meetups')
export class MeetupController {
  constructor(private readonly accounts: Accounts) {}

  @Get()
  meetups(@Req() request: Request) {
    return this.accounts.asMember(request, async db => {
      const rows = await db.query<Meetup[]>(meetupSelect + ' ORDER BY m.start_date, m.id');
      return rows.map(meetupSummary);
    });
  }

  @Post()
  createMeetup(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, organizer) => {
      const body = object(raw);
      const title = trimmed(body.title, 'Title', 120);
      dateBounds(body.startDate, body.endDate);
      const duration = body.durationMinutes;
      if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 || duration > 1440) {
        throw new BadRequestException('Duration must be 1–1440 whole minutes.');
      }
      const [meetup] = await db.query<{ id: number }[]>(`
        INSERT INTO meetups(title, start_date, end_date, duration_minutes, organizer_id)
        VALUES (?, ?, ?, ?, ?) RETURNING id
      `, [title, body.startDate, body.endDate, duration, organizer.id]);
      return meetup;
    });
  }

  @Get(':id')
  async meetup(@Req() request: Request, @Param('id') meetupId: string) {
    const { meetup, bounds, schedules, memberId, total } = await this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const members = await db.query<{ id: number; weekly_availability: string }[]>(
        'SELECT id, weekly_availability FROM members WHERE active = 1',
      );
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

  @Post(':id/confirm')
  @HttpCode(204)
  confirm(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      if (meetup.organizer_id !== member.id) throw new ForbiddenException('Only the organizer can confirm this meetup.');
      requirePending(meetup);
      const { start: value } = object(raw);
      const start = timestamp(value);
      if (start <= Date.now()) throw new BadRequestException('Choose a future start time.');
      requireWithin({ start, end: start + meetup.duration_minutes * minute }, dateBounds(meetup.start_date, meetup.end_date));
      await db.query('UPDATE meetups SET confirmed_start = ? WHERE id = ?', [start, meetup.id]);
    });
  }
}
