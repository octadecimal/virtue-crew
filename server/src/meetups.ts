import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get,
  HttpCode, NotFoundException, Param, Post, Put, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { Accounts } from './auth';
import { id, object, trimmed } from './input';
import { dateBounds, isoWindow, minute, suggest, timestamp, type Window } from './schedule';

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
  meetup(@Req() request: Request, @Param('id') meetupId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      const rows = await db.query<(Window & { member_id: number })[]>(`
        SELECT a.member_id, a.start, a.end
        FROM availability a JOIN members m ON m.id = a.member_id
        WHERE a.meetup_id = ? AND m.active = 1 ORDER BY a.start, a.end
      `, [meetup.id]);
      const byMember = new Map<number, Window[]>();
      for (const { member_id, start, end } of rows) {
        const windows = byMember.get(member_id) ?? [];
        windows.push({ start, end });
        byMember.set(member_id, windows);
      }
      const [{ total }] = await db.query<{ total: number }[]>('SELECT COUNT(*) AS total FROM members WHERE active = 1');
      return {
        ...meetupSummary(meetup),
        windows: (byMember.get(member.id) ?? []).map(isoWindow),
        suggestions: meetup.confirmed_start === null
          ? suggest(byMember, member.id, meetup.duration_minutes * minute, Date.now())
          : [],
        responded: byMember.size,
        total,
      };
    });
  }

  @Put(':id/availability')
  @HttpCode(204)
  saveAvailability(@Req() request: Request, @Param('id') meetupId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const meetup = await findMeetup(db, meetupId);
      requirePending(meetup);
      const { windows } = object(raw);
      if (!Array.isArray(windows) || windows.length > 100) {
        throw new BadRequestException('Send a list of up to 100 availability windows.');
      }
      const bounds = dateBounds(meetup.start_date, meetup.end_date);
      const parsed = windows.map(value => {
        const body = object(value);
        const window = { start: timestamp(body.start), end: timestamp(body.end) };
        requireWithin(window, bounds);
        return window;
      });
      await db.query('DELETE FROM availability WHERE meetup_id = ? AND member_id = ?', [meetup.id, member.id]);
      for (const { start, end } of parsed) {
        await db.query(
          'INSERT OR IGNORE INTO availability(meetup_id, member_id, start, end) VALUES (?, ?, ?, ?)',
          [meetup.id, member.id, start, end],
        );
      }
    }, { transaction: true });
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
