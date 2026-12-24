import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Post, Req, ServiceUnavailableException,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, ECDH, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { generateRequestDetails, generateVAPIDKeys, type VapidKeys } from 'web-push';
import { Accounts, sessionHash } from './auth';
import { personalReminderEligible, settleConnectionReminders } from './connection-reminders';
import { Database } from './database';
import { configuredFcm, pushRequestTimeout, type PushResult } from './fcm';
import { flag, object } from './input';
import { blockedPair, isBlocked } from './member-boundaries';
import { rootUsername } from './root-admin';
import { clockMinute, day, legacyTimeZone, localClockMinute, minute, optionalTimeZone, wallMinute } from './schedule';

const categories = ['direct', 'crew', 'announcements', 'mention', 'reaction', 'invitation', 'proposal', 'confirmed', 'rsvp', 'reminder', 'checkin', 'connection-reminder'] as const;
export type NotificationCategory = typeof categories[number];
const essentials: readonly NotificationCategory[] = ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder'];
type JobCategory = NotificationCategory | 'test';
export interface NotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
  soundId?: string;
}

const hour = 60 * 60 * 1000;
const groupWindow = 10_000;
const maxAttempts = 4;
const leaseDuration = 30_000;
const checkinWindow = 10 * minute;

const groupedDeviceJob = "category IN ('crew', 'rsvp', 'reminder') AND subscription_id IS NOT NULL";
const activeDevice = `m.active = 1 AND s.expires_at > ?
  AND (p.expires_at IS NULL OR p.expires_at > ?)`;
const deviceJoins = `FROM push_subscriptions p JOIN sessions s ON s.token_hash = p.session_hash AND s.member_id = p.member_id
  JOIN members m ON m.id = p.member_id`;
const eligibleDevice = `${activeDevice} AND (m.username <> ? OR m.root_credential_id = ?)`;
const optedInCategory = `value IN (${categories.map(category => `'${category}'`).join(', ')})`;
const optedIn = `EXISTS (SELECT 1 FROM json_each(p.categories) WHERE ${optedInCategory})`;
const checkinOptedIn = "EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = 'checkin')";
const eligibleJob = `${eligibleDevice} AND (CASE WHEN j.category = 'test' THEN ${optedIn}
  ELSE EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = j.category) END)`;

// Check the due instant as well as the current instant so delayed polls and retries do not replay alerts.
const timingSuppressed = `(COALESCE(p.snooze_until > j.deliver_at, 0)
  OR in_quiet_hours(j.deliver_at, p.time_zone, p.quiet_from, p.quiet_until)
  OR in_quiet_hours(?, p.time_zone, p.quiet_from, p.quiet_until))`;

function clockTime(value: unknown) {
  if (typeof value !== 'string' || value.length !== 5 || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)) {
    throw new BadRequestException('Enter a valid time in HH:mm format.');
  }
  return value;
}

function quietHours(value: unknown) {
  if (value === null) return null;
  const { from, until } = object(value);
  const start = clockTime(from);
  const end = clockTime(until);
  if (start === end) throw new BadRequestException('Quiet Hours must start and end at different times.');
  return { from: start, until: end };
}

function checkinTimes(value: unknown): [string, string] {
  if (!Array.isArray(value) || value.length !== 2) throw new BadRequestException('Choose two check-in times.');
  const [first, second] = value.map(clockTime);
  if (first === second) throw new BadRequestException('Choose two different check-in times.');
  return [first, second];
}

function snoozeUntil(value: unknown, now: number) {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= now || value > now + day) {
    throw new BadRequestException('Choose a future pause of up to 24 hours.');
  }
  return value;
}

function endpoint(value: unknown) {
  if (typeof value === 'string' && value.length <= 4096) {
    const url = URL.parse(value);
    if (url && url.href === value && url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash) {
      const host = url.hostname;
      if (
        (host === 'fcm.googleapis.com' && (url.pathname.startsWith('/wp/') || url.pathname.startsWith('/fcm/send/'))) ||
        (host === 'updates.push.services.mozilla.com' && url.pathname.startsWith('/wpush/')) ||
        (/^[a-z0-9-]+\.push\.apple\.com$/.test(host) && url.pathname !== '/') ||
        (/^[a-z0-9-]+\.notify\.windows\.com$/.test(host) && url.pathname === '/w/')
      ) return value;
    }
  }
  throw new BadRequestException('This browser’s push service is unsupported.');
}

function keyBytes(value: unknown, length: number) {
  if (typeof value === 'string' && value.length <= 87 && /^[A-Za-z0-9_-]+$/.test(value)) {
    const bytes = Buffer.from(value, 'base64url');
    if (bytes.length === length && bytes.toString('base64url') === value) return bytes;
  }
  throw new BadRequestException('Invalid browser push subscription keys.');
}

function subscription(raw: unknown) {
  const body = object(raw);
  const keys = object(body.keys);
  const publicKey = keyBytes(keys.p256dh, 65);
  const auth = keyBytes(keys.auth, 16).toString('base64url');
  try {
    ECDH.convertKey(publicKey, 'prime256v1');
  } catch {
    throw new BadRequestException('Invalid browser push subscription keys.');
  }
  const expiresAt = body.expirationTime ?? null;
  if (expiresAt !== null && (typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= 0)) {
    throw new BadRequestException('Invalid push subscription expiration.');
  }
  return { endpoint: endpoint(body.endpoint), p256dh: publicKey.toString('base64url'), auth, expiresAt };
}

const chatCategories = "('crew', 'direct', 'announcements', 'mention', 'reaction')";
const targetedChat = "('direct', 'mention', 'reaction')";
const chatEligible = `(j.category NOT IN ${chatCategories} OR (
  CASE WHEN j.chat_announcement = 1 THEN
    NOT EXISTS (SELECT 1 FROM announcement_mutes am WHERE am.member_id = j.member_id)
  ELSE
    NOT EXISTS (SELECT 1 FROM chat_mutes cm WHERE cm.member_id = j.member_id
      AND cm.peer_id = COALESCE(j.chat_peer_id, j.member_id))
  END
  AND (j.category NOT IN ${targetedChat} OR (
    EXISTS (SELECT 1 FROM members actor WHERE actor.id = j.actor_id AND actor.active = 1)
    AND NOT ${blockedPair('j.member_id', 'j.actor_id')}
  ))
))`;

export const quickInviteUpdateTag = 'spontaneous-update-';

const spontaneousEligible = (now: string) => `(j.spontaneous_id IS NULL OR EXISTS (
  SELECT 1 FROM spontaneous_invitations i
  JOIN members organizer ON organizer.id = i.organizer_id AND organizer.active = 1
  JOIN members actor ON actor.id = j.actor_id AND actor.active = 1
  WHERE i.id = j.spontaneous_id AND NOT ${blockedPair('j.member_id', 'j.actor_id')}
    AND (i.canceled_at IS NOT NULL OR i.expires_at > ${now})
    AND CASE j.category
      WHEN 'invitation' THEN i.canceled_at IS NULL AND i.organizer_id = j.actor_id
      WHEN 'rsvp' THEN i.canceled_at IS NULL AND i.organizer_id = j.member_id
      WHEN 'confirmed' THEN i.organizer_id = j.actor_id AND
        ((i.canceled_at IS NULL AND j.tag = '${quickInviteUpdateTag}' || i.id) OR
         (i.canceled_at IS NOT NULL AND j.tag = 'spontaneous-' || i.id)) AND EXISTS (
        SELECT 1 FROM spontaneous_interests r WHERE r.invitation_id = i.id AND r.member_id = j.member_id
      )
      ELSE 0
    END
))`;

export async function cancelBlockedNotifications(db: EntityManager, memberId: number, peerId: number) {
  await db.query(`DELETE FROM push_jobs WHERE (category IN ${targetedChat} OR spontaneous_id IS NOT NULL) AND (
    (member_id = ? AND actor_id = ?) OR (member_id = ? AND actor_id = ?)
  )`, [memberId, peerId, peerId, memberId]);
}

export async function cancelMutedNotifications(db: EntityManager, memberId: number, peerId: number, announcement: 0 | 1) {
  await db.query(`DELETE FROM push_jobs WHERE member_id = ? AND category IN ${chatCategories}
    AND COALESCE(chat_peer_id, member_id) = ? AND chat_announcement = ?`, [memberId, peerId, announcement]);
}

interface ChatSource {
  actorId: number;
  peerId: number | null;
  announcement?: 0 | 1;
}

interface SpontaneousSource {
  actorId: number;
  spontaneousId: number;
  expiresAt?: number;
}

interface JobContent {
  actor_id?: number | null;
  chat_peer_id?: number | null;
  chat_announcement?: 0 | 1;
  spontaneous_id?: number | null;
  member_id: number;
  category: JobCategory;
  tag: string;
  payload: string;
  deliver_at: number;
  expires_at: number;
}

async function queueDevices(db: EntityManager, job: JobContent, now: number, excludedCategory: NotificationCategory | null = null) {
  if (job.expires_at <= now) return;
  await db.query(`
    WITH j AS (SELECT ? AS member_id, ? AS category, ? AS actor_id, ? AS chat_peer_id, ? AS chat_announcement,
      ? AS spontaneous_id, ? AS tag, ? AS checked_at)
    INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at,
      actor_id, chat_peer_id, chat_announcement, spontaneous_id)
    SELECT p.id, j.member_id, j.category, j.tag, ?, ?, ?, ?, j.actor_id, j.chat_peer_id, j.chat_announcement, j.spontaneous_id
    ${deviceJoins} CROSS JOIN j WHERE p.member_id = j.member_id AND ${activeDevice} AND ${chatEligible}
      AND ${spontaneousEligible('j.checked_at')}
      AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = j.category)
      AND NOT EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)
    ON CONFLICT(subscription_id, category, tag) WHERE ${groupedDeviceJob} DO UPDATE SET
      payload = excluded.payload, actor_id = excluded.actor_id, chat_peer_id = excluded.chat_peer_id,
      chat_announcement = excluded.chat_announcement, spontaneous_id = excluded.spontaneous_id,
      deliver_at = CASE WHEN push_jobs.attempts = 0 AND push_jobs.expires_at > ? THEN push_jobs.deliver_at ELSE excluded.deliver_at END,
      available_at = CASE WHEN push_jobs.attempts = 0 AND push_jobs.expires_at > ? THEN push_jobs.available_at ELSE excluded.available_at END,
      expires_at = excluded.expires_at, attempts = 0, version = push_jobs.version + 1
  `, [job.member_id, job.category, job.actor_id ?? null, job.chat_peer_id ?? null, job.chat_announcement ?? 0,
    job.spontaneous_id ?? null, job.tag, now, job.payload,
    job.deliver_at, job.expires_at, Math.max(now, job.deliver_at), now, now, excludedCategory, now, now]);
}

export async function queueNotification(
  db: EntityManager, memberId: number, category: NotificationCategory, payload: NotificationPayload, deliverAt?: number,
  excludedCategory: NotificationCategory | null = null, source?: ChatSource | SpontaneousSource,
  jobLimit?: { tag: string; expiresAt: number },
) {
  const now = Date.now();
  const at = deliverAt ?? (now + (category === 'crew' || category === 'rsvp' ? groupWindow : 0));
  const spontaneous = source && 'spontaneousId' in source ? source : undefined;
  const chat = source && 'peerId' in source ? source : undefined;
  const job: JobContent = {
    member_id: memberId,
    actor_id: source?.actorId,
    chat_peer_id: chat?.peerId,
    chat_announcement: chat?.announcement,
    spontaneous_id: spontaneous?.spontaneousId,
    category,
    tag: jobLimit?.tag ?? payload.tag,
    payload: JSON.stringify({ ...payload, memberId }),
    deliver_at: at,
    expires_at: Math.min(at + hour, spontaneous?.expiresAt ?? Infinity, jobLimit?.expiresAt ?? Infinity),
  };
  if (category !== 'reminder') return queueDevices(db, job, now, excludedCategory);
  if (job.expires_at <= now) return;
  // Resolve the subscribed devices when the reminder is due.
  await db.query(`
    INSERT INTO push_jobs(member_id, category, tag, payload, deliver_at, expires_at, available_at)
    SELECT id, ?, ?, ?, ?, ?, ? FROM members WHERE id = ? AND active = 1
    ON CONFLICT(member_id, category, tag) WHERE subscription_id IS NULL DO UPDATE SET
      payload = excluded.payload, deliver_at = excluded.deliver_at, expires_at = excluded.expires_at,
      available_at = excluded.available_at
  `, [category, job.tag, job.payload, at, job.expires_at, at, memberId]);
}

export async function queueGlobalChatNotification(db: EntityManager, memberId: number, actorId: number, messageId: number,
  mentioned: boolean, announcement: 0 | 1, soundId?: string) {
  const notifyMention = mentioned && !await isBlocked(db, memberId, actorId);
  const source = { actorId, peerId: null, announcement };
  const url = announcement ? '/chat/announcements' : '/chat';
  const body = announcement ? 'Open Announcements to catch up.' : 'Open Crew chat to catch up.';
  if (notifyMention) {
    await queueChatMention(db, memberId, actorId, messageId, announcement, soundId);
  }
  return queueNotification(db, memberId, announcement ? 'announcements' : 'crew', {
    title: announcement ? 'New announcement' : 'New Crew chat activity', body, url,
    tag: announcement ? `announcement-${messageId}` : 'crew-chat', soundId,
  }, undefined, notifyMention ? 'mention' : null, source);
}

export function queueChatMention(db: EntityManager, memberId: number, actorId: number, messageId: number, announcement: 0 | 1, soundId?: string) {
  return queueNotification(db, memberId, 'mention', {
    title: announcement ? 'New Announcements mention' : 'New Crew chat mention',
    body: announcement ? 'Open Announcements to catch up.' : 'Open Crew chat to catch up.',
    url: announcement ? '/chat/announcements' : '/chat', tag: `mention-${messageId}`, soundId,
  }, undefined, null, { actorId, peerId: null, announcement });
}

export async function invalidateNotifications(db: EntityManager, tag: string, cancel: readonly NotificationCategory[]) {
  await db.query('DELETE FROM push_jobs WHERE tag = ? AND category IN (SELECT value FROM json_each(?))',
    [tag, JSON.stringify(cancel)]);
}

export async function queueMeetupSeriesSummary(db: EntityManager, payload: NotificationPayload,
  audiences: ReadonlyMap<NotificationCategory, Set<number>>) {
  const now = Date.now();
  const choices = JSON.stringify([...audiences].flatMap(([category, members]) =>
    [...members].map(memberId => ({ category, memberId }))));
  const devices = `WITH choices AS (
    SELECT key AS priority, json_extract(value, '$.category') AS category, json_extract(value, '$.memberId') AS member_id
    FROM json_each(?)
  ), targets AS (
    SELECT p.id, p.member_id, choices.category,
      ROW_NUMBER() OVER (PARTITION BY p.id ORDER BY choices.priority) AS rank
    ${deviceJoins} JOIN choices ON choices.member_id = p.member_id
    WHERE ${activeDevice} AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = choices.category)
  )`;
  const body = JSON.stringify(payload);
  await db.query('DELETE FROM push_jobs WHERE tag = ? AND expires_at <= ?', [payload.tag, now]);
  await db.query(`${devices}
    UPDATE push_jobs SET category = targets.category, payload = json_set(?, '$.memberId', push_jobs.member_id),
      version = version + 1
    FROM targets WHERE push_jobs.subscription_id = targets.id AND push_jobs.tag = ? AND targets.rank = 1
  `, [choices, now, now, body, payload.tag]);
  await db.query(`${devices}
    INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
    SELECT targets.id, targets.member_id, category, ?, json_set(?, '$.memberId', targets.member_id), ?, ?, ?
    FROM targets WHERE rank = 1 AND NOT EXISTS (
      SELECT 1 FROM push_jobs j WHERE j.subscription_id = targets.id AND j.tag = ?
    )
  `, [choices, now, now, payload.tag, body, now, now + hour, now, payload.tag]);
}

interface CheckinSchedule {
  time_zone: string;
  checkin_first: string;
  checkin_second: string;
}

interface Device extends CheckinSchedule {
  id: number;
  session_hash: string;
  categories: string;
  quiet_from: string | null;
  quiet_until: string | null;
  snooze_until: number | null;
}

function deviceStatus(device: Device) {
  const { quiet_from, quiet_until, checkin_first, checkin_second, snooze_until } = device;
  return {
    categories: JSON.parse(device.categories) as NotificationCategory[],
    timing: {
      quietHours: quiet_from !== null && quiet_until !== null ? { from: quiet_from, until: quiet_until } : null,
      checkinTimes: [checkin_first, checkin_second],
      snoozeUntil: snooze_until !== null && snooze_until > Date.now() ? snooze_until : null,
    },
  };
}

async function registeredDevice(db: EntityManager, url: string) {
  const now = Date.now();
  const [device] = await db.query<Device[]>(`
    SELECT p.* ${deviceJoins} WHERE p.transport = 'web' AND p.endpoint = ? AND ${activeDevice}
  `, [url, now, now]);
  return device;
}

interface NativeDevice extends Device {
  binding_id: string;
  fcm_token: string;
  expires_at: number;
}

async function nativeDevice(db: EntityManager, hash: string | null) {
  const now = Date.now();
  const [device] = await db.query<NativeDevice[]>(`
    SELECT p.id, p.session_hash, p.categories, p.binding_id, p.fcm_token,
      p.time_zone, p.quiet_from, p.quiet_until, p.snooze_until, p.checkin_first, p.checkin_second,
      MIN(s.expires_at, COALESCE(p.expires_at, s.expires_at)) AS expires_at
    ${deviceJoins} WHERE p.transport = 'fcm' AND p.session_hash = ? AND ${activeDevice}
  `, [hash, now, now]);
  return device;
}

function registrationToken(token: unknown) {
  if (typeof token !== 'string' || token.length > 4096 || !/^[A-Za-z0-9_.:-]+$/.test(token)) {
    throw new BadRequestException('Invalid Android notification token.');
  }
  return token;
}

function preference(body: Record<string, unknown>) {
  const category = body.category === 'all' ? 'all' as const
    : body.category === 'essentials' ? 'essentials' as const
    : categories.find(option => option === body.category);
  if (!category) throw new BadRequestException('Choose a valid notification category.');
  return { category, enabled: flag(body.enabled, 'Notification setting'), timeZone: optionalTimeZone(body.timeZone) };
}

function selectedCategories(device: Device | undefined, category: NotificationCategory | 'all' | 'essentials', enabled: boolean) {
  const previous = device ? JSON.parse(device.categories) as NotificationCategory[] : [];
  const matches = (option: NotificationCategory) =>
    category === 'all' || (category === 'essentials' ? essentials.includes(option) : option === category);
  return categories.filter(option => matches(option) ? enabled : previous.includes(option));
}

function sameNotificationMember(request: Request, memberId: number) {
  if (request.get('X-Notification-Member-Id') !== String(memberId)) {
    throw new ConflictException('The signed-in account changed.');
  }
}

async function freeStaleNativeToken(db: EntityManager, token: string, hash: string | null) {
  const now = Date.now();
  const [owner] = await db.query<{ id: number }[]>(`
    SELECT p.id ${deviceJoins} WHERE p.transport = 'fcm' AND p.fcm_token = ? AND p.session_hash <> ? AND ${activeDevice}
  `, [token, hash, now, now]);
  if (owner) throw new ConflictException('Android notifications are registered to another session.');
  await db.query("DELETE FROM push_subscriptions WHERE transport = 'fcm' AND fcm_token = ? AND session_hash <> ?", [token, hash]);
}

async function updateNativeDevice(db: EntityManager, device: NativeDevice, token: string, timeZone?: string, selected?: NotificationCategory[]) {
  if (device.fcm_token !== token) {
    await freeStaleNativeToken(db, token, device.session_hash);
    // In-flight jobs for the old token cannot acknowledge the new registration's jobs.
    await db.query(`UPDATE push_jobs SET version = version + 1, available_at = MAX(?, deliver_at), attempts = 0
      WHERE subscription_id = ? AND attempts > 0`, [Date.now(), device.id]);
  }
  const savedCategories = selected ? JSON.stringify(selected) : device.categories;
  await db.query('UPDATE push_subscriptions SET fcm_token = ?, time_zone = COALESCE(?, time_zone), categories = ? WHERE id = ?',
    [token, timeZone ?? null, savedCategories, device.id]);
  if (selected) {
    await db.query("DELETE FROM push_jobs WHERE subscription_id = ? AND category <> 'test' AND category NOT IN (SELECT value FROM json_each(?))",
      [device.id, savedCategories]);
  }
  return { ...device, categories: savedCategories };
}

interface JobDelivery extends JobContent {
  id: number;
  session_hash: string;
  subscription_id: number;
  attempts: number;
  version: number;
}

type WebDelivery = JobDelivery & { transport: 'web'; endpoint: string; p256dh: string; auth: string };
type FcmDelivery = JobDelivery & { transport: 'fcm'; fcm_token: string; binding_id: string };
type Delivery = WebDelivery | FcmDelivery;

function retryDelay(value: string | null, now: number) {
  if (value === null) return 0;
  const time = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(time) ? time : 0;
}

@Injectable()
export class Notifications implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly fcm = configuredFcm();
  private keyPair?: Promise<VapidKeys>;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;
  isDirectFocused = (_sessionHash: string, _senderId: number) => false;

  constructor(private readonly database: Database) {}

  get nativeAvailable() {
    return Boolean(this.fcm);
  }

  async nativeChatDestinations(db: EntityManager, messageId: number, soundId: string) {
    if (!this.nativeAvailable) return new Set<string>();
    // Snapshot the device jobs before the dispatcher can deliver or remove them.
    const rows = await db.query<{ id: number; session_hash: string; category: string; chat_peer_id: number | null }[]>(`
      SELECT j.id, p.session_hash, j.category, j.chat_peer_id FROM push_jobs j JOIN push_subscriptions p ON p.id = j.subscription_id
      WHERE p.transport = 'fcm' AND j.tag IN ('crew-chat', ?, ?, ?) AND json_extract(j.payload, '$.soundId') = ?
    `, [`direct-${messageId}`, `announcement-${messageId}`, `mention-${messageId}`, soundId]);
    const sessions = new Set<string>();
    for (const row of rows) {
      if (row.category === 'direct' && row.chat_peer_id !== null && this.isDirectFocused(row.session_hash, row.chat_peer_id)) {
        await db.query('DELETE FROM push_jobs WHERE id = ?', [row.id]);
      } else sessions.add(row.session_hash);
    }
    return sessions;
  }

  private deviceParams(now: number) {
    return [now, now, rootUsername, this.database.rootCredential?.id ?? null];
  }

  async memberNotificationStatus(db: EntityManager) {
    const rows = await db.query<{ member_id: number; device_count: number; categories: string }[]>(`
      SELECT p.member_id, COUNT(DISTINCT p.id) AS device_count,
        json_group_array(DISTINCT preference.value) FILTER (WHERE preference.value <> 'connection-reminder') AS categories
      ${deviceJoins}
      CROSS JOIN json_each(p.categories) preference
      WHERE ${eligibleDevice} AND ${optedInCategory}
      GROUP BY p.member_id
    `, this.deviceParams(Date.now()));
    return new Map(rows.map(row => [row.member_id, {
      categories: JSON.parse(row.categories) as NotificationCategory[],
      deviceCount: row.device_count,
    }]));
  }

  async claimPrompt(db: EntityManager, memberId: number) {
    const now = Date.now();
    const [claimed] = await db.query<{ id: number }[]>(`
      UPDATE members SET notification_prompt_at = ?
      WHERE id = ? AND setup_required = 0 AND setup_on_next_open = 0
        AND (notification_prompt_at IS NULL OR notification_prompt_at <= ?)
        AND NOT EXISTS (SELECT 1 ${deviceJoins} WHERE p.member_id = members.id AND ${eligibleDevice} AND ${optedIn})
      RETURNING id
    `, [now, memberId, now - 7 * day, ...this.deviceParams(now)]);
    return { show: Boolean(claimed) };
  }

  async queueTest(db: EntityManager, memberId: number) {
    const now = Date.now();
    const tag = `test-${randomUUID()}`;
    const payload = JSON.stringify({
      title: 'Test notification', body: 'This is a test from a Virtue Crew admin.', url: '/chat', tag, memberId,
    });
    const jobs = await db.query<{ id: number }[]>(`
      INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
      SELECT p.id, p.member_id, 'test', ?, ?, ?, ?, ?
      ${deviceJoins} WHERE p.member_id = ? AND ${eligibleDevice} AND ${optedIn}
      RETURNING id
    `, [tag, payload, now, now + hour, now, memberId, ...this.deviceParams(now)]);
    return { queued: jobs.length };
  }

  keys() {
    this.keyPair ??= this.database.run(async db => {
      type Identity = { public_key: string; private_key: string };
      let [keys] = await db.query<Identity[]>('SELECT public_key, private_key FROM push_identity WHERE id = 1');
      if (!keys) {
        const { publicKey, privateKey } = generateVAPIDKeys();
        await db.query('INSERT INTO push_identity VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING', [publicKey, privateKey]);
        [keys] = await db.query<Identity[]>('SELECT public_key, private_key FROM push_identity WHERE id = 1');
      }
      return { publicKey: keys.public_key, privateKey: keys.private_key };
    }).catch(error => {
      this.keyPair = undefined;
      throw error;
    });
    return this.keyPair;
  }

  onApplicationBootstrap() {
    this.timer = setInterval(() => {
      if (!this.running) {
        this.running = this.deliverPending().catch(() => {
          console.error('Notification delivery polling failed.');
        }).finally(() => { this.running = undefined; });
      }
    }, 3_000);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
  }

  async deliverPending() {
    await this.database.run(db => db.transaction(async tx => {
      const now = Date.now();
      await tx.query(`DELETE FROM push_subscriptions WHERE NOT EXISTS (
        SELECT 1 ${deviceJoins} WHERE p.id = push_subscriptions.id AND ${eligibleDevice}
      )`, this.deviceParams(now));
      await tx.query('DELETE FROM push_jobs WHERE expires_at <= ? OR (attempts >= ? AND available_at <= ?)',
        [now, maxAttempts, now]);
      await this.queueCheckin(tx, now);
      await this.expandReminders(tx, now);
      await settleConnectionReminders(tx, now);
      await this.discardSuppressed(tx, now);
    }));
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => this.drain()));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  private async expandReminders(tx: EntityManager, now: number, deviceId?: number) {
    const reminders = await tx.query<(JobContent & { id: number })[]>(`
      SELECT * FROM push_jobs WHERE subscription_id IS NULL AND available_at <= ?
      ${deviceId === undefined ? '' : 'AND member_id = (SELECT member_id FROM push_subscriptions WHERE id = ?)'} ORDER BY available_at
      ${deviceId === undefined ? 'LIMIT 100' : ''}
    `, deviceId === undefined ? [now] : [now, deviceId]);
    for (const reminder of reminders) {
      await queueDevices(tx, reminder, now);
      await tx.query('DELETE FROM push_jobs WHERE id = ?', [reminder.id]);
    }
  }

  private async discardSuppressed(tx: EntityManager, now: number, deviceId?: number) {
    await tx.query(`DELETE FROM push_jobs WHERE id IN (
      SELECT j.id FROM push_subscriptions p JOIN push_jobs j ON j.subscription_id = p.id
      WHERE j.deliver_at <= ? AND (p.quiet_from IS NOT NULL OR p.snooze_until IS NOT NULL)
        AND ${timingSuppressed} ${deviceId === undefined ? '' : 'AND p.id = ?'}
    )`, deviceId === undefined ? [now, now] : [now, now, deviceId]);
  }

  private async queueCheckin(tx: EntityManager, now: number, deviceId?: number) {
    const subscribed = `FROM push_subscriptions p WHERE ${checkinOptedIn} ${deviceId === undefined ? '' : 'AND p.id = ?'}`;
    const filter = deviceId === undefined ? [] : [deviceId];
    const schedules = await tx.query<CheckinSchedule[]>(`
      SELECT DISTINCT p.time_zone, p.checkin_first, p.checkin_second ${subscribed}
    `, filter);
    for (const { time_zone, checkin_first, checkin_second } of schedules) {
      const localNow = wallMinute(now, time_zone);
      for (const time of [checkin_first, checkin_second]) {
        const elapsed = ((localNow - clockMinute(time) * minute) % day + day) % day;
        if (elapsed >= checkinWindow) continue;
        const localSlot = localNow - elapsed;
        const slot = Math.floor(now / minute) * minute - elapsed;
        const tag = `checkin-${slot}`;
        const payload: NotificationPayload = {
          title: 'Daily check-in', body: 'Take a moment to check in with your crew.', url: '/chat', tag,
        };
        // Record the local slot even if delivery is suppressed or the wall time repeats.
        const unclaimed = `${subscribed} AND p.time_zone = ? AND p.checkin_first = ? AND p.checkin_second = ?
          AND NOT EXISTS (SELECT 1 FROM push_checkin_slots c WHERE c.session_hash = p.session_hash AND c.slot = ?)`;
        const match = [...filter, time_zone, checkin_first, checkin_second, localSlot];
        await tx.query(`
          INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
          SELECT p.id, p.member_id, 'checkin', ?, json_set(?, '$.memberId', p.member_id), ?, ?, ? ${unclaimed}
        `, [tag, JSON.stringify(payload), slot, slot + checkinWindow, now, ...match]);
        await tx.query(`
          INSERT INTO push_checkin_slots(session_hash, slot) SELECT p.session_hash, ? ${unclaimed}
        `, [localSlot, ...match]);
      }
    }
  }

  async updateTiming(db: EntityManager, device: Device, body: Record<string, unknown>, now: number) {
    const quiet = body.quietHours === undefined ? undefined : quietHours(body.quietHours);
    const times = body.checkinTimes === undefined ? undefined : checkinTimes(body.checkinTimes);
    let snooze = device.snooze_until;
    if (body.pauseHours !== undefined) {
      const hours = body.pauseHours;
      if ((hours !== 1 && hours !== 24) || body.snoozeUntil !== undefined) {
        throw new BadRequestException('Choose a one-hour or 24-hour pause.');
      }
      snooze = now + hours * hour;
    } else if (body.snoozeUntil !== undefined) {
      snooze = snoozeUntil(body.snoozeUntil, now);
    } else if (quiet === undefined && times === undefined) {
      throw new BadRequestException('Choose a notification timing setting.');
    }
    const [first, second] = times ?? [device.checkin_first, device.checkin_second];
    // Consume a due slot under the old settings before a change can make it eligible again.
    await this.queueCheckin(db, now, device.id);
    await this.expandReminders(db, now, device.id);
    await settleConnectionReminders(db, now);
    await this.discardSuppressed(db, now, device.id);
    if (first !== device.checkin_first || second !== device.checkin_second) {
      const localNow = wallMinute(now, device.time_zone);
      for (const time of [first, second]) {
        if ([device.checkin_first, device.checkin_second].includes(time)) continue;
        const elapsed = ((localNow - clockMinute(time) * minute) % day + day) % day;
        // Newly selected times start prospectively instead of creating catch-up alerts.
        if (elapsed < checkinWindow) {
          await db.query(`INSERT OR IGNORE INTO push_checkin_slots(session_hash, slot)
            SELECT session_hash, ? FROM push_subscriptions WHERE id = ?`, [localNow - elapsed, device.id]);
        }
      }
      const pending = await db.query<{ id: number; deliver_at: number }[]>(
        "SELECT id, deliver_at FROM push_jobs WHERE subscription_id = ? AND category = 'checkin'", [device.id],
      );
      const validMinutes = [clockMinute(first), clockMinute(second)];
      for (const job of pending) {
        if (!validMinutes.includes(localClockMinute(job.deliver_at, device.time_zone))) {
          await db.query('DELETE FROM push_jobs WHERE id = ?', [job.id]);
        }
      }
    }
    const [saved] = await db.query<Device[]>(`
      UPDATE push_subscriptions SET quiet_from = ?, quiet_until = ?, checkin_first = ?, checkin_second = ?, snooze_until = ?
      WHERE id = ? RETURNING *
    `, [quiet === undefined ? device.quiet_from : quiet?.from ?? null,
      quiet === undefined ? device.quiet_until : quiet?.until ?? null, first, second, snooze, device.id]);
    return deviceStatus(saved);
  }

  private async drain() {
    for (let i = 0; i < 10 && !this.stopping; i++) {
      const job = await this.claim();
      if (!job) return;
      await this.deliver(job);
    }
  }

  private claim() {
    return this.database.run(db => db.transaction(async tx => {
      const now = Date.now();
      const [job] = await tx.query<Delivery[]>(`
        SELECT j.*, p.transport, p.endpoint, p.p256dh, p.auth, p.session_hash, p.fcm_token, p.binding_id
        ${deviceJoins} JOIN push_jobs j ON j.subscription_id = p.id
        WHERE j.available_at <= ? AND j.expires_at > ? AND ${eligibleJob} AND (p.transport = 'web' OR ?)
        ORDER BY j.available_at, j.id LIMIT 1
      `, [now, now, ...this.deviceParams(now), Number(this.nativeAvailable)]);
      if (job) {
        await tx.query('UPDATE push_jobs SET available_at = ?, attempts = attempts + 1, version = version + 1 WHERE id = ?',
          [now + leaseDuration, job.id]);
        job.version++;
        job.attempts++;
      }
      return job;
    }));
  }

  private async deliver(job: Delivery) {
    const match = [job.id, job.version];
    const keys = job.transport === 'web' ? await this.keys() : undefined;
    const accessToken = job.transport === 'fcm' ? await this.fcm?.accessToken() : undefined;
    const binding = job.transport === 'fcm' ? [job.fcm_token, job.binding_id] : [null, null];
    const send = await this.database.run(async db => {
      // Start the provider request under the same serialization as the final eligibility check.
      const now = Date.now();
      const [current] = await db.query<{ expires_at: number; matching_binding: number }[]>(`
        SELECT CASE WHEN p.transport = 'fcm' THEN MIN(j.expires_at, s.expires_at, COALESCE(p.expires_at, s.expires_at))
          ELSE j.expires_at END AS expires_at,
          (p.fcm_token IS ? AND p.binding_id IS ?) AS matching_binding
        ${deviceJoins} JOIN push_jobs j ON j.subscription_id = p.id AND j.member_id = p.member_id
        WHERE j.id = ? AND j.version = ? AND p.transport = ? AND j.expires_at > ? AND ${eligibleJob}
          AND ${chatEligible} AND ${spontaneousEligible('?')} AND ${personalReminderEligible} AND NOT ${timingSuppressed}
      `, [...binding, ...match, job.transport, now, ...this.deviceParams(now), now, now]);
      if (this.stopping) return;
      const payload = JSON.parse(job.payload) as NotificationPayload;
      // New native chat jobs chose their sound owner when queued; later focus must not silence both paths.
      if (!current || (!(job.transport === 'fcm' && payload.soundId) && job.category === 'direct' && job.chat_peer_id != null &&
        this.isDirectFocused(job.session_hash, job.chat_peer_id))) {
        await db.query('DELETE FROM push_jobs WHERE id = ? AND version = ?', match);
        return;
      }
      if (!current.matching_binding) return;
      const { expires_at: expiresAt } = current;
      const ttl = Math.floor((expiresAt - now) / 1000);
      if (ttl <= 0) return;
      if (job.transport === 'web') return { expiresAt, response: this.sendWeb(job, keys!, ttl) };
      if (!accessToken || !this.fcm) return { expiresAt, response: Promise.resolve({ status: 0, retryAfter: null } as PushResult) };
      const response = this.fcm.send(accessToken, job.fcm_token, {
        bindingId: job.binding_id,
        memberId: String(job.member_id),
        expiresAt: String(expiresAt),
        url: payload.url,
        tag: payload.tag,
        title: 'Virtue Crew',
        body: 'Open Virtue Crew to check for updates.',
      }, ttl);
      return { expiresAt, response };
    });
    if (!send) return;
    const result = await send.response;

    await this.database.run(async db => {
      if (result.unregistered && job.transport === 'fcm') {
        await db.query("DELETE FROM push_subscriptions WHERE id = ? AND transport = 'fcm' AND fcm_token = ? AND binding_id = ?",
          [job.subscription_id, job.fcm_token, job.binding_id]);
      } else if (result.unregistered && job.transport === 'web') {
        await db.query("DELETE FROM push_subscriptions WHERE id = ? AND transport = 'web' AND p256dh = ? AND auth = ?",
          [job.subscription_id, job.p256dh, job.auth]);
      } else if ((result.status === 0 || result.status === 429 || result.status >= 500) && job.attempts < maxAttempts) {
        const now = Date.now();
        const next = now + Math.max(15_000 * 2 ** (job.attempts - 1), retryDelay(result.retryAfter, now));
        await db.query('UPDATE push_jobs SET available_at = ? WHERE id = ? AND version = ?',
          [Math.min(next, send.expiresAt), ...match]);
      } else {
        await db.query('DELETE FROM push_jobs WHERE id = ? AND version = ?', match);
      }
    });
  }

  private async sendWeb(job: WebDelivery, keys: VapidKeys, ttl: number): Promise<PushResult> {
    const topic = createHash('sha256')
      .update(['crew', 'rsvp', 'reminder'].includes(job.category) ? `${job.category}:${job.tag}` : String(job.id))
      .digest('base64url').slice(0, 32);
    let request;
    try {
      request = generateRequestDetails({
        endpoint: endpoint(job.endpoint), keys: { p256dh: job.p256dh, auth: job.auth },
      }, job.payload, {
        vapidDetails: { ...keys, subject: process.env.WEB_PUSH_SUBJECT || 'https://www.virtue-crew.com' },
        TTL: ttl,
        topic,
      });
    } catch {
      return { status: 400, retryAfter: null };
    }

    try {
      const response = await fetch(request.endpoint, {
        method: request.method, headers: request.headers, body: new Uint8Array(request.body),
        redirect: 'error', signal: AbortSignal.timeout(pushRequestTimeout),
      });
      const { status } = response;
      await response.body?.cancel();
      return { status, retryAfter: response.headers.get('retry-after'), unregistered: status === 404 || status === 410 };
    } catch {
      return { status: 0, retryAfter: null };
    }
  }
}

@Controller('notifications')
export class NotificationController {
  constructor(private readonly accounts: Accounts, private readonly notifications: Notifications) {}

  @Get('session')
  session(@Req() request: Request) {
    return this.accounts.asMember(request, async (_db, member) => ({ memberId: member.id }));
  }

  @Get('key')
  async key(@Req() request: Request) {
    await this.accounts.asMember(request, async () => undefined);
    const { publicKey } = await this.notifications.keys();
    return { publicKey };
  }

  @Post('status')
  @HttpCode(200)
  status(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async db => {
      const device = await registeredDevice(db, endpoint(object(raw).endpoint));
      if (!device) return { categories: [] };
      if (device.session_hash !== sessionHash(request)) return { categories: [], occupied: true };
      return deviceStatus(device);
    });
  }

  @Post('prompt')
  @HttpCode(200)
  prompt(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      sameNotificationMember(request, member.id);
      return this.notifications.claimPrompt(db, member.id);
    });
  }

  @Post('timing')
  @HttpCode(200)
  timing(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      if (request.get('X-Notification-Member-Id') !== String(member.id)) {
        throw new ConflictException('The signed-in account changed.');
      }
      const body = object(raw);
      const device = await registeredDevice(db, endpoint(body.endpoint));
      if (!device || device.session_hash !== sessionHash(request)) {
        throw new ConflictException('Turn on notifications on this device before changing timing.');
      }
      return this.notifications.updateTiming(db, device, body, Date.now());
    }, { transaction: true });
  }

  @Post('preferences')
  @HttpCode(200)
  update(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      sameNotificationMember(request, member.id);
      const body = object(raw);
      const { category, enabled, timeZone } = preference(body);
      const incoming = subscription(body.subscription);
      const hash = sessionHash(request);
      const device = await registeredDevice(db, incoming.endpoint);
      if (device && device.session_hash !== hash) {
        throw new ConflictException('This browser has a push subscription for another session.');
      }
      const [previous] = await db.query<Device[]>(
        "SELECT * FROM push_subscriptions WHERE transport = 'web' AND session_hash = ? AND member_id = ?", [hash, member.id],
      );
      await settleConnectionReminders(db, Date.now());
      const selected = selectedCategories(previous, category, enabled);
      if (!selected.length) {
        await db.query("DELETE FROM push_subscriptions WHERE transport = 'web' AND session_hash = ? AND member_id = ?", [hash, member.id]);
        return { categories: selected };
      }
      if (incoming.expiresAt !== null && incoming.expiresAt <= Date.now()) {
        throw new BadRequestException('The browser push subscription has expired.');
      }
      const [native] = await db.query("SELECT id FROM push_subscriptions WHERE transport = 'fcm' AND session_hash = ?", [hash]);
      if (native) throw new ConflictException('This session already has an Android notification registration.');
      await db.query("DELETE FROM push_subscriptions WHERE transport = 'web' AND endpoint = ? AND session_hash <> ?", [incoming.endpoint, hash]);
      await db.query("DELETE FROM push_subscriptions WHERE transport = 'web' AND session_hash = ? AND endpoint <> ?", [hash, incoming.endpoint]);
      await db.query(`DELETE FROM push_jobs WHERE subscription_id IN
        (SELECT id FROM push_subscriptions WHERE endpoint = ? AND (p256dh <> ? OR auth <> ?))`,
        [incoming.endpoint, incoming.p256dh, incoming.auth]);
      const [saved] = await db.query<Device[]>(`
        INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories, expires_at, time_zone,
          quiet_from, quiet_until, snooze_until, checkin_first, checkin_second)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
          categories = excluded.categories, expires_at = excluded.expires_at, time_zone = excluded.time_zone RETURNING *
      `, [incoming.endpoint, member.id, hash, incoming.p256dh, incoming.auth, JSON.stringify(selected), incoming.expiresAt,
        timeZone ?? previous?.time_zone ?? legacyTimeZone, previous?.quiet_from ?? null, previous?.quiet_until ?? null,
        previous?.snooze_until ?? null, previous?.checkin_first ?? '08:30', previous?.checkin_second ?? '18:30']);
      await db.query("DELETE FROM push_jobs WHERE subscription_id = ? AND category <> 'test' AND category NOT IN (SELECT value FROM json_each(?))",
        [saved.id, JSON.stringify(selected)]);
      return deviceStatus(saved);
    }, { transaction: true });
  }

  private nativeResponse(device?: NativeDevice) {
    const available = this.notifications.nativeAvailable;
    return device ? {
      available, ...deviceStatus(device),
      bindingId: device.binding_id, expiresAt: device.expires_at,
    } : { available, categories: [] };
  }

  @Get('native/status')
  nativeStatus(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      sameNotificationMember(request, member.id);
      return this.nativeResponse(await nativeDevice(db, sessionHash(request)));
    });
  }

  @Post('native/preferences')
  @HttpCode(200)
  nativePreferences(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      sameNotificationMember(request, member.id);
      const body = object(raw);
      const { category, enabled, timeZone } = preference(body);
      if (enabled && !this.notifications.nativeAvailable) throw new ServiceUnavailableException('Android notifications are unavailable.');
      const hash = sessionHash(request);
      const device = await nativeDevice(db, hash);
      if (device?.binding_id !== body.bindingId) throw new ConflictException('The Android notification registration changed.');
      await settleConnectionReminders(db, Date.now());
      const selected = selectedCategories(device, category, enabled);
      if (!selected.length) {
        if (device) await db.query('DELETE FROM push_subscriptions WHERE id = ?', [device.id]);
        return this.nativeResponse();
      }
      if (device) {
        const token = body.token === undefined && !enabled ? device.fcm_token : registrationToken(body.token);
        return this.nativeResponse(await updateNativeDevice(db, device, token, timeZone, selected));
      }
      const token = registrationToken(body.token);
      const [web] = await db.query("SELECT id FROM push_subscriptions WHERE transport = 'web' AND session_hash = ?", [hash]);
      if (web) throw new ConflictException('This session already has a browser push subscription.');
      await freeStaleNativeToken(db, token, hash);
      // A registration within this live session can be stale only if the device registration itself expired.
      await db.query("DELETE FROM push_subscriptions WHERE transport = 'fcm' AND session_hash = ? AND expires_at <= ?", [hash, Date.now()]);
      await db.query(`INSERT INTO push_subscriptions (transport, fcm_token, binding_id, member_id, session_hash, categories, time_zone)
        VALUES ('fcm', ?, ?, ?, ?, ?, ?)`, [token, randomUUID(), member.id, hash, JSON.stringify(selected), timeZone ?? legacyTimeZone]);
      return this.nativeResponse(await nativeDevice(db, hash));
    }, { transaction: true });
  }

  @Post('native/refresh')
  @HttpCode(200)
  nativeRefresh(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      sameNotificationMember(request, member.id);
      if (!this.notifications.nativeAvailable) throw new ServiceUnavailableException('Android notifications are unavailable.');
      const body = object(raw);
      const device = await nativeDevice(db, sessionHash(request));
      if (!device || device.binding_id !== body.bindingId) throw new ConflictException('The Android notification registration changed.');
      if (body.timeZone !== undefined && body.timeZone !== device.time_zone) await settleConnectionReminders(db, Date.now());
      return this.nativeResponse(await updateNativeDevice(db, device, registrationToken(body.token), optionalTimeZone(body.timeZone)));
    }, { transaction: true });
  }

  @Post('native/timing')
  @HttpCode(200)
  nativeTiming(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      sameNotificationMember(request, member.id);
      const body = object(raw);
      const device = await nativeDevice(db, sessionHash(request));
      if (!device || device.binding_id !== body.bindingId) throw new ConflictException('The Android notification registration changed.');
      return { ...this.nativeResponse(device), ...await this.notifications.updateTiming(db, device, body, Date.now()) };
    }, { transaction: true });
  }
}
