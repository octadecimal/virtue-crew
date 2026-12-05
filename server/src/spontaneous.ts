import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, HttpCode,
  NotFoundException, Param, Patch, Post, Put, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { Accounts, type Member } from './auth';
import { ChatNotices, requireCurrentMember } from './chat';
import { id, object, trimmed } from './input';
import { blockedPair } from './member-boundaries';
import { queueNotification, quickInviteUpdateTag, type NotificationCategory } from './notifications';
import { day } from './schedule';

interface Invitation {
  id: number;
  organizer_id: number;
  organizer_name: string;
  title: string;
  location: string | null;
  starts_at: number;
  canceled_at: number | null;
  interested: number;
  interest_count: number;
}

function invitations(activeOnly: boolean, byId: boolean) {
  return `
    WITH viewer(id) AS (VALUES (?))
    SELECT i.*, organizer.display_name AS organizer_name,
      EXISTS (SELECT 1 FROM spontaneous_interests r WHERE r.invitation_id = i.id AND r.member_id = viewer.id) AS interested,
      (SELECT COUNT(*) FROM spontaneous_interests r JOIN members m ON m.id = r.member_id AND m.active = 1
        WHERE r.invitation_id = i.id AND NOT ${blockedPair('m.id', 'i.organizer_id')}
          AND NOT ${blockedPair('m.id', 'viewer.id')}) AS interest_count
    FROM spontaneous_invitations i JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
    CROSS JOIN viewer
    WHERE NOT ${blockedPair('i.organizer_id', 'viewer.id')}
      ${activeOnly ? 'AND i.canceled_at IS NULL AND i.starts_at > ?' : ''}
      ${byId ? 'AND i.id = ?' : 'ORDER BY i.starts_at, i.id'}
  `;
}

async function invitation(db: EntityManager, member: Member, invitationId: number) {
  const [row] = await db.query<Invitation[]>(invitations(false, true), [member.id, invitationId]);
  if (!row) throw new NotFoundException('Invitation unavailable.');
  return row;
}

function status(row: Invitation, now: number): 'active' | 'canceled' | 'expired' {
  return row.canceled_at !== null ? 'canceled' : row.starts_at <= now ? 'expired' : 'active';
}

function invitationFields(input: Record<string, unknown>) {
  const title = trimmed(input.title, 'Invitation', 120);
  const location = input.location == null ? null : trimmed(input.location, 'Location', 120, 0) || null;
  const { startsAt } = input;
  if (typeof startsAt !== 'number' || !Number.isSafeInteger(startsAt)) {
    throw new BadRequestException('Choose a start time in the next 24 hours.');
  }
  return { title, location, startsAt };
}

function requireInvitationWindow(startsAt: number, now: number) {
  if (startsAt <= now || startsAt > now + day) throw new BadRequestException('Choose a start time in the next 24 hours.');
}

function matchesInvitation(input: Record<string, unknown>, row: Invitation) {
  return input.title === row.title && input.location === row.location && input.startsAt === row.starts_at;
}

function activeDetails(row: Invitation, member: Member) {
  const isOrganizer = row.organizer_id === member.id;
  return {
    id: row.id,
    status: 'active' as const,
    title: row.title,
    location: row.location,
    startsAt: row.starts_at,
    organizer: { id: row.organizer_id, displayName: row.organizer_name },
    canManage: isOrganizer || Boolean(member.is_admin),
    isOrganizer,
    interested: Boolean(row.interested),
    interestCount: row.interest_count,
  };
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

  @Get()
  list(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      requireCurrentMember(request, member.id);
      const rows = await db.query<Invitation[]>(invitations(true, false), [member.id, Date.now()]);
      return rows.map(row => activeDetails(row, member));
    });
  }

  @Post()
  async create(@Req() request: Request, @Body() raw: unknown) {
    const { data, changed } = await this.accounts.asMember(request, async (db, member) => {
      const input = object(raw);
      if (Object.keys(input).some(key => !['clientId', 'title', 'startsAt', 'location'].includes(key))) {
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
      const { title, location, startsAt } = invitationFields(input);
      requireInvitationWindow(startsAt, now);
      const [created] = await db.query<{ id: number }[]>(`
        INSERT INTO spontaneous_invitations(organizer_id, client_id, title, location, starts_at, created_at)
        SELECT ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (
          SELECT 1 FROM spontaneous_invitations WHERE organizer_id = ? AND canceled_at IS NULL AND starts_at > ?
        ) RETURNING id
      `, [member.id, clientId, title, location, startsAt, now, member.id, now]);
      if (!created) throw new ConflictException('Cancel your active invitation before posting another.');
      const recipients = await db.query<{ id: number }[]>(`
        SELECT DISTINCT p.member_id AS id FROM push_subscriptions p
        JOIN members m ON m.id = p.member_id AND m.active = 1
        WHERE p.member_id <> ? AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = 'invitation')
      `, [member.id]);
      for (const recipient of recipients) await notify(db, recipient.id, 'invitation', created.id, member.id, startsAt);
      return { data: await details(db, await invitation(db, member, created.id), member, now), changed: true };
    }, { transaction: true });
    if (changed) await this.chatNotices.publishQuickInvitesChange();
    return data;
  }

  @Get(':id')
  get(@Req() request: Request, @Param('id') value: string) {
    return this.accounts.asMember(request, async (db, member) =>
      details(db, await invitation(db, member, id(value)), member, Date.now()));
  }

  @Patch(':id')
  async edit(@Req() request: Request, @Param('id') value: string, @Body() raw: unknown) {
    const { data, changed } = await this.accounts.asMember(request, async (db, member) => {
      const row = await invitation(db, member, id(value));
      if (row.organizer_id !== member.id && !member.is_admin) {
        throw new ForbiddenException('Only the organizer or an administrator can edit this invitation.');
      }
      const now = Date.now();
      if (status(row, now) !== 'active') throw new ConflictException('This invitation is closed.');
      const input = object(raw);
      const fields = ['title', 'startsAt', 'location'];
      if (Object.keys(input).some(key => key !== 'original' && !fields.includes(key))) {
        throw new BadRequestException('Unknown invitation field.');
      }
      if (fields.some(field => !(field in input))) throw new BadRequestException('Include the updated invitation details.');
      const original = object(input.original);
      if (Object.keys(original).length !== fields.length || fields.some(field => !(field in original))) {
        throw new BadRequestException('Include the original invitation details.');
      }
      const next = invitationFields(input);
      if (matchesInvitation(next, row)) return { data: await details(db, row, member, now), changed: false };
      if (!matchesInvitation(original, row)) throw new ConflictException('This invitation changed. Close and reopen the editor to use the latest details.');

      const { title, startsAt, location } = next;
      requireInvitationWindow(startsAt, now);
      await db.query('UPDATE spontaneous_invitations SET title = ?, starts_at = ?, location = ? WHERE id = ?',
        [title, startsAt, location, row.id]);
      await db.query("DELETE FROM push_jobs WHERE spontaneous_id = ? AND category = 'confirmed' AND tag = ?",
        [row.id, `${quickInviteUpdateTag}${row.id}`]);
      if (startsAt < row.starts_at) {
        await db.query('UPDATE push_jobs SET expires_at = ? WHERE spontaneous_id = ? AND expires_at > ?',
          [startsAt, row.id, startsAt]);
      }
      const recipients = await db.query<{ member_id: number }[]>(
        'SELECT member_id FROM spontaneous_interests WHERE invitation_id = ? AND member_id <> ?', [row.id, member.id],
      );
      for (const recipient of recipients) await notify(db, recipient.member_id, 'update', row.id, row.organizer_id, startsAt);
      return { data: await details(db, { ...row, title, location, starts_at: startsAt }, member, now), changed: true };
    }, { transaction: true });
    if (changed) await this.chatNotices.publishQuickInvitesChange();
    return data;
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
      if (changed.length) await notify(db, row.organizer_id, 'rsvp', row.id, member.id, row.starts_at);
      return details(db, await invitation(db, member, row.id), member, now);
    }, { transaction: true });
  }

  @Post(':id/cancel')
  @HttpCode(200)
  async cancel(@Req() request: Request, @Param('id') value: string) {
    const { data, changed } = await this.accounts.asMember(request, async (db, member) => {
      const row = await invitation(db, member, id(value));
      if (row.organizer_id !== member.id && !member.is_admin) {
        throw new ForbiddenException('Only the organizer or an administrator can cancel this invitation.');
      }
      const now = Date.now();
      const changed = status(row, now) === 'active';
      if (changed) {
        await db.query('UPDATE spontaneous_invitations SET canceled_at = ? WHERE id = ?', [now, row.id]);
        await db.query('DELETE FROM push_jobs WHERE spontaneous_id = ?', [row.id]);
        const recipients = await db.query<{ member_id: number }[]>(
          'SELECT member_id FROM spontaneous_interests WHERE invitation_id = ?', [row.id],
        );
        for (const recipient of recipients) await notify(db, recipient.member_id, 'confirmed', row.id, row.organizer_id);
        row.canceled_at = now;
      }
      return { data: await details(db, row, member, now), changed };
    }, { transaction: true });
    if (changed) await this.chatNotices.publishQuickInvitesChange();
    return data;
  }
}
