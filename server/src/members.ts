import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException,
  Get, HttpCode, NotFoundException, Param, Patch, Post, Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { Accounts, type LinkKind, type Member } from './auth';
import { newToken, tokenHash } from './credentials';
import { flag, id, object, trimmed } from './input';

const areaNames = ['Northwest', 'Southwest', 'Eastside', 'Henderson'];
const profileFields = ['displayName', 'phone', 'sharePhone', 'shareChat', 'areas'];
const linkLifetime = 24 * 60 * 60 * 1000;

function profile(member: Member) {
  return {
    id: member.id,
    username: member.username,
    displayName: member.display_name,
    phone: member.phone,
    sharePhone: Boolean(member.share_phone),
    shareChat: Boolean(member.share_chat),
    areas: JSON.parse(member.areas) as string[],
    isAdmin: Boolean(member.is_admin),
  };
}

function adminMember(member: Member) {
  return {
    id: member.id,
    username: member.username,
    displayName: member.display_name,
    isAdmin: Boolean(member.is_admin),
    active: Boolean(member.active),
  };
}

function phoneNumber(value: unknown) {
  const phone = trimmed(value, 'Phone number', 40, 0).replace(/[ ()-]/g, '');
  if (phone && !/^\+[1-9]\d{6,14}$/.test(phone)) {
    throw new BadRequestException('Use a country code and phone number, for example +1 415 555 0106.');
  }
  return phone;
}

function memberAreas(value: unknown) {
  if (!Array.isArray(value) || value.length > areaNames.length ||
      value.some(area => typeof area !== 'string' || !areaNames.includes(area))) {
    throw new BadRequestException('Choose only the listed meetup areas.');
  }
  return JSON.stringify([...new Set(value)]);
}

@Controller()
export class MemberController {
  constructor(private readonly accounts: Accounts) {}

  @Get('me')
  me(@Req() request: Request) {
    return this.accounts.asMember(request, async (_db, member) => profile(member));
  }

  @Patch('me')
  updateMe(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      if (Object.keys(body).some(field => !profileFields.includes(field))) {
        throw new BadRequestException('Unknown profile field.');
      }
      const display = 'displayName' in body ? trimmed(body.displayName, 'Display name', 80) : member.display_name;
      const phone = 'phone' in body ? phoneNumber(body.phone) : member.phone;
      const sharePhone = 'sharePhone' in body ? Number(flag(body.sharePhone, 'Phone sharing')) : member.share_phone;
      const shareChat = 'shareChat' in body ? Number(flag(body.shareChat, 'Chat sharing')) : member.share_chat;
      const areas = 'areas' in body ? memberAreas(body.areas) : member.areas;
      const [updated] = await db.query<Member[]>(`
        UPDATE members SET display_name = ?, phone = ?, share_phone = ?, share_chat = ?, areas = ?
        WHERE id = ? RETURNING *
      `, [display, phone, sharePhone, shareChat, areas, member.id]);
      return profile(updated);
    });
  }

  @Get('crew')
  crew(@Req() request: Request) {
    return this.accounts.asMember(request, async db => {
      const now = Date.now();
      const rows = await db.query<{
        id: number; displayName: string; phone: string | null; availableToChat: number;
      }[]>(`
        SELECT m.id, m.display_name AS displayName,
          CASE WHEN m.share_phone = 1 THEN NULLIF(m.phone, '') END AS phone,
          m.share_chat = 1 AND EXISTS (
            SELECT 1 FROM availability a WHERE a.member_id = m.id AND a.start <= ? AND a.end > ?
          ) AS availableToChat
        FROM members m WHERE m.active = 1 ORDER BY m.display_name COLLATE NOCASE, m.id
      `, [now, now]);
      return rows.map(row => ({ ...row, availableToChat: Boolean(row.availableToChat) }));
    });
  }
}

interface LinkRecord {
  id: number;
  kind: LinkKind;
  createdBy: string;
  created_at: number;
  expires_at: number;
  used_at: number | null;
  revoked_at: number | null;
  usedBy: string | null;
}

function linkStatus(link: Pick<LinkRecord, 'used_at' | 'revoked_at' | 'expires_at'>, now: number) {
  if (link.used_at !== null) return 'used';
  if (link.revoked_at !== null) return 'revoked';
  if (link.expires_at <= now) return 'expired';
  return 'active';
}

@Controller('admin')
export class AdminController {
  constructor(private readonly accounts: Accounts) {}

  @Get('members')
  members(@Req() request: Request) {
    return this.accounts.asMember(request, async db => {
      const members = await db.query<Member[]>('SELECT * FROM members ORDER BY username COLLATE NOCASE');
      return members.map(adminMember);
    }, { admin: true });
  }

  @Patch('members/:id')
  updateMember(@Req() request: Request, @Param('id') memberId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, actor) => {
      const body = object(raw);
      const [member] = await db.query<Member[]>('SELECT * FROM members WHERE id = ?', [id(memberId)]);
      if (!member) throw new NotFoundException('Member not found.');
      if (Object.keys(body).length !== 1 || !('isAdmin' in body || body.active === false)) {
        throw new BadRequestException('Choose one change for this member.');
      }
      const active = body.active === false ? 0 : member.active;
      const isAdmin = 'isAdmin' in body ? Number(flag(body.isAdmin, 'Administrator status')) : member.is_admin;
      if (actor.id === member.id && (!active || !isAdmin)) {
        throw new ForbiddenException('You cannot deactivate or remove administrator access from your own account.');
      }
      const [updated] = await db.query<Member[]>(
        'UPDATE members SET active = ?, is_admin = ? WHERE id = ? RETURNING *',
        [active, isAdmin, member.id],
      );
      if (!active) {
        await db.query('DELETE FROM sessions WHERE member_id = ?', [member.id]);
        const now = Date.now();
        await db.query(`
          UPDATE access_links SET revoked_at = ?
          WHERE target_id = ? AND expires_at > ? AND used_at IS NULL AND revoked_at IS NULL
        `, [now, member.id, now]);
      }
      return adminMember(updated);
    }, { admin: true, transaction: true });
  }

  @Get('links')
  links(@Req() request: Request) {
    return this.accounts.asMember(request, async db => {
      const links = await db.query<LinkRecord[]>(`
        SELECT l.id, l.kind, l.created_at, l.expires_at, l.used_at, l.revoked_at,
          creator.display_name AS createdBy, claimant.display_name AS usedBy
        FROM access_links l JOIN members creator ON creator.id = l.created_by
        LEFT JOIN members claimant ON claimant.id = l.used_by
        ORDER BY l.created_at DESC, l.id DESC
      `);
      const now = Date.now();
      return links.map(link => ({
        id: link.id,
        kind: link.kind,
        createdBy: link.createdBy,
        createdAt: new Date(link.created_at).toISOString(),
        expiresAt: new Date(link.expires_at).toISOString(),
        status: linkStatus(link, now),
        usedBy: link.usedBy,
      }));
    }, { admin: true });
  }

  @Post('links')
  createLink(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, creator) => {
      const body = object(raw);
      if (body.kind !== 'invite' && body.kind !== 'reset') throw new BadRequestException('Invalid link type.');
      let targetId = null;
      if (body.kind === 'reset') {
        targetId = id(body.memberId);
        const [target] = await db.query<{ id: number }[]>('SELECT id FROM members WHERE id = ? AND active = 1', [targetId]);
        if (!target) throw new NotFoundException('Active member not found.');
      }
      const token = newToken();
      const now = Date.now();
      if (targetId !== null) {
        await db.query(`
          UPDATE access_links SET revoked_at = ?
          WHERE target_id = ? AND expires_at > ? AND used_at IS NULL AND revoked_at IS NULL
        `, [now, targetId, now]);
      }
      await db.query(`
        INSERT INTO access_links(token_hash, kind, target_id, created_by, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `, [tokenHash(token), body.kind, targetId, creator.id, now, now + linkLifetime]);
      return { token };
    }, { admin: true, transaction: true });
  }

  @Delete('links/:id')
  @HttpCode(204)
  revokeLink(@Req() request: Request, @Param('id') linkId: string) {
    return this.accounts.asMember(request, async db => {
      const [link] = await db.query<LinkRecord[]>('SELECT * FROM access_links WHERE id = ?', [id(linkId)]);
      if (!link) throw new NotFoundException('Link not found.');
      const now = Date.now();
      const status = linkStatus(link, now);
      if (status === 'revoked') return;
      if (status !== 'active') throw new ConflictException('Only active links can be revoked.');
      await db.query('UPDATE access_links SET revoked_at = ? WHERE id = ?', [now, link.id]);
    }, { admin: true });
  }
}
