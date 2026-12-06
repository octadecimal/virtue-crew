import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, HttpException, Injectable,
  NotFoundException, Param, Post, Req, Res, UnauthorizedException,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { IncomingMessage } from 'node:http';
import type { EntityManager } from 'typeorm';
import { recordActivity } from './admin-activity';
import { settleConnectionReminders } from './connection-reminders';
import { hashPassword, newToken, tokenHash, tokenPattern, verifyPassword } from './credentials';
import { deleteDailyRooms } from './daily';
import { Database } from './database';
import { databaseScenarios, removeSeededData } from './database-scenarios';
import { requireAvailableDisplayName } from './display-names';
import { displayName, object, password, username } from './input';
import { assignMentionHandle } from './mention-handles';
import { isRootUsername, provisionRootAdmin, rootUsername } from './root-admin';
import { minute, optionalTimeZone, parseTimeZone } from './schedule';
import { currentTermsVersion } from './terms-version';

export const cookieName = 'virtue_session';
const sessionLifetime = 30 * 24 * 60 * 60 * 1000;
const loginInterval = 15 * 60 * 1000;
const loginLimit = 15;

export type ContactAudience = 'everyone' | 'selected' | 'onlyMe';

export interface Member {
  id: number;
  username: string;
  password_hash: string;
  display_name: string;
  mention_handle: string | null;
  phone: string;
  email: string;
  about_me: string;
  phone_audience: ContactAudience;
  email_audience: ContactAudience;
  share_chat: number;
  show_meetup_attendance: number;
  sobriety_date: string | null;
  show_sobriety_date: number;
  celebrate_sobriety_milestones: number;
  areas: string;
  has_edited_profile: number;
  setup_step: number;
  setup_at_crew_code: number;
  setup_required: number;
  setup_on_next_open: number;
  setup_name_pending: number;
  setup_skipped_free_time: number;
  weekly_availability: string;
  home_time_zone: string | null;
  chat_read_baseline: number;
  is_admin: number;
  active: number;
  last_login_at: number | null;
  last_active_at: number | null;
  accepted_terms_version: string | null;
  terms_accepted_at: number | null;
  root_credential_id: string | null;
  seed_fields: string;
  seed_weekly_rules: string;
}

export type LinkKind = 'invite' | 'reset';
interface ActiveLink {
  id: number;
  kind: LinkKind;
  target_id: number | null;
}

export function sessionHash(request: Pick<IncomingMessage, 'headers'>) {
  const parts = request.headers.cookie?.split(';') ?? [];
  const token = parts.find(part => part.trimStart().startsWith(cookieName + '='))?.trim().slice(cookieName.length + 1);
  return token && tokenPattern.test(token) ? tokenHash(token) : null;
}

async function activeLink(db: EntityManager, hash: string, kind?: LinkKind) {
  const [link] = await db.query<ActiveLink[]>(`
    SELECT l.id, l.kind, l.target_id
    FROM access_links l LEFT JOIN members m ON m.id = l.target_id
    WHERE l.token_hash = ? AND l.expires_at > ? AND l.used_at IS NULL AND l.revoked_at IS NULL
      AND (l.kind = 'invite' OR (m.active = 1 AND m.username <> ?))
  `, [hash, Date.now(), rootUsername]);
  if (!link || (kind && link.kind !== kind)) throw new NotFoundException('This link is invalid or no longer available.');
  return link;
}

function linkHash(token: unknown) {
  if (typeof token !== 'string' || !tokenPattern.test(token)) {
    throw new NotFoundException('This link is invalid or no longer available.');
  }
  return tokenHash(token);
}

async function insertMember(db: EntityManager, login: string, hash: string, display: string,
  setupNamePending = false, actorId?: number, homeTimeZone: string | null = null) {
  const [member] = await db.query<{ id: number }[]>(`
    INSERT INTO members(username, password_hash, display_name, setup_step, setup_required, setup_name_pending,
      phone_audience, share_phone, email_audience, share_email, share_chat, home_time_zone)
    VALUES (?, ?, ?, 1, 1, ?, 'onlyMe', 0, 'onlyMe', 0, 0, ?) ON CONFLICT(username) DO NOTHING RETURNING id
  `, [login, hash, display, Number(setupNamePending), homeTimeZone]);
  if (!member) throw new ConflictException('That username is already in use.');
  if (!setupNamePending) {
    await requireAvailableDisplayName(db, display, member.id);
    await assignMentionHandle(db, member.id, display);
  }
  await recordActivity(db, { type: 'registered', accountId: member.id, actorId, displayName: display });
  return member.id;
}

async function issueSession(db: EntityManager, request: Request, memberId: number, deviceTimeZone?: unknown) {
  const token = newToken();
  const now = Date.now();
  const initialTimeZone = deviceTimeZone === undefined ? null : parseTimeZone(deviceTimeZone);
  await db.query('DELETE FROM sessions WHERE expires_at <= ? OR token_hash = ?', [now, sessionHash(request)]);
  await db.query('UPDATE members SET last_login_at = ?, last_active_at = ?, home_time_zone = COALESCE(home_time_zone, ?) WHERE id = ?',
    [now, now, initialTimeZone, memberId]);
  await db.query('INSERT INTO sessions(token_hash, member_id, expires_at) VALUES (?, ?, ?)',
    [tokenHash(token), memberId, now + sessionLifetime]);
  return token;
}

export function cookieOptions(request: Request) {
  return { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: request.secure };
}

@Injectable()
export class Accounts {
  private readonly loginAttempts = new Map<string, { attempts: number; expires: number }>();
  private sweepAt = 0;
  private activeHashes = 0;

  constructor(private readonly database: Database) {}

  asMember<T>(
    request: Pick<IncomingMessage, 'headers'>,
    operation: (db: EntityManager, member: Member) => Promise<T>,
    options: { admin?: boolean; root?: boolean; transaction?: boolean; allowUnaccepted?: boolean } = {},
  ) {
    const run = async (db: EntityManager) => {
      const [member] = await db.query<Member[]>(`
        SELECT m.* FROM members m JOIN sessions s ON s.member_id = m.id
        WHERE s.token_hash = ? AND s.expires_at > ? AND m.active = 1
          AND (m.username <> ? OR m.root_credential_id = ?)
      `, [sessionHash(request), Date.now(), rootUsername, this.database.rootCredential?.id ?? null]);
      if (!member) throw new UnauthorizedException('Sign in to continue.');
      if (!options.allowUnaccepted && member.accepted_terms_version !== currentTermsVersion) {
        throw new ForbiddenException('Accept the current terms of service to continue.');
      }
      if ((options.admin || options.root) && !member.is_admin) {
        throw new ForbiddenException('Administrator access is required.');
      }
      if (options.root) this.requireRoot(member);
      return operation(db, member);
    };
    return this.database.run(db => options.transaction ? db.transaction(run) : run(db));
  }

  private limitLogin(ip: string) {
    const now = Date.now();
    if (this.sweepAt <= now) {
      for (const [key, attempt] of this.loginAttempts) {
        if (attempt.expires <= now) this.loginAttempts.delete(key);
      }
      this.sweepAt = now + loginInterval;
    }
    let attempt = this.loginAttempts.get(ip);
    if (!attempt || attempt.expires <= now) {
      if (!attempt && this.loginAttempts.size >= 10_000) throw new HttpException('Try again later.', 429);
      attempt = { attempts: 0, expires: now + loginInterval };
      this.loginAttempts.set(ip, attempt);
    }
    if (attempt.attempts >= loginLimit) throw new HttpException('Too many sign-in attempts. Try again later.', 429);
    attempt.attempts++;
  }

  private async passwordWork<T>(work: () => Promise<T>) {
    if (this.activeHashes >= 4) throw new HttpException('Too many requests. Try again shortly.', 429);
    this.activeHashes++;
    try {
      return await work();
    } finally {
      this.activeHashes--;
    }
  }

  async login(request: Request, login: string, secret: string, deviceTimeZone: unknown) {
    this.limitLogin(request.ip ?? request.socket.remoteAddress ?? 'unknown');
    const root = isRootUsername(login) ? this.database.rootCredential : undefined;
    const [candidate] = await this.database.run(db => db.query<Member[]>(`
      SELECT * FROM members WHERE username = ? AND active = 1
        AND (username <> ? OR root_credential_id = ?)
    `, [login, rootUsername, root?.id ?? null]));
    const valid = await this.passwordWork(() => verifyPassword(secret, root?.hash ?? candidate?.password_hash));
    if (!candidate || !valid) throw new UnauthorizedException('Username or password is incorrect.');
    return this.database.run(db => db.transaction(async tx => {
      const [current] = await tx.query<Member[]>(
        'SELECT * FROM members WHERE id = ? AND username = ? AND password_hash = ? AND active = 1 AND root_credential_id IS ?',
        [candidate.id, login, candidate.password_hash, candidate.root_credential_id],
      );
      if (!current) throw new UnauthorizedException('Username or password is incorrect.');
      return issueSession(tx, request, current.id, current.home_time_zone === null ? deviceTimeZone : undefined);
    }));
  }

  async createMember(request: Request, raw: unknown) {
    await this.asMember(request, async () => undefined, { admin: true });
    const body = object(raw);
    if (Object.keys(body).some(field => !['username', 'password', 'displayName'].includes(field))) {
      throw new BadRequestException('Unknown member field.');
    }
    const login = username(body.username);
    if (isRootUsername(login)) throw new ConflictException('That username is reserved.');
    const secret = password(body.password);
    const display = displayName(body.displayName);
    const hash = await this.passwordWork(() => hashPassword(secret));
    await this.asMember(request, (db, actor) => insertMember(db, login, hash, display, false, actor.id),
      { admin: true, transaction: true });
    return { username: login };
  }

  private requireRoot(member: Member) {
    const credential = this.database.rootCredential;
    if (!credential || !isRootUsername(member.username) || member.root_credential_id !== credential.id) {
      throw new ForbiddenException('Only the configured root admin can perform this action.');
    }
    return credential;
  }

  private asRoot(request: Request) {
    return this.asMember(request, async (_db, candidate) =>
      ({ candidate, credential: this.requireRoot(candidate) }), { admin: true });
  }

  async listDatabaseScenarios(request: Request) {
    await this.asRoot(request);
    return databaseScenarios().map(({ id, title, requiresDemoPassword }) => ({ id, title, requiresDemoPassword }));
  }

  async verifyDatabasePassword(request: Request, raw: unknown, hash: string) {
    const currentPassword = password(raw, 1);
    this.limitLogin(request.ip ?? request.socket.remoteAddress ?? 'unknown');
    const valid = await this.passwordWork(() => verifyPassword(currentPassword, hash));
    if (!valid) throw new ForbiddenException('Current password is incorrect.');
  }

  private databaseTransaction<T>(
    request: Request, authorization: Awaited<ReturnType<Accounts['asRoot']>>,
    operation: (db: EntityManager, member: Member) => Promise<T>,
  ) {
    const { candidate, credential } = authorization;
    return this.asMember(request, async (db, member) => {
      if (member.id !== candidate.id || !isRootUsername(member.username) || member.root_credential_id !== credential.id) {
        throw new ForbiddenException('Your account changed. Try again.');
      }
      return operation(db, member);
    }, { admin: true, transaction: true });
  }

  async removeSeededData(request: Request, raw: unknown) {
    const authorization = await this.asRoot(request);
    const body = object(raw);
    if (Object.keys(body).some(field => field !== 'currentPassword')) {
      throw new BadRequestException('Unknown cleanup field.');
    }
    await this.verifyDatabasePassword(request, body.currentPassword, authorization.credential.hash);
    return this.databaseTransaction(request, authorization, removeSeededData);
  }

  async resetDatabase(request: Request, raw: unknown) {
    const authorization = await this.asRoot(request);
    const { credential } = authorization;
    const body = object(raw);
    const scenario = databaseScenarios().find(({ id }) => id === body.scenario);
    const fields = ['currentPassword', 'scenario'];
    if (scenario?.requiresDemoPassword) fields.push('demoPassword');
    if (Object.keys(body).some(field => !fields.includes(field))) {
      throw new BadRequestException('Unknown reset field.');
    }
    if (body.scenario !== undefined && !scenario) throw new BadRequestException('Unknown or unavailable database scenario.');
    await this.verifyDatabasePassword(request, body.currentPassword, credential.hash);
    const seed = scenario && await this.passwordWork(async () => {
      const demoPassword = scenario.requiresDemoPassword ? password(body.demoPassword) : 'test';
      if (scenario.requiresDemoPassword && await verifyPassword(demoPassword, credential.hash)) {
        throw new BadRequestException('Choose a demo password different from your current password.');
      }
      return scenario.prepare(demoPassword);
    });
    const rooms = await this.databaseTransaction(request, authorization, async (db, member) => {
      const rooms = await db.query<{ daily_room_name: string }[]>(`
        SELECT daily_room_name FROM meetups WHERE daily_room_name IS NOT NULL
        UNION ALL
        SELECT daily_room_name FROM spontaneous_invitations WHERE daily_room_name IS NOT NULL AND expires_at > ?
      `, [Date.now()]);
      for (const table of ['push_jobs', 'member_blocks', 'chat_mutes', 'announcement_mutes', 'message_reports',
        'member_availability', 'member_availability_exceptions', 'activity_ideas', 'home_meetup_changes', 'meetups', 'meetup_series', 'spontaneous_invitations',
        'chat_messages', 'chat_daily_tips', 'chat_read_cursors', 'announcement_read_cursors',
        'access_links', 'sessions', 'admin_activity', 'member_reminders']) {
        await db.query(`DELETE FROM ${table}`);
      }
      if (seed) {
        await db.query('DELETE FROM members WHERE id <> ?', [member.id]);
        await db.query("UPDATE members SET weekly_availability = '[]', chat_read_baseline = 0 WHERE id = ?", [member.id]);
        await seed(db);
      } else {
        await db.query('DELETE FROM members');
        await provisionRootAdmin(db, credential.id);
      }
      return rooms;
    });
    await deleteDailyRooms(rooms);
  }

  async logout(request: Request) {
    await this.database.run(db => db.query('DELETE FROM sessions WHERE token_hash = ?', [sessionHash(request)]));
  }

  async inspectLink(token: string) {
    const hash = linkHash(token);
    const link = await this.database.run(db => activeLink(db, hash));
    return { kind: link.kind };
  }

  async claimLink(request: Request, token: unknown, secret: string,
    registration?: { username: string; homeTimeZone: string | null }, deviceTimeZone?: unknown) {
    const hash = linkHash(token);
    const kind = registration ? 'invite' : 'reset';
    await this.database.run(db => activeLink(db, hash, kind));
    if (registration && isRootUsername(registration.username)) throw new ConflictException('That username is reserved.');
    const passwordHash = await this.passwordWork(() => hashPassword(secret));

    return this.database.run(db => db.transaction(async tx => {
      const link = await activeLink(tx, hash, kind);
      let memberId: number;
      if (registration) {
        memberId = await insertMember(tx, registration.username, passwordHash, 'Crew member', true, undefined, registration.homeTimeZone);
        await tx.query('UPDATE members SET accepted_terms_version = ?, terms_accepted_at = ? WHERE id = ?',
          [currentTermsVersion, Date.now(), memberId]);
      } else {
        memberId = link.target_id!;
        await tx.query('UPDATE members SET password_hash = ?, seed_password = 0 WHERE id = ?', [passwordHash, memberId]);
        await tx.query('DELETE FROM sessions WHERE member_id = ?', [memberId]);
      }
      await tx.query('UPDATE access_links SET used_at = ?, used_by = ? WHERE id = ?', [Date.now(), memberId, link.id]);
      return issueSession(tx, request, memberId, deviceTimeZone);
    }));
  }
}

@Controller()
export class AuthController {
  constructor(private readonly accounts: Accounts) {}

  @Post('auth/login')
  @HttpCode(204)
  async login(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() raw: unknown) {
    const body = object(raw);
    const token = await this.accounts.login(request, username(body.username), password(body.password, 1), body.deviceTimeZone);
    response.cookie(cookieName, token, { ...cookieOptions(request), maxAge: sessionLifetime });
  }

  @Get('admin/database/scenarios')
  databaseScenarios(@Req() request: Request) {
    return this.accounts.listDatabaseScenarios(request);
  }

  @Post('admin/database/reset')
  @HttpCode(204)
  async resetDatabase(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() raw: unknown) {
    await this.accounts.resetDatabase(request, raw);
    response.clearCookie(cookieName, cookieOptions(request));
  }

  @Post('auth/logout')
  @HttpCode(204)
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.accounts.logout(request);
    response.clearCookie(cookieName, cookieOptions(request));
  }

  @Post('auth/activity')
  @HttpCode(204)
  markActive(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      if (request.get('x-activity-member-id') !== String(member.id)) {
        throw new ConflictException('Your signed-in account changed.');
      }
      const timeZone = optionalTimeZone(request.get('x-notification-time-zone'));
      const now = Date.now();
      await db.query(`UPDATE members SET last_active_at = ? WHERE id = ?
        AND COALESCE(last_active_at, last_login_at, 0) <= ?`, [now, member.id, now - minute]);
      if (timeZone) {
        const [changed] = await db.query('SELECT id FROM push_subscriptions WHERE session_hash = ? AND time_zone <> ?',
          [sessionHash(request), timeZone]);
        if (changed) await settleConnectionReminders(db, now);
        await db.query('UPDATE push_subscriptions SET time_zone = ? WHERE session_hash = ? AND time_zone <> ?',
          [timeZone, sessionHash(request), timeZone]);
      }
    }, { transaction: true });
  }

  @Get('links/:token')
  inspectLink(@Param('token') token: string) {
    return this.accounts.inspectLink(token);
  }

  @Post('auth/terms')
  @HttpCode(204)
  acceptTerms(@Req() request: Request, @Body() raw: unknown) {
    const body = object(raw);
    if (body.version !== currentTermsVersion || typeof body.memberId !== 'number' || !Number.isSafeInteger(body.memberId) || body.memberId < 1 ||
      Object.keys(body).some(key => key !== 'version' && key !== 'memberId')) {
      throw new BadRequestException('Accept the current terms of service.');
    }
    return this.accounts.asMember(request, async (db, member) => {
      if (member.id !== body.memberId) throw new ConflictException('Your signed-in account changed. Reload and try again.');
      if (member.accepted_terms_version !== currentTermsVersion) {
        await db.query('UPDATE members SET accepted_terms_version = ?, terms_accepted_at = ? WHERE id = ?',
          [currentTermsVersion, Date.now(), member.id]);
      }
    }, { allowUnaccepted: true, transaction: true });
  }

  @Post('auth/register')
  @HttpCode(204)
  async register(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() raw: unknown) {
    const body = object(raw);
    if (body.termsVersion !== currentTermsVersion) throw new BadRequestException('Accept the current terms of service.');
    const token = await this.accounts.claimLink(request, body.token, password(body.password), {
      username: username(body.username),
      homeTimeZone: body.homeTimeZone === undefined ? null : parseTimeZone(body.homeTimeZone),
    });
    response.cookie(cookieName, token, { ...cookieOptions(request), maxAge: sessionLifetime });
  }

  @Post('auth/reset')
  @HttpCode(204)
  async reset(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() raw: unknown) {
    const body = object(raw);
    const token = await this.accounts.claimLink(request, body.token, password(body.password), undefined, body.deviceTimeZone);
    response.cookie(cookieName, token, { ...cookieOptions(request), maxAge: sessionLifetime });
  }
}
