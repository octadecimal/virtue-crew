import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException,
  Get, Header, HttpCode, NotFoundException, Param, Patch, Post, Put, Query, Req, Res, StreamableFile,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import type { EntityManager } from 'typeorm';
import { moderationReason, recordActivity, removalReason, searchActivity } from './admin-activity';
import { currentTermsVersion } from './terms-version';
import { activeAvailability, availableMembers, parseWeekly, parseWindows, partitionWeeklyRules, pruneAvailabilityExceptions } from './availability';
import { Accounts, cookieName, cookieOptions, type ContactAudience, type LinkKind, type Member } from './auth';
import { invalidGoogleProof } from './google-auth';
import { ChatNotices } from './chat';
import { connectionReminders, reminderDueAt, reminderNote, requireReminderMember } from './connection-reminders';
import { newToken, tokenHash } from './credentials';
import { deleteDailyRooms } from './daily';
import { displayNameKey, requireAvailableDisplayName } from './display-names';
import { displayName, flag, id, object, trimmed } from './input';
import { MeetupChanges, removeOrganizedMeetups } from './meetups';
import { invalidateWelcome } from './meetup-welcome';
import { assignMentionHandle } from './mention-handles';
import { activePeer, blockedPair, requireBoundaryOwner, requireOpenPair } from './member-boundaries';
import { getMessageReport, getReportPhoto, listMessageReports, resolveMessageReport } from './message-reports';
import { chatPhotoContentType } from './chat-photo';
import { cancelBlockedNotifications, Notifications } from './notifications';
import { aboutMeMaxLength } from './profile-limits';
import { photoUrl, profilePhoto, storePhoto } from './profile-photo';
import { isRootUsername, rootUsername } from './root-admin';
import { isoWindow, legacyTimeZone, parseTimeZone, type Window } from './schedule';
import { parseSobrietyDate } from './sobriety';

const areaNames = ['Northwest', 'Southwest', 'Eastside', 'Henderson', 'Summerlin', 'Virtual'];
const profileFields = ['displayName', 'phone', 'email', 'sharePhone', 'shareEmail', 'phoneAudience', 'emailAudience',
  'phoneMemberIds', 'emailMemberIds', 'phoneExpectedMemberIds', 'emailExpectedMemberIds',
  'shareChat', 'showMeetupAttendance', 'areas', 'photo', 'aboutMe', 'homeTimeZone', 'setupStep', 'setupAtCrewCode', 'setupSkippedFreeTime',
  'sobrietyDate', 'showSobrietyDate', 'celebrateSobrietyMilestones'];
const inviteLifetime = 7 * 24 * 60 * 60 * 1000;
const resetLifetime = 24 * 60 * 60 * 1000;
const readChangelog = async () => require('./changelog.json');

type ContactField = 'phone' | 'email';
type ReminderKind = 'schedule' | 'notifications' | 'sobriety';
const contactFields = ['phone', 'email'] as const;

async function saveAvailabilitySettings(db: EntityManager, member: Member, body: Record<string, unknown>,
  weekly?: ReturnType<typeof parseWeekly>) {
  const previousZone = member.home_time_zone ?? legacyTimeZone;
  const homeTimeZone = 'homeTimeZone' in body ? parseTimeZone(body.homeTimeZone) : previousZone;
  const saved = weekly ? JSON.stringify(weekly) : member.weekly_availability;
  const zoneChanged = homeTimeZone !== previousZone;
  if (saved !== member.weekly_availability || zoneChanged) {
    const seeded = zoneChanged ? [] : partitionWeeklyRules(JSON.parse(member.seed_weekly_rules), weekly ?? []).matched;
    await db.query(`
      UPDATE members SET weekly_availability = ?, seed_weekly_edited = is_seeded, seed_weekly_rules = ?, home_time_zone = ?
      WHERE id = ?
    `, [saved, JSON.stringify(seeded), homeTimeZone, member.id]);
  } else if (member.home_time_zone === null && 'homeTimeZone' in body) {
    await db.query('UPDATE members SET home_time_zone = ? WHERE id = ?', [homeTimeZone, member.id]);
  }
  return homeTimeZone;
}

async function contactGrants(db: EntityManager, ownerId: number) {
  const grants = await db.query<{ field: ContactField; member_id: number }[]>(`
    SELECT field, member_id FROM member_contact_grants WHERE owner_id = ? ORDER BY member_id
  `, [ownerId]);
  const members: Record<ContactField, number[]> = { phone: [], email: [] };
  for (const grant of grants) members[grant.field].push(grant.member_id);
  return members;
}

function contactMemberIds(value: unknown) {
  if (!Array.isArray(value) || value.some(id => !Number.isSafeInteger(id) || id < 1)) {
    throw new BadRequestException('Choose crew members by ID.');
  }
  return [...new Set<number>(value)].sort((a, b) => a - b);
}

function sameContactGrants(left: number[], right: number[]) {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}

async function updateContactSharing(db: EntityManager, member: Member, body: Record<string, unknown>,
  field: ContactField, previousGrants: number[]) {
  const legacyKey = field === 'phone' ? 'sharePhone' : 'shareEmail';
  const audienceKey = `${field}Audience`;
  const grantsKey = `${field}MemberIds`;
  const expectedKey = `${field}ExpectedMemberIds`;
  const previousAudience = member[`${field}_audience`];
  const legacy = legacyKey in body ? flag(body[legacyKey], `${field} sharing`) : undefined;
  let audience: ContactAudience = previousAudience;
  if (audienceKey in body) {
    const value = body[audienceKey];
    if (value !== 'everyone' && value !== 'selected' && value !== 'onlyMe') {
      throw new BadRequestException('Choose a valid contact audience.');
    }
    audience = value;
  } else if (legacy === true) {
    audience = 'everyone';
  } else if (legacy === false && previousAudience !== 'selected') {
    // Older editors send the current checkbox value with unrelated edits.
    audience = 'onlyMe';
  }

  if (expectedKey in body && !sameContactGrants(contactMemberIds(body[expectedKey]), previousGrants)) {
    throw new ConflictException(`Your ${field} sharing list changed. Reload this page before saving.`);
  }
  if (!(grantsKey in body)) return { audience, grantsChanged: false };
  const grants = contactMemberIds(body[grantsKey]);
  if (audience !== 'selected') {
    if (grants.length) throw new BadRequestException('Choose Selected members to share with individual crew members.');
    return { audience, grantsChanged: false };
  }
  if (grants.length) {
    const [{ count }] = await db.query<{ count: number }[]>(`
      SELECT COUNT(*) AS count FROM json_each(?) ids JOIN members m ON m.id = ids.value
      WHERE m.active = 1 AND m.id <> ?
    `, [JSON.stringify(grants), member.id]);
    if (count !== grants.length) throw new BadRequestException('Choose only active crew members other than yourself.');
    const [blocked] = await db.query(`
      WITH owner(id) AS (VALUES (?))
      SELECT 1 FROM json_each(?) ids CROSS JOIN owner WHERE ${blockedPair('owner.id', 'ids.value')} LIMIT 1
    `, [member.id, JSON.stringify(grants)]);
    if (blocked) throw new ForbiddenException('Contact sharing is unavailable for blocked members.');
  }

  const grantsChanged = !sameContactGrants(grants, previousGrants);
  if (grantsChanged) {
    await db.query('DELETE FROM member_contact_grants WHERE owner_id = ? AND field = ?', [member.id, field]);
    await db.query(`
      INSERT INTO member_contact_grants(owner_id, field, member_id) SELECT ?, ?, value FROM json_each(?)
    `, [member.id, field, JSON.stringify(grants)]);
  }
  return { audience, grantsChanged };
}

async function profile(db: EntityManager, member: Member, accounts: Accounts) {
  const [photo] = await db.query<{ version: string }[]>('SELECT version FROM member_photos WHERE member_id = ?', [member.id]);
  const grants = await contactGrants(db, member.id);
  return {
    id: member.id,
    username: member.username,
    hasPassword: Boolean(member.password_hash) || isOperatorManaged(member),
    googleLinked: Boolean(member.google_sub),
    operatorManaged: isOperatorManaged(member),
    displayName: member.display_name,
    photoUrl: photoUrl(member.id, photo?.version ?? null),
    phone: displayPhone(member.phone),
    email: member.email,
    aboutMe: member.about_me,
    sharePhone: member.phone_audience === 'everyone',
    shareEmail: member.email_audience === 'everyone',
    phoneAudience: member.phone_audience,
    emailAudience: member.email_audience,
    phoneMemberIds: grants.phone,
    emailMemberIds: grants.email,
    shareChat: Boolean(member.share_chat),
    showMeetupAttendance: Boolean(member.show_meetup_attendance),
    sobrietyDate: member.sobriety_date,
    showSobrietyDate: Boolean(member.show_sobriety_date),
    celebrateSobrietyMilestones: Boolean(member.celebrate_sobriety_milestones),
    homeTimeZone: member.home_time_zone ?? legacyTimeZone,
    areas: JSON.parse(member.areas) as string[],
    isAdmin: Boolean(member.is_admin),
    isOperator: accounts.isOperator(member),
    hasEditedProfile: Boolean(member.has_edited_profile),
    setupStep: member.setup_step,
    setupAtCrewCode: member.setup_step === 1 && Boolean(member.setup_at_crew_code),
    setupRequired: Boolean(member.setup_required),
    setupOnNextOpen: Boolean(member.setup_on_next_open),
    setupNamePending: Boolean(member.setup_name_pending),
    setupSkippedFreeTime: Boolean(member.setup_skipped_free_time),
    acceptedTermsVersion: member.accepted_terms_version,
  };
}

function adminMember(member: Member, accounts: Accounts) {
  const lastActiveAt = member.last_active_at ?? member.last_login_at;
  return {
    id: member.id,
    username: member.username,
    displayName: member.display_name,
    isAdmin: Boolean(member.is_admin),
    isOperator: accounts.isOperator(member),
    active: Boolean(member.active),
    lastLoginAt: member.last_login_at === null ? null : new Date(member.last_login_at).toISOString(),
    lastActiveAt: lastActiveAt === null ? null : new Date(lastActiveAt).toISOString(),
    operatorManaged: isOperatorManaged(member),
  };
}

function isOperatorManaged(member: Member) {
  return isRootUsername(member.username) || member.root_credential_id !== null;
}

async function deleteAccount(db: EntityManager, targetId: number, actorId: number, reason: ReturnType<typeof moderationReason>) {
  await db.query('DELETE FROM sessions WHERE member_id = ?', [targetId]);
  await db.query('DELETE FROM access_links WHERE ? IN (created_by, target_id, used_by)', [targetId]);
  await db.query('DELETE FROM member_availability WHERE member_id = ?', [targetId]);
  await db.query('DELETE FROM meetup_rsvps WHERE member_id = ?', [targetId]);
  const removedMeetups = await removeOrganizedMeetups(db, targetId, actorId);
  const inviteRooms = await db.query<{ daily_room_name: string }[]>(`
    SELECT daily_room_name FROM spontaneous_invitations
    WHERE organizer_id = ? AND canceled_at IS NULL AND expires_at > ? AND daily_room_name IS NOT NULL
  `, [targetId, Date.now()]);
  const welcomeChanges = await invalidateWelcome(db, { memberId: targetId, deleting: true }, { actorId: targetId });
  const photoChanges = await db.query<{ id: number }[]>(
    'SELECT DISTINCT meetup_id AS id FROM meetup_photos WHERE uploader_id = ? AND removed_at IS NULL', [targetId]);
  await db.query('DELETE FROM members WHERE id = ?', [targetId]);
  await recordActivity(db, { type: 'deleted', accountId: targetId, actorId, reason });
  return { removedMeetups, inviteRooms, changedMeetups: [...new Set([...welcomeChanges, ...photoChanges.map(photo => photo.id)])] };
}

function displayPhone(phone: string) {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : '';
}

function phoneNumber(value: unknown) {
  const phone = trimmed(value, 'Phone number', 40, 0).replace(/[\s().-]/g, '');
  if (!phone) return '';
  if (!/^(?:\+?1)?\d{10}$/.test(phone)) {
    throw new BadRequestException('Use a 10-digit US phone number, for example 415-555-0106. The +1 country code is optional.');
  }
  return `+1${phone.slice(-10)}`;
}

function emailAddress(value: unknown) {
  const email = trimmed(value, 'Email address', 254, 0);
  if (email && !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i.test(email)) {
    throw new BadRequestException('Enter a valid email address.');
  }
  return email;
}

function memberAreas(value: unknown) {
  if (!Array.isArray(value) || value.length > areaNames.length ||
      value.some(area => typeof area !== 'string' || !areaNames.includes(area))) {
    throw new BadRequestException('Choose only the listed meetup areas.');
  }
  return JSON.stringify([...new Set(value)]);
}

async function crewMembers(db: EntityManager, viewerId: number, target?: number | typeof rootUsername) {
  const now = Date.now();
  const selection = target === undefined ? 'ORDER BY m.display_name COLLATE NOCASE, m.id'
    : target === rootUsername ? 'AND m.username = ? AND m.root_credential_id IS NOT NULL' : 'AND m.id = ?';
  const rows = await db.query<{
    id: number; displayName: string; mentionHandle?: string | null; phone: string | null; email: string | null; aboutMe?: string;
    share_chat: number; weekly_availability: string; home_time_zone: string | null; version: string | null;
    sobrietyDate?: string | null;
    blocked: number; blockedByYou: number;
  }[]>(`
    WITH viewer(id) AS (VALUES (?))
    SELECT m.id, m.display_name AS displayName,
      CASE WHEN viewer.id = m.id OR m.phone_audience = 'everyone' OR (
        m.phone_audience = 'selected' AND EXISTS (SELECT 1 FROM member_contact_grants g
          WHERE g.owner_id = m.id AND g.field = 'phone' AND g.member_id = viewer.id)
      ) THEN NULLIF(m.phone, '') END AS phone,
      CASE WHEN viewer.id = m.id OR m.email_audience = 'everyone' OR (
        m.email_audience = 'selected' AND EXISTS (SELECT 1 FROM member_contact_grants g
          WHERE g.owner_id = m.id AND g.field = 'email' AND g.member_id = viewer.id)
      ) THEN NULLIF(m.email, '') END AS email,
      m.share_chat, m.weekly_availability, m.home_time_zone, p.version,
      ${blockedPair('viewer.id', 'm.id')} AS blocked,
      EXISTS (SELECT 1 FROM member_blocks WHERE owner_id = viewer.id AND peer_id = m.id) AS blockedByYou
      ${target === undefined ? ', m.mention_handle AS mentionHandle' : `, m.about_me AS aboutMe,
        CASE WHEN m.show_sobriety_date = 1 THEN m.sobriety_date END AS sobrietyDate`}
    FROM members m CROSS JOIN viewer LEFT JOIN member_photos p ON p.member_id = m.id
    WHERE m.active = 1 ${selection}
  `, target === undefined ? [viewerId] : [viewerId, target]);
  const chatMembers = rows.filter(row => row.share_chat && !row.blocked);
  const bounds = { start: now, end: now + 1 };
  const free = chatMembers.length ? availableMembers(await activeAvailability(db, chatMembers, bounds), bounds) : new Set<number>();
  return rows.map(({ id, displayName, mentionHandle, phone, email, version, aboutMe, blocked, blockedByYou, sobrietyDate }) => ({
    id, displayName, phone: phone && !blocked ? displayPhone(phone) || null : null,
    email: blocked ? null : email, availableToChat: free.has(id),
    ...(blocked ? { blocked: true, ...(blockedByYou ? { blockedByYou: true } : {}) } : {}),
    photoUrl: photoUrl(id, version), ...(aboutMe === undefined ? {} : { aboutMe }),
    ...(sobrietyDate ? { sobrietyDate } : {}),
    ...(mentionHandle === undefined ? {} : { mentionHandle }),
  }));
}

@Controller()
export class MemberController {
  constructor(private readonly accounts: Accounts, private readonly chatNotices: ChatNotices,
    private readonly meetupChanges: MeetupChanges) {}

  @Delete('me')
  @HttpCode(204)
  async deleteSelf(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() raw: unknown) {
    const body = object(raw);
    if (Object.keys(body).some(field => !['currentPassword', 'memberId', 'credential'].includes(field))) throw new BadRequestException('Unknown deletion field.');
    if (body.memberId !== undefined && (typeof body.memberId !== 'number' || !Number.isSafeInteger(body.memberId) || body.memberId < 1)) throw new BadRequestException('Invalid ID.');
    const candidate = await this.accounts.asMember(request, async (_db, member) => member, { allowUnaccepted: true });
    if (body.memberId !== undefined && body.memberId !== candidate.id) throw new ConflictException('Your signed-in account changed. Reload and try again.');
    if (isOperatorManaged(candidate)) throw new ForbiddenException('Operator-managed accounts cannot be deleted here.');
    const googleOnly = !candidate.password_hash && candidate.google_sub !== null;
    if (googleOnly) {
      const sub = await this.accounts.memberGoogleProof(request, 'delete', candidate, body);
      if (sub !== candidate.google_sub) throw invalidGoogleProof();
    } else {
      await this.accounts.verifyDatabasePassword(request, body.currentPassword, candidate.password_hash);
    }
    const { removedMeetups, inviteRooms, changedMeetups } = await this.accounts.asMember(request, async (db, member) => {
      if (member.id !== candidate.id || member.password_hash !== candidate.password_hash ||
          (googleOnly && member.google_sub !== candidate.google_sub) || isOperatorManaged(member)) {
        throw new ForbiddenException('Your account changed. Try again.');
      }
      return deleteAccount(db, member.id, member.id, 'account_request');
    }, { transaction: true, allowUnaccepted: true });
    for (const meetupId of [...changedMeetups, ...removedMeetups.map(meetup => meetup.id)]) this.meetupChanges.emit('change', meetupId);
    response.clearCookie(cookieName, cookieOptions(request));
    await Promise.all([this.chatNotices.publishMemberDeletion(), deleteDailyRooms([...removedMeetups, ...inviteRooms])]);
  }

  @Get('me')
  me(@Req() request: Request) {
    return this.accounts.asMember(request, (db, member) => profile(db, member, this.accounts), { allowUnaccepted: true });
  }

  @Get('me/reminders')
  reminders(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      const [reminder] = await db.query<{ id: number; kind: ReminderKind; memberId: number }[]>(
        `SELECT id, kind, member_id AS memberId FROM member_reminders
          WHERE member_id = ? AND (kind != 'sobriety' OR ? IS NULL) ORDER BY id LIMIT 1`, [member.id, member.sobriety_date],
      );
      return { reminder: reminder ?? null };
    });
  }

  @Delete('me/reminders/:id')
  @HttpCode(204)
  acknowledgeReminder(@Req() request: Request, @Param('id') reminderId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      await db.query('DELETE FROM member_reminders WHERE id = ? AND member_id = ?', [id(reminderId), member.id]);
    });
  }

  @Get('me/connection-reminders')
  @Header('Cache-Control', 'no-store')
  listConnectionReminders(@Req() request: Request, @Query('peerId') peer: unknown) {
    return this.accounts.asMember(request, (db, member) => {
      requireReminderMember(request, member.id);
      return connectionReminders(db, member.id, peer === undefined ? undefined : id(peer));
    });
  }

  @Post('me/connection-reminders')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  createConnectionReminder(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      requireReminderMember(request, member.id);
      const body = object(raw);
      const peerId = await activePeer(db, member.id, body.peerId);
      await requireOpenPair(db, member.id, peerId, 'Reminders are unavailable for this crew member.');
      const [existing] = await connectionReminders(db, member.id, peerId);
      if (existing) return { reminder: existing, created: false };
      await db.query('INSERT INTO connection_reminders(owner_id, peer_id, due_at, note) VALUES (?, ?, ?, ?)',
        [member.id, peerId, reminderDueAt(body.dueAt), body.note === undefined ? '' : reminderNote(body.note)]);
      const [reminder] = await connectionReminders(db, member.id, peerId);
      return { reminder, created: true };
    }, { transaction: true });
  }

  @Patch('me/connection-reminders/:id')
  @Header('Cache-Control', 'no-store')
  editConnectionReminder(@Req() request: Request, @Param('id') value: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      requireReminderMember(request, member.id);
      const reminderId = id(value);
      const [current] = await db.query<{ peer_id: number; due_at: number }[]>(
        'SELECT peer_id, due_at FROM connection_reminders WHERE id = ? AND owner_id = ?', [reminderId, member.id],
      );
      if (!current) throw new NotFoundException('Reminder not found.');
      await requireOpenPair(db, member.id, current.peer_id, 'Reminders are unavailable for this crew member.');
      const body = object(raw);
      const note = body.note === undefined ? null : reminderNote(body.note);
      if (body.dueAt !== undefined && body.dueAt !== current.due_at) {
        const dueAt = reminderDueAt(body.dueAt);
        await db.query('DELETE FROM push_jobs WHERE connection_reminder_id = ?', [reminderId]);
        await db.query('UPDATE connection_reminders SET due_at = ?, note = COALESCE(?, note), processed = 0 WHERE id = ?',
          [dueAt, note, reminderId]);
      } else if (note !== null) {
        await db.query('UPDATE connection_reminders SET note = ? WHERE id = ?', [note, reminderId]);
      }
      const [reminder] = await connectionReminders(db, member.id, current.peer_id);
      return reminder;
    }, { transaction: true });
  }

  @Delete('me/connection-reminders/:id')
  @HttpCode(204)
  deleteConnectionReminder(@Req() request: Request, @Param('id') value: string) {
    return this.removeConnectionReminder(request, value, false);
  }

  @Delete('me/connection-reminders/:id/dismiss')
  @HttpCode(204)
  dismissConnectionReminder(@Req() request: Request, @Param('id') value: string) {
    return this.removeConnectionReminder(request, value, true);
  }

  private removeConnectionReminder(request: Request, value: string, dueOnly: boolean) {
    return this.accounts.asMember(request, async (db, member) => {
      requireReminderMember(request, member.id);
      const reminderId = id(value);
      const [reminder] = await db.query<{ due_at: number }[]>(
        'SELECT due_at FROM connection_reminders WHERE id = ? AND owner_id = ?', [reminderId, member.id],
      );
      if (!reminder) throw new NotFoundException('Reminder not found.');
      if (dueOnly && reminder.due_at > Date.now()) throw new ConflictException('This reminder is not due yet.');
      await db.query('DELETE FROM connection_reminders WHERE id = ? AND owner_id = ?', [reminderId, member.id]);
    }, { transaction: true });
  }

  @Post('me/setup/start')
  @HttpCode(200)
  startScheduledSetup(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      if (!member.setup_on_next_open) return profile(db, member, this.accounts);
      const [updated] = await db.query<Member[]>(
        'UPDATE members SET setup_step = 1, setup_at_crew_code = 0, setup_on_next_open = 0 WHERE id = ? RETURNING *',
        [member.id],
      );
      return profile(db, updated, this.accounts);
    }, { transaction: true });
  }

  @Patch('me')
  async updateMe(@Req() request: Request, @Body() raw: unknown) {
    const { updatedProfile, joined, attendanceChanged, feedChanged } = await this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      if (Object.keys(body).some(field => !profileFields.includes(field))) {
        throw new BadRequestException('Unknown profile field.');
      }
      const homeTimeZone = 'homeTimeZone' in body ? await saveAvailabilitySettings(db, member, body)
        : member.home_time_zone ?? legacyTimeZone;
      const display = 'displayName' in body ? displayName(body.displayName) : member.display_name;
      if ('displayName' in body && (member.setup_name_pending || displayNameKey(display) !== displayNameKey(member.display_name))) {
        await requireAvailableDisplayName(db, display, member.id);
      }
      let setupStep = member.setup_step;
      if ('setupStep' in body) {
        const value = body.setupStep;
        if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 8) {
          throw new BadRequestException('Choose a valid setup step.');
        }
        setupStep = value === 0 ? 0 : Math.max(setupStep, value);
      }
      const atCrewCode = 'setupAtCrewCode' in body && flag(body.setupAtCrewCode, 'Setup at The Crew Code');
      const setupAtCrewCode = setupStep === 1 && (atCrewCode || (member.setup_step === 1 && member.setup_at_crew_code));
      const setupNamePending = 'displayName' in body ? 0 : member.setup_name_pending;
      if (setupNamePending && (body.setupStep === 0 || ('setupStep' in body && setupStep > 2))) {
        throw new BadRequestException('Choose a display name to continue setup.');
      }
      if (member.mention_handle === null && 'displayName' in body) await assignMentionHandle(db, member.id, display);
      if (body.setupStep === 0) displayName(display);
      const skippedFreeTime = 'setupSkippedFreeTime' in body
        ? Number(flag(body.setupSkippedFreeTime, 'Skip free time')) : member.setup_skipped_free_time;
      const phone = 'phone' in body ? phoneNumber(body.phone) : member.phone;
      const email = 'email' in body ? emailAddress(body.email) : member.email;
      const aboutMe = 'aboutMe' in body ? trimmed(body.aboutMe, 'About Me', aboutMeMaxLength, 0) : member.about_me;
      const shareChat = 'shareChat' in body ? Number(flag(body.shareChat, 'Chat sharing')) : member.share_chat;
      const showMeetupAttendance = 'showMeetupAttendance' in body
        ? Number(flag(body.showMeetupAttendance, 'Meetup response visibility')) : member.show_meetup_attendance;
      const sobrietyDate = 'sobrietyDate' in body ? parseSobrietyDate(body.sobrietyDate, homeTimeZone) : member.sobriety_date;
      const showSobrietyDate = 'showSobrietyDate' in body
        ? Number(flag(body.showSobrietyDate, 'Sobriety date visibility')) : member.show_sobriety_date;
      const celebrateSobriety = 'celebrateSobrietyMilestones' in body
        ? Number(flag(body.celebrateSobrietyMilestones, 'Sobriety milestone celebrations')) : member.celebrate_sobriety_milestones;
      const areas = 'areas' in body ? memberAreas(body.areas) : member.areas;
      const grants = await contactGrants(db, member.id);
      const phoneSharing = await updateContactSharing(db, member, body, 'phone', grants.phone);
      const emailSharing = await updateContactSharing(db, member, body, 'email', grants.email);
      const next = {
        display_name: display, phone, email, about_me: aboutMe,
        phone_audience: phoneSharing.audience, email_audience: emailSharing.audience, share_chat: shareChat, show_meetup_attendance: showMeetupAttendance, areas,
        sobriety_date: sobrietyDate, show_sobriety_date: showSobrietyDate, celebrate_sobriety_milestones: celebrateSobriety,
      };
      const changed: string[] = (Object.keys(next) as (keyof typeof next)[]).filter(field => next[field] !== member[field]);
      const untouched: string[] = JSON.parse(member.seed_fields);
      let photoChanged = false;
      if (body.photo === null) {
        const [photo] = await db.query('DELETE FROM member_photos WHERE member_id = ? RETURNING member_id', [member.id]);
        photoChanged = Boolean(photo);
      } else if ('photo' in body) {
        const [previous] = await db.query<{ version: string }[]>('SELECT version FROM member_photos WHERE member_id = ?', [member.id]);
        const version = await storePhoto(db, member.id, await profilePhoto(body.photo));
        photoChanged = version !== previous?.version;
      }
      const [updated] = await db.query<Member[]>(`
        UPDATE members SET display_name = ?, phone = ?, email = ?, about_me = ?,
          phone_audience = ?, email_audience = ?, share_phone = ?, share_email = ?,
          share_chat = ?, show_meetup_attendance = ?, areas = ?, sobriety_date = ?, show_sobriety_date = ?, celebrate_sobriety_milestones = ?,
          has_edited_profile = has_edited_profile OR ?,
          setup_step = ?, setup_at_crew_code = ?, setup_required = ?, setup_skipped_free_time = ?, setup_name_pending = ?,
          notification_prompt_at = COALESCE(?, notification_prompt_at),
          seed_profile_edited = seed_profile_edited OR (is_seeded AND ?), seed_fields = ?
        WHERE id = ? RETURNING *
      `, [display, phone, email, aboutMe, phoneSharing.audience, emailSharing.audience,
        Number(phoneSharing.audience === 'everyone'), Number(emailSharing.audience === 'everyone'), shareChat, showMeetupAttendance, areas,
        sobrietyDate, showSobrietyDate, celebrateSobriety,
        Number(body.setupStep === 0 || !('setupStep' in body) || 'displayName' in body),
        setupStep, Number(setupAtCrewCode), body.setupStep === 0 ? 0 : member.setup_required, skippedFreeTime, setupNamePending,
        body.setupStep === 0 ? Date.now() : null,
        Number(changed.length > 0 || phoneSharing.grantsChanged || emailSharing.grantsChanged || 'photo' in body),
        JSON.stringify(untouched.filter(field => !changed.includes(field))), member.id]);
      if (sobrietyDate) await db.query("DELETE FROM member_reminders WHERE member_id = ? AND kind = 'sobriety'", [member.id]);
      if (display !== member.display_name) {
        await recordActivity(db, { type: 'name_changed', accountId: member.id,
          previousName: member.display_name, displayName: display });
      }
      if (photoChanged) await recordActivity(db, { type: 'photo_changed', accountId: member.id });
      let joined = false;
      if (member.setup_required && ('displayName' in body || body.setupStep === 0)) {
        const [notice] = await db.query<{ id: number }[]>(`
          INSERT INTO chat_messages(sender_id, client_id, body, created_at, kind)
          VALUES (?, '', '', ?, 'member-joined')
          ON CONFLICT(sender_id, client_id) DO NOTHING RETURNING id
        `, [member.id, Date.now()]);
        joined = Boolean(notice);
      }
      const attendanceChanged = showMeetupAttendance !== member.show_meetup_attendance ||
        (showMeetupAttendance === 1 && display !== member.display_name);
      const feedChanged = display !== member.display_name || sobrietyDate !== member.sobriety_date ||
        celebrateSobriety !== member.celebrate_sobriety_milestones;
      return { updatedProfile: await profile(db, updated, this.accounts), joined, attendanceChanged, feedChanged };
    }, { transaction: true });
    if (joined || feedChanged) await this.chatNotices.publish([null, null, 0]);
    if (attendanceChanged) await this.chatNotices.publishAttendanceChange();
    return updatedProfile;
  }

  @Put('me/blocks/:memberId')
  @HttpCode(204)
  block(@Req() request: Request, @Param('memberId') peer: string, @Body() raw: unknown) {
    return this.changeBlock(request, peer, raw, true);
  }

  @Delete('me/blocks/:memberId')
  @HttpCode(204)
  unblock(@Req() request: Request, @Param('memberId') peer: string, @Body() raw: unknown) {
    return this.changeBlock(request, peer, raw, false);
  }

  private async changeBlock(request: Request, peer: string, raw: unknown, blocked: boolean) {
    const { pair, meetupIds } = await this.accounts.asMember(request, async (db, member) => {
      requireBoundaryOwner(object(raw), member.id, []);
      const peerId = await activePeer(db, member.id, peer);
      if (blocked) {
        await db.query('INSERT INTO member_blocks VALUES (?, ?) ON CONFLICT DO NOTHING', [member.id, peerId]);
        await db.query(`DELETE FROM member_contact_grants
          WHERE (owner_id = ? AND member_id = ?) OR (owner_id = ? AND member_id = ?)`,
        [member.id, peerId, peerId, member.id]);
        await cancelBlockedNotifications(db, member.id, peerId);
        await db.query(`DELETE FROM connection_reminders
          WHERE (owner_id = ? AND peer_id = ?) OR (owner_id = ? AND peer_id = ?)`, [member.id, peerId, peerId, member.id]);
      } else {
        await db.query('DELETE FROM member_blocks WHERE owner_id = ? AND peer_id = ?', [member.id, peerId]);
      }
      const meetupIds = blocked
        ? await invalidateWelcome(db, { memberId: member.id, peerId }, { actorId: member.id })
        : (await db.query<{ meetup_id: number }[]>(`
          SELECT DISTINCT meetup_id FROM meetup_welcome_volunteers WHERE member_id IN (?, ?)
        `, [member.id, peerId])).map(row => row.meetup_id);
      return { pair: [member.id, peerId] as [number, number], meetupIds };
    }, { transaction: true });
    for (const meetupId of meetupIds) this.meetupChanges.emit('change', meetupId);
    await this.chatNotices.publishBoundaries(pair, 'block');
  }

  @Get('me/availability')
  availability(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      const rows = await db.query<Window[]>(`
        SELECT start, end FROM member_availability WHERE member_id = ? ORDER BY start, end
      `, [member.id]);
      return {
        windows: rows.map(isoWindow), weekly: JSON.parse(member.weekly_availability),
        homeTimeZone: member.home_time_zone ?? legacyTimeZone,
      };
    });
  }

  @Get('me/availability-exceptions')
  availabilityExceptions(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      await pruneAvailabilityExceptions(db);
      const rows = await db.query<(Window & { id: number })[]>(`
        SELECT id, start, end FROM member_availability_exceptions WHERE member_id = ? ORDER BY start, end, id
      `, [member.id]);
      return rows.map(({ id, ...window }) => ({ id, ...isoWindow(window) }));
    });
  }

  @Post('me/availability-exceptions')
  addAvailabilityException(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      const [window] = parseWindows([raw]);
      if (window.end <= Date.now()) throw new BadRequestException('Choose an exception that has not ended.');
      const [row] = await db.query<{ id: number }[]>(`
        INSERT INTO member_availability_exceptions(member_id, start, end) VALUES (?, ?, ?) RETURNING id
      `, [member.id, window.start, window.end]);
      return { id: row.id, ...isoWindow(window) };
    }, { transaction: true });
  }

  @Delete('me/availability-exceptions/:id')
  @HttpCode(204)
  deleteAvailabilityException(@Req() request: Request, @Param('id') exceptionId: string) {
    return this.accounts.asMember(request, async (db, member) => {
      const [deleted] = await db.query('DELETE FROM member_availability_exceptions WHERE id = ? AND member_id = ? RETURNING id',
        [id(exceptionId), member.id]);
      if (!deleted) throw new NotFoundException('Exception not found.');
    }, { transaction: true });
  }

  @Put('me/contact-grants/:memberId/:field')
  setContactGrant(@Req() request: Request, @Param('memberId') memberId: string,
    @Param('field') field: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, owner) => {
      const body = object(raw);
      const peerId = id(memberId);
      if (id(body.ownerId) !== owner.id) throw new ConflictException('Your signed-in account changed. Reload to continue.');
      if (field !== 'phone' && field !== 'email') throw new BadRequestException('Choose phone or email sharing.');
      if (peerId === owner.id) throw new BadRequestException('Choose another crew member.');
      const shared = flag(body.shared, 'Contact sharing');
      const [peer] = await db.query('SELECT id FROM members WHERE id = ? AND active = 1', [peerId]);
      if (!peer) throw new NotFoundException('This crew profile is unavailable.');
      if (shared) await requireOpenPair(db, owner.id, peerId, 'Contact sharing is unavailable for blocked members.');
      if (owner[`${field}_audience`] !== 'selected') {
        throw new ConflictException('Choose Selected members in your profile to share with individual crew members.');
      }
      const [changed] = await db.query<{ member_id: number }[]>(shared ? `
        INSERT INTO member_contact_grants(owner_id, field, member_id) VALUES (?, ?, ?)
        ON CONFLICT(owner_id, field, member_id) DO NOTHING RETURNING member_id
      ` : `
        DELETE FROM member_contact_grants WHERE owner_id = ? AND field = ? AND member_id = ? RETURNING member_id
      `, [owner.id, field, peerId]);
      if (!changed) return profile(db, owner, this.accounts);
      const [updated] = await db.query<Member[]>(`
        UPDATE members SET has_edited_profile = 1, seed_profile_edited = seed_profile_edited OR is_seeded
        WHERE id = ? RETURNING *
      `, [owner.id]);
      return profile(db, updated, this.accounts);
    }, { transaction: true });
  }

  @Put('me/availability')
  @HttpCode(204)
  saveAvailability(@Req() request: Request, @Body() raw: unknown) {
    return this.writeAvailability(request, raw, true);
  }

  @Patch('me/availability')
  @HttpCode(204)
  patchAvailability(@Req() request: Request, @Body() raw: unknown) {
    return this.writeAvailability(request, raw, false);
  }

  private writeAvailability(request: Request, raw: unknown, replace: boolean) {
    return this.accounts.asMember(request, async (db, member) => {
      const body = object(raw);
      const windows = parseWindows(replace ? body.windows : body.add);
      const remove = replace ? [] : parseWindows(body.remove);
      const weekly = replace || 'weekly' in body ? parseWeekly(body.weekly) : undefined;
      await saveAvailabilitySettings(db, member, body, weekly);
      if (replace) {
        await db.query('DELETE FROM member_availability WHERE member_id = ?', [member.id]);
      }
      for (const { start, end } of remove) {
        await db.query('DELETE FROM member_availability WHERE member_id = ? AND start = ? AND end = ?',
          [member.id, start, end]);
      }
      for (const { start, end } of windows) {
        await db.query(`
          INSERT INTO member_availability(member_id, start, end) VALUES (?, ?, ?)
          ON CONFLICT(member_id, start, end) DO UPDATE SET is_seeded = 0 WHERE is_seeded = 1
        `, [member.id, start, end]);
      }
    }, { transaction: true });
  }

  @Get('changelog')
  changelog(@Req() request: Request) {
    return this.accounts.asMember(request, readChangelog, { allowUnaccepted: true });
  }

  @Get('crew')
  crew(@Req() request: Request) {
    return this.accounts.asMember(request, (db, viewer) => crewMembers(db, viewer.id));
  }

  @Get('crew/:memberId')
  crewMember(@Req() request: Request, @Param('memberId') memberId: string) {
    return this.accounts.asMember(request, async (db, viewer) => {
      const target = memberId.toLowerCase() === 'feedback' ? rootUsername : id(memberId);
      const [member] = await crewMembers(db, viewer.id, target);
      if (!member) throw new NotFoundException('This crew profile is unavailable.');
      const fields = contactFields.filter(field => viewer[`${field}_audience`] === 'selected');
      if (member.id === viewer.id || member.blocked || !fields.length) return member;
      const grants = await db.query<{ field: ContactField }[]>(`
        SELECT field FROM member_contact_grants WHERE owner_id = ? AND member_id = ?
      `, [viewer.id, member.id]);
      return {
        ...member,
        contactSharing: Object.fromEntries(fields.map(field => [field, grants.some(grant => grant.field === field)])),
      };
    });
  }

  @Get('crew/:memberId/photo/:version')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  crewPhoto(@Req() request: Request, @Param('memberId') memberId: string, @Param('version') version: string) {
    return this.accounts.asMember(request, async db => {
      const [photo] = await db.query<{ jpeg: Buffer }[]>(`
        SELECT p.jpeg FROM member_photos p JOIN members m ON m.id = p.member_id
        WHERE m.id = ? AND m.active = 1 AND p.version = ?
      `, [id(memberId), version]);
      if (!photo) throw new NotFoundException('Profile photo not found.');
      return new StreamableFile(photo.jpeg, { type: 'image/jpeg' });
    });
  }
}

interface LinkRecord {
  id: number;
  kind: LinkKind;
  recipient_name: string | null;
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
  constructor(private readonly accounts: Accounts, private readonly chatNotices: ChatNotices,
    private readonly notifications: Notifications, private readonly meetupChanges: MeetupChanges) {}

  @Post('database/remove-seeded')
  @HttpCode(200)
  async removeSeededData(@Req() request: Request, @Body() raw: unknown) {
    const result = await this.accounts.removeSeededData(request, raw);
    if (result.removed.members) await this.chatNotices.publishMemberDeletion();
    else if (result.removed.meetups || result.retained.members.length) await this.chatNotices.publishAttendanceChange();
    return result;
  }

  @Get('reports')
  reports(@Req() request: Request, @Query('status') status?: string, @Query('before') before?: string) {
    return this.accounts.asMember(request, db => listMessageReports(db, status, before === undefined ? undefined : id(before)), { admin: true });
  }

  @Get('reports/:id')
  report(@Req() request: Request, @Param('id') reportId: string) {
    return this.accounts.asMember(request, db => getMessageReport(db, id(reportId)), { admin: true });
  }

  @Get('reports/:id/photo')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  @Header('Cache-Control', 'private, no-store')
  reportPhoto(@Req() request: Request, @Param('id') reportId: string) {
    return this.accounts.asMember(request, async db => {
      const photo = await getReportPhoto(db, id(reportId));
      return new StreamableFile(photo, { type: chatPhotoContentType(photo) });
    }, { admin: true });
  }

  @Patch('reports/:id')
  @HttpCode(204)
  resolveReport(@Req() request: Request, @Param('id') reportId: string) {
    return this.accounts.asMember(request, db => resolveMessageReport(db, id(reportId)), { admin: true, transaction: true });
  }

  @Post('activity/search')
  @HttpCode(200)
  activity(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, db => searchActivity(db, raw), { admin: true });
  }

  @Get('changelog')
  changelog(@Req() request: Request) {
    return this.accounts.asMember(request, readChangelog, { admin: true });
  }

  @Post('members')
  createMember(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.createMember(request, raw);
  }

  @Get('members')
  members(@Req() request: Request) {
    return this.accounts.asMember(request, async db => {
      const members = await db.query<(Member & { schedule_set: number; has_sobriety_date: number; has_phone: number; has_email: number })[]>(`
        SELECT m.*,
          (m.sobriety_date IS NOT NULL) AS has_sobriety_date,
          (m.phone <> '') AS has_phone,
          (m.email <> '') AS has_email,
          (json_array_length(m.weekly_availability) > 0 OR EXISTS (
          SELECT 1 FROM member_availability a WHERE a.member_id = m.id AND a.end > ?
        )) AS schedule_set
        FROM members m ORDER BY m.username COLLATE NOCASE
      `, [Date.now()]);
      const notifications = await this.notifications.memberNotificationStatus(db);
      return members.map(member => {
        const status = notifications.get(member.id);
        return {
          ...adminMember(member, this.accounts),
          acceptedTerms: member.accepted_terms_version === currentTermsVersion,
          notificationsEnabled: Boolean(status),
          notificationCategories: status?.categories ?? [],
          pushDeviceCount: status?.deviceCount ?? 0,
          scheduleSet: Boolean(member.schedule_set),
          hasSobrietyDate: Boolean(member.has_sobriety_date),
          hasPhone: Boolean(member.has_phone),
          hasEmail: Boolean(member.has_email),
        };
      });
    }, { admin: true });
  }

  @Post('members/:id/reminders')
  @HttpCode(200)
  queueReminder(@Req() request: Request, @Param('id') memberId: string, @Body() raw: unknown) {
    return this.accounts.asMember(request, async db => {
      const { kind } = object(raw);
      if (kind !== 'schedule' && kind !== 'notifications' && kind !== 'sobriety') throw new BadRequestException('Choose a valid reminder kind.');
      const [member] = await db.query<{ id: number; sobriety_date: string | null }[]>('SELECT id, sobriety_date FROM members WHERE id = ?', [id(memberId)]);
      if (!member) throw new NotFoundException('Member not found.');
      if (kind === 'sobriety' && member.sobriety_date) return { queued: false };
      const [reminder] = await db.query<{ id: number }[]>(`
        INSERT INTO member_reminders(member_id, kind) VALUES (?, ?)
        ON CONFLICT(member_id, kind) DO NOTHING RETURNING id
      `, [member.id, kind]);
      return { queued: Boolean(reminder) };
    }, { admin: true, transaction: true });
  }

  @Post('members/:id/test-notification')
  @HttpCode(200)
  testNotification(@Req() request: Request, @Param('id') memberId: string) {
    return this.accounts.asMember(request, async db => {
      const [member] = await db.query<{ id: number }[]>('SELECT id FROM members WHERE id = ?', [id(memberId)]);
      if (!member) throw new NotFoundException('Member not found.');
      return this.notifications.queueTest(db, member.id);
    }, { admin: true, transaction: true });
  }

  @Post('members/:id/setup')
  @HttpCode(204)
  scheduleSetup(@Req() request: Request, @Param('id') memberId: string) {
    return this.accounts.asMember(request, async db => {
      const [member] = await db.query<Member[]>('SELECT * FROM members WHERE id = ?', [id(memberId)]);
      if (!member) throw new NotFoundException('Member not found.');
      if (!member.active) throw new ConflictException('Setup can only be scheduled for active members.');
      await db.query('UPDATE members SET setup_on_next_open = 1 WHERE id = ?', [member.id]);
    }, { admin: true, transaction: true });
  }

  @Patch('members/:id')
  async updateMember(@Req() request: Request, @Param('id') memberId: string, @Body() raw: unknown) {
    const { updated, roleChanged, attendanceChanged, welcomeChanges, inviteRooms } = await this.accounts.asMember(request, async (db, actor) => {
      const body = object(raw);
      const [member] = await db.query<Member[]>('SELECT * FROM members WHERE id = ?', [id(memberId)]);
      if (!member) throw new NotFoundException('Member not found.');
      if (isOperatorManaged(member)) throw new ForbiddenException('Only the operator manages root admin access.');
      const changingActive = 'active' in body;
      if (changingActive ? Object.keys(body).some(field => field !== 'active' && field !== 'reason')
        : Object.keys(body).length !== 1 || !('isAdmin' in body)) {
        throw new BadRequestException('Choose one change for this member.');
      }
      const reason = changingActive ? moderationReason(body.reason) : undefined;
      const active = changingActive ? Number(flag(body.active, 'Active status')) : member.active;
      const isAdmin = 'isAdmin' in body ? Number(flag(body.isAdmin, 'Administrator status')) : member.is_admin;
      if (actor.id === member.id && (!active || !isAdmin)) {
        throw new ForbiddenException('You cannot deactivate or remove administrator access from your own account.');
      }
      const roleChanged = isAdmin !== member.is_admin;
      const seedFields: string[] = JSON.parse(member.seed_fields);
      const [updated] = await db.query<Member[]>(
        `UPDATE members SET active = ?, is_admin = ?,
          seed_access_edited = seed_access_edited OR (is_seeded AND ?), seed_fields = ?
          WHERE id = ? RETURNING *`,
        [active, isAdmin, Number(roleChanged || active !== member.active),
          JSON.stringify(seedFields.filter(field => !roleChanged || field !== 'is_admin')), member.id],
      );
      const welcomeChanges = active ? [] : await invalidateWelcome(db, { memberId: member.id }, { actorId: member.id });
      let inviteRooms: { daily_room_name: string | null }[] = [];
      if (!active) {
        await db.query('UPDATE activity_ideas SET volunteer_id = NULL WHERE volunteer_id = ?', [member.id]);
        await db.query('UPDATE meetup_rsvps SET chat_notice_due_at = NULL WHERE member_id = ? AND chat_notice_due_at IS NOT NULL', [member.id]);
        await db.query(`DELETE FROM push_jobs WHERE actor_id = ? AND
          (category IN ('direct', 'mention', 'reaction') OR spontaneous_id IS NOT NULL)`, [member.id]);
        const now = Date.now();
        inviteRooms = await db.query<typeof inviteRooms>(`
          UPDATE spontaneous_invitations SET canceled_at = ?
          WHERE organizer_id = ? AND canceled_at IS NULL AND expires_at > ?
          RETURNING daily_room_name
        `, [now, member.id, now]);
        await db.query('DELETE FROM push_jobs WHERE spontaneous_id IN (SELECT id FROM spontaneous_invitations WHERE organizer_id = ?)',
          [member.id]);
        await db.query('DELETE FROM member_contact_grants WHERE member_id = ?', [member.id]);
        await db.query('DELETE FROM sessions WHERE member_id = ?', [member.id]);
        await db.query(`
          UPDATE access_links SET revoked_at = ?
          WHERE target_id = ? AND expires_at > ? AND used_at IS NULL AND revoked_at IS NULL
        `, [now, member.id, now]);
      }
      if (roleChanged) {
        await recordActivity(db, { type: isAdmin ? 'admin_granted' : 'admin_revoked', accountId: member.id, actorId: actor.id });
      }
      if (active !== member.active) {
        await recordActivity(db, { type: active ? 'reactivated' : 'deactivated', accountId: member.id, actorId: actor.id, reason });
      }
      return { updated: adminMember(updated, this.accounts), roleChanged, welcomeChanges, inviteRooms,
        attendanceChanged: active !== member.active };
    }, { admin: true, transaction: true });
    for (const meetupId of welcomeChanges) this.meetupChanges.emit('change', meetupId);
    if (roleChanged) await this.chatNotices.publishRoleChange(updated.id);
    await Promise.all([attendanceChanged && this.chatNotices.publishAttendanceChange(), deleteDailyRooms(inviteRooms)]);
    return updated;
  }

  @Delete('members/:id')
  @HttpCode(204)
  async deleteMember(@Req() request: Request, @Param('id') memberId: string, @Body() raw: unknown) {
    const { removedMeetups, inviteRooms, changedMeetups } = await this.accounts.asMember(request, async (db, actor) => {
      const targetId = id(memberId);
      const [member] = await db.query<Member[]>('SELECT * FROM members WHERE id = ?', [targetId]);
      if (!member) throw new NotFoundException('Member not found.');
      if (actor.id === targetId || isOperatorManaged(member)) {
        throw new ForbiddenException('Operator-managed accounts cannot be deleted.');
      }
      const reason = removalReason(raw);

      return deleteAccount(db, targetId, actor.id, reason);
    }, { root: true, transaction: true });
    for (const meetupId of [...changedMeetups, ...removedMeetups.map(meetup => meetup.id)]) this.meetupChanges.emit('change', meetupId);
    await Promise.all([this.chatNotices.publishMemberDeletion(), deleteDailyRooms([...removedMeetups, ...inviteRooms])]);
  }

  @Get('links')
  links(@Req() request: Request) {
    return this.accounts.asMember(request, async db => {
      const links = await db.query<LinkRecord[]>(`
        SELECT l.id, l.kind, l.recipient_name, l.created_at, l.expires_at, l.used_at, l.revoked_at,
          creator.display_name AS createdBy, claimant.display_name AS usedBy
        FROM access_links l JOIN members creator ON creator.id = l.created_by
        LEFT JOIN members claimant ON claimant.id = l.used_by
        ORDER BY l.created_at DESC, l.id DESC
      `);
      const now = Date.now();
      return links.map(link => ({
        id: link.id,
        kind: link.kind,
        recipientName: link.recipient_name,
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
      const recipientName = body.kind === 'invite' ? trimmed(body.recipientName, 'Recipient name', 80) : null;
      let targetId = null;
      if (body.kind === 'reset') {
        targetId = id(body.memberId);
        const [target] = await db.query<{ username: string }[]>('SELECT username FROM members WHERE id = ? AND active = 1', [targetId]);
        if (!target) throw new NotFoundException('Active member not found.');
        if (isRootUsername(target.username)) throw new ForbiddenException('Only the operator can rotate the root admin password.');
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
        INSERT INTO access_links(token_hash, kind, recipient_name, target_id, created_by, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `, [tokenHash(token), body.kind, recipientName, targetId, creator.id,
        now, now + (body.kind === 'invite' ? inviteLifetime : resetLifetime)]);
      return recipientName === null ? { token } : { token, recipientName };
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
