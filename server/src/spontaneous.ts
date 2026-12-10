import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode,
  NotFoundException, Param, Patch, Post, Put, Req,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { Accounts, type Member } from './auth';
import { ChatNotices, requireCurrentMember } from './chat';
import { createDailyRoom, dailyJoinUrl, deleteDailyRooms } from './daily';
import { id, meetupType, object, optionalLocation, trimmed } from './input';
import { blockedPair } from './member-boundaries';
import { quickInviteCallDurationMinutes, virtualMeetupWindow, type MeetupType } from './meetup-limits';
import { queueNotification, quickInviteUpdateTag, type NotificationCategory } from './notifications';
import { day, minute } from './schedule';

interface Invitation {
  id: number;
  organizer_id: number;
  organizer_name: string;
  title: string;
  location: string | null;
  location_address: string | null;
  meetup_type: MeetupType;
  starts_at: number;
  expires_at: number;
  daily_room_name: string | null;
  daily_room_url: string | null;
  canceled_at: number | null;
  interested: number;
  interest_count: number;
}

const visibleInvitations = `
    FROM spontaneous_invitations i JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
    CROSS JOIN viewer
    WHERE NOT ${blockedPair('i.organizer_id', 'viewer.id')}
`;

function invitations(filter: string) {
  return `
    WITH viewer(id) AS (VALUES (?))
    SELECT i.*, organizer.display_name AS organizer_name,
      EXISTS (SELECT 1 FROM spontaneous_interests r WHERE r.invitation_id = i.id AND r.member_id = viewer.id) AS interested,
      (SELECT COUNT(*) FROM spontaneous_interests r JOIN members m ON m.id = r.member_id AND m.active = 1
        WHERE r.invitation_id = i.id AND NOT ${blockedPair('m.id', 'i.organizer_id')}
          AND NOT ${blockedPair('m.id', 'viewer.id')}) AS interest_count
    ${visibleInvitations} ${filter}
  `;
}

async function invitation(db: EntityManager, member: Member, invitationId: number) {
  const [row] = await db.query<Invitation[]>(invitations('AND i.id = ?'), [member.id, invitationId]);
  if (!row) throw new NotFoundException('Invitation unavailable.');
  return row;
}

function status(row: Invitation, now: number): 'active' | 'canceled' | 'expired' {
  return row.canceled_at !== null ? 'canceled' : row.expires_at <= now ? 'expired' : 'active';
}

function invitationFields(input: Record<string, unknown>, current?: Invitation) {
  const title = trimmed(input.title, 'Invitation', 120);
  const type = input.meetupType === undefined ? current?.meetup_type ?? 'inPerson' : meetupType(input.meetupType);
  const location = type === 'virtual' ? null : optionalLocation(input.location, 'Location name');
  const locationAddress = type === 'virtual' ? null : input.locationAddress === undefined
    ? current?.location_address ?? null : optionalLocation(input.locationAddress, 'Location address');
  const { startsAt } = input;
  if (typeof startsAt !== 'number' || !Number.isSafeInteger(startsAt)) {
    throw new BadRequestException('Choose a start time in the next 24 hours.');
  }
  return { title, location, locationAddress, startsAt, meetupType: type };
}

function requireInvitationWindow(startsAt: number, now: number) {
  if (startsAt <= now || startsAt > now + day) throw new BadRequestException('Choose a start time in the next 24 hours.');
}

function matchesInvitation(input: Record<string, unknown>, row: Invitation) {
  return input.title === row.title && input.location === row.location && input.startsAt === row.starts_at
    && (input.locationAddress === undefined || input.locationAddress === row.location_address)
    && (input.meetupType === undefined ? 'inPerson' : input.meetupType) === row.meetup_type;
}

function activeDetails(row: Invitation, member: Member) {
  const isOrganizer = row.organizer_id === member.id;
  return {
    id: row.id,
    status: 'active' as const,
    title: row.title,
    location: row.location,
    locationAddress: row.location_address,
    meetupType: row.meetup_type,
    startsAt: row.starts_at,
    expiresAt: row.expires_at,
    organizer: { id: row.organizer_id, displayName: row.organizer_name },
    canManage: isOrganizer || Boolean(member.is_admin),
    isOrganizer,
    interested: Boolean(row.interested),
    interestCount: row.interest_count,
  };
}

function archivedDetails(row: Pick<Invitation, 'id' | 'title' | 'starts_at' | 'meetup_type'>) {
  return { id: row.id, status: 'expired' as const, title: row.title, startsAt: row.starts_at, meetupType: row.meetup_type };
}

async function details(db: EntityManager, row: Invitation, member: Member, now: number) {
  const state = status(row, now);
  if (state !== 'active') return { id: row.id, status: state };
  const result = activeDetails(row, member);
  if (!result.isOrganizer) return result;
  const roster = await db.query<{ id: number; displayName: string }[]>(`
    SELECT m.id, m.display_name AS displayName FROM spontaneous_interests r
    JOIN spontaneous_invitations i ON i.id = r.invitation_id
    JOIN members m ON m.id = r.member_id AND m.active = 1 AND m.show_meetup_attendance = 1
    WHERE r.invitation_id = ? AND NOT ${blockedPair('m.id', 'i.organizer_id')}
    ORDER BY m.display_name COLLATE NOCASE, m.id
  `, [row.id]);
  return { ...result, roster };
}

const alerts = {
  invitation: ['New quick invite', 'Open Meetups to see a new invitation.'],
  rsvp: ['Quick invite interest updated', 'Open your invitation to see the latest interest.'],
  confirmed: ['Quick invite canceled', 'An invitation you were interested in was canceled.'],
  update: ['Quick invite updated', 'Open Meetups to see the updated invitation.'],
} as const;

function notify(db: EntityManager, memberId: number, kind: keyof typeof alerts, invitationId: number, actorId: number, expiresAt?: number) {
  const [title, body] = alerts[kind];
  const category: NotificationCategory = kind === 'update' ? 'confirmed' : kind;
  return queueNotification(db, memberId, category, {
    title, body, url: `/meetups/anyone-free/${invitationId}`,
    tag: `${kind === 'update' ? quickInviteUpdateTag : 'spontaneous-'}${invitationId}`,
  }, undefined, null, { actorId, spontaneousId: invitationId, expiresAt });
}

@Controller('spontaneous')
export class SpontaneousController {
  constructor(private readonly accounts: Accounts, private readonly chatNotices: ChatNotices) {}

  private async saveWithRoom<T>(request: Request, save: (db: EntityManager, member: Member,
    provision: (startsAt: number) => Promise<{ name: string; url: string }>) => Promise<T>) {
    let pendingRoom: string | undefined;
    try {
      return await this.accounts.asMember(request, (db, member) => save(db, member, async startsAt => {
        const name = randomUUID();
        if (process.env.DAILY_API_KEY?.trim()) pendingRoom = name;
        const { opensAt, closesAt } = virtualMeetupWindow(startsAt, quickInviteCallDurationMinutes);
        // shortcut: holds the SQLite queue for one bounded Daily request, split if it causes contention.
        return { name, url: await createDailyRoom(name, opensAt, closesAt) };
      }), { transaction: true });
    } catch (error) {
      if (pendingRoom) await deleteDailyRooms([{ daily_room_name: pendingRoom }]);
      throw error;
    }
  }

  @Get()
  list(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const rows = await db.query<Invitation[]>(invitations(
        'AND i.canceled_at IS NULL AND i.expires_at > ? ORDER BY i.starts_at, i.id'), [member.id, Date.now()]);
      return rows.map(row => activeDetails(row, member));
    });
  }

  @Get('history')
  history(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const rows = await db.query<Pick<Invitation, 'id' | 'title' | 'starts_at' | 'meetup_type'>[]>(`
        WITH viewer(id) AS (VALUES (?))
        SELECT i.id, i.title, i.starts_at, i.meetup_type
        ${visibleInvitations} AND i.canceled_at IS NULL AND i.expires_at <= ?
        ORDER BY i.starts_at DESC, i.id DESC
      `, [member.id, Date.now()]);
      return rows.map(archivedDetails);
    });
  }

  @Post('cards')
  @HttpCode(200)
  cards(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const { ids: values } = object(raw);
      if (!Array.isArray(values)) throw new BadRequestException('Provide invitation IDs.');
      const ids = values.map(id);
      const rows = await db.query<Invitation[]>(invitations(
        'AND i.id IN (SELECT value FROM json_each(?)) ORDER BY i.starts_at, i.id'), [member.id, JSON.stringify(ids)]);
      const now = Date.now();
      return rows.map(row => {
        const state = status(row, now);
        if (state === 'expired') return archivedDetails(row);
        return state === 'canceled' ? { id: row.id, status: state } : activeDetails(row, member);
      });
    });
  }

  @Post()
  async create(@Req() request: Request, @Body() raw: unknown) {
    const { data, changed } = await this.saveWithRoom(request, async (db, member, provision) => {
      const input = object(raw);
      if (Object.keys(input).some(key => !['clientId', 'title', 'startsAt', 'location', 'locationAddress', 'meetupType'].includes(key))) {
        throw new BadRequestException('Unknown invitation field.');
      }
      const { clientId } = input;
      if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) {
        throw new BadRequestException('Invalid invitation request ID.');
      }
      const now = Date.now();
      const [existing] = await db.query<{ id: number }[]>(
        'SELECT id FROM spontaneous_invitations WHERE organizer_id = ? AND client_id = ?', [member.id, clientId],
      );
      if (existing) return { data: await details(db, await invitation(db, member, existing.id), member, now), changed: false };
      const { title, location, locationAddress, startsAt, meetupType: type } = invitationFields(input);
      requireInvitationWindow(startsAt, now);
      const [created] = await db.query<{ id: number }[]>(`
        INSERT INTO spontaneous_invitations(organizer_id, client_id, title, location, location_address, starts_at, created_at, meetup_type)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM spontaneous_invitations WHERE organizer_id = ? AND canceled_at IS NULL AND expires_at > ?
        ) RETURNING id
      `, [member.id, clientId, title, location, locationAddress, startsAt, now, type, member.id, now]);
      if (!created) throw new ConflictException('Cancel your active invitation before posting another.');
      if (type === 'virtual') {
        const { name, url } = await provision(startsAt);
        await db.query('UPDATE spontaneous_invitations SET daily_room_name = ?, daily_room_url = ? WHERE id = ?',
          [name, url, created.id]);
      }
      const row = await invitation(db, member, created.id);
      const recipients = await db.query<{ id: number }[]>(`
        SELECT DISTINCT p.member_id AS id FROM push_subscriptions p
        JOIN members m ON m.id = p.member_id AND m.active = 1
        WHERE p.member_id <> ? AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = 'invitation')
      `, [member.id]);
      for (const recipient of recipients) await notify(db, recipient.id, 'invitation', row.id, member.id, row.expires_at);
      return { data: await details(db, row, member, now), changed: true };
    });
    if (changed) await this.chatNotices.publishQuickInvitesChange();
    return data;
  }

  @Get(':id')
  get(@Req() request: Request, @Param('id') value: string) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const row = await invitation(db, member, id(value));
      const now = Date.now();
      return status(row, now) === 'expired' ? archivedDetails(row) : details(db, row, member, now);
    });
  }

  @Patch(':id')
  async edit(@Req() request: Request, @Param('id') value: string, @Body() raw: unknown) {
    const { data, changed, retiredRoom } = await this.saveWithRoom(request, async (db, member, provision) => {
      const row = await invitation(db, member, id(value));
      if (row.organizer_id !== member.id && !member.is_admin) {
        throw new ForbiddenException('Only the organizer or an administrator can edit this invitation.');
      }
      const now = Date.now();
      if (status(row, now) !== 'active') throw new ConflictException('This invitation is closed.');
      const input = object(raw);
      const fields = ['title', 'startsAt', 'location'];
      const allowed = [...fields, 'locationAddress', 'meetupType'];
      if (Object.keys(input).some(key => key !== 'original' && !allowed.includes(key))) {
        throw new BadRequestException('Unknown invitation field.');
      }
      if (fields.some(field => !(field in input))) throw new BadRequestException('Include the updated invitation details.');
      const original = object(input.original);
      if (Object.keys(original).some(field => !allowed.includes(field)) || fields.some(field => !(field in original)) ||
        ('locationAddress' in input && !('locationAddress' in original))) {
        throw new BadRequestException('Include the original invitation details.');
      }
      const next = invitationFields(input, row);
      if (matchesInvitation(next, row)) return { data: await details(db, row, member, now), changed: false };
      if (!matchesInvitation(original, row)) throw new ConflictException('This invitation changed. Close and reopen the editor to use the latest details.');

      const { title, startsAt, location, locationAddress, meetupType: type } = next;
      const callChanged = startsAt !== row.starts_at || type !== row.meetup_type;
      if (callChanged) requireInvitationWindow(startsAt, now);
      const room = callChanged && type === 'virtual' ? await provision(startsAt) : null;
      await db.query(`
        UPDATE spontaneous_invitations SET title = ?, starts_at = ?, location = ?, location_address = ?, meetup_type = ?,
          daily_room_name = ?, daily_room_url = ? WHERE id = ?
      `, [title, startsAt, location, locationAddress, type, callChanged ? room?.name ?? null : row.daily_room_name,
        callChanged ? room?.url ?? null : row.daily_room_url, row.id]);
      const updated = await invitation(db, member, row.id);
      await db.query("DELETE FROM push_jobs WHERE spontaneous_id = ? AND category = 'confirmed' AND tag = ?",
        [row.id, `${quickInviteUpdateTag}${row.id}`]);
      if (updated.expires_at < row.expires_at) {
        await db.query('UPDATE push_jobs SET expires_at = ? WHERE spontaneous_id = ? AND expires_at > ?',
          [updated.expires_at, row.id, updated.expires_at]);
      }
      const recipients = await db.query<{ member_id: number }[]>(
        'SELECT member_id FROM spontaneous_interests WHERE invitation_id = ? AND member_id <> ?', [row.id, member.id],
      );
      for (const recipient of recipients) await notify(db, recipient.member_id, 'update', row.id, row.organizer_id, updated.expires_at);
      return { data: await details(db, updated, member, now), changed: true, retiredRoom: callChanged ? row : undefined };
    });
    if (changed) await Promise.all([
      this.chatNotices.publishQuickInvitesChange(), retiredRoom && deleteDailyRooms([retiredRoom]),
    ]);
    return data;
  }

  @Post(':id/join')
  @HttpCode(200)
  async join(@Req() request: Request, @Param('id') value: string) {
    const authorize = () => this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const row = await invitation(db, member, id(value));
      const { daily_room_name: name, daily_room_url: url } = row;
      if (row.meetup_type !== 'virtual' || row.canceled_at !== null || !name || !url) {
        throw new ConflictException('This invitation does not have an available video call.');
      }
      const { opensAt, closesAt } = virtualMeetupWindow(row.starts_at, quickInviteCallDurationMinutes);
      const now = Date.now();
      if (now < opensAt) throw new ConflictException('The video call opens 15 minutes before the invitation starts.');
      if (now >= closesAt) throw new ConflictException('The video call has ended.');
      return { name, url, member, isOwner: member.id === row.organizer_id,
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

  @Put(':id/interest')
  interest(@Req() request: Request, @Param('id') value: string) {
    return this.changeInterest(request, value, true);
  }

  @Delete(':id/interest')
  withdraw(@Req() request: Request, @Param('id') value: string) {
    return this.changeInterest(request, value, false);
  }

  private changeInterest(request: Request, value: string, interested: boolean) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const row = await invitation(db, member, id(value));
      const now = Date.now();
      if (status(row, now) !== 'active') throw new ConflictException('This invitation is closed.');
      if (row.organizer_id === member.id) throw new ForbiddenException('You organized this invitation.');
      const changed = await db.query<{ member_id: number }[]>(interested
        ? 'INSERT INTO spontaneous_interests VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING member_id'
        : 'DELETE FROM spontaneous_interests WHERE invitation_id = ? AND member_id = ? RETURNING member_id',
      [row.id, member.id]);
      if (changed.length) await notify(db, row.organizer_id, 'rsvp', row.id, member.id, row.expires_at);
      return details(db, await invitation(db, member, row.id), member, now);
    }, { transaction: true });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Req() request: Request, @Param('id') value: string) {
    const { data, changed, row } = await this.accounts.asMember(request, async (db, member) => {
      const row = await invitation(db, member, id(value));
      if (row.organizer_id !== member.id && !member.is_admin) {
        throw new ForbiddenException('Only the organizer or an administrator can cancel this invitation.');
      }
      const now = Date.now();
      const changed = status(row, now) === 'active';
      if (changed) {
        await db.query(`
          UPDATE spontaneous_invitations SET canceled_at = ?, daily_room_name = NULL, daily_room_url = NULL WHERE id = ?
        `, [now, row.id]);
        await db.query('DELETE FROM push_jobs WHERE spontaneous_id = ?', [row.id]);
        const recipients = await db.query<{ member_id: number }[]>(
          'SELECT member_id FROM spontaneous_interests WHERE invitation_id = ?', [row.id],
        );
        for (const recipient of recipients) await notify(db, recipient.member_id, 'confirmed', row.id, row.organizer_id);
        row.canceled_at = now;
      }
      return { data: await details(db, row, member, now), changed, row };
    }, { transaction: true });
    if (changed) await Promise.all([this.chatNotices.publishQuickInvitesChange(), deleteDailyRooms([row])]);
    return data;
  }
}
