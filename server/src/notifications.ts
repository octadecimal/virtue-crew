import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Post, Req,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, ECDH, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { generateRequestDetails, generateVAPIDKeys, type VapidKeys } from 'web-push';
import { Accounts, sessionHash } from './auth';
import { Database } from './database';
import { flag, object } from './input';
import { blockedPair, isBlocked } from './member-boundaries';
import { rootUsername } from './root-admin';
import { day, legacyTimeZone, minute, optionalTimeZone, wallMinute } from './schedule';

const categories = ['direct', 'crew', 'mention', 'reaction', 'invitation', 'proposal', 'confirmed', 'rsvp', 'reminder', 'checkin'] as const;
export type NotificationCategory = typeof categories[number];
type JobCategory = NotificationCategory | 'test';
export interface NotificationPayload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

const hour = 60 * 60 * 1000;
const groupWindow = 10_000;
const maxAttempts = 4;
const leaseDuration = 30_000;
const requestTimeout = 8_000;
const checkinMinutes = [8 * 60 + 30, 18 * 60 + 30];
const checkinWindow = 10 * minute;

const groupedDeviceJob = "category IN ('crew', 'rsvp', 'reminder') AND subscription_id IS NOT NULL";
const activeDevice = `m.active = 1 AND s.expires_at > ?
  AND (p.expires_at IS NULL OR p.expires_at > ?)`;
const deviceJoins = `FROM push_subscriptions p JOIN sessions s ON s.token_hash = p.session_hash AND s.member_id = p.member_id
  JOIN members m ON m.id = p.member_id`;
const eligibleDevice = `${activeDevice} AND (m.username <> ? OR m.root_credential_id = ?)`;
const optedIn = `EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value IN (${categories.map(category => `'${category}'`).join(', ')}))`;
const checkinOptedIn = "EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = 'checkin')";
const eligibleJob = `${eligibleDevice} AND (CASE WHEN j.category = 'test' THEN ${optedIn}
  ELSE EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = j.category) END)`;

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

const chatCategories = "('crew', 'direct', 'mention', 'reaction')";
const targetedChat = "('direct', 'mention', 'reaction')";
const chatEligible = `(j.category NOT IN ${chatCategories} OR (
  NOT EXISTS (SELECT 1 FROM chat_mutes cm WHERE cm.member_id = j.member_id
    AND cm.peer_id = COALESCE(j.chat_peer_id, j.member_id))
  AND (j.category NOT IN ${targetedChat} OR (
    EXISTS (SELECT 1 FROM members actor WHERE actor.id = j.actor_id AND actor.active = 1)
    AND NOT ${blockedPair('j.member_id', 'j.actor_id')}
  ))
))`;

export async function cancelBlockedNotifications(db: EntityManager, memberId: number, peerId: number) {
  await db.query(`DELETE FROM push_jobs WHERE category IN ${targetedChat} AND (
    (member_id = ? AND actor_id = ?) OR (member_id = ? AND actor_id = ?)
  )`, [memberId, peerId, peerId, memberId]);
}

export async function cancelMutedNotifications(db: EntityManager, memberId: number, peerId: number) {
  await db.query(`DELETE FROM push_jobs WHERE member_id = ? AND category IN ${chatCategories}
    AND COALESCE(chat_peer_id, member_id) = ?`, [memberId, peerId]);
}

interface ChatSource {
  actorId: number;
  peerId: number | null;
}

interface JobContent {
  actor_id?: number | null;
  chat_peer_id?: number | null;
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
    WITH j AS (SELECT ? AS member_id, ? AS category, ? AS actor_id, ? AS chat_peer_id)
    INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at, actor_id, chat_peer_id)
    SELECT p.id, j.member_id, j.category, ?, ?, ?, ?, ?, j.actor_id, j.chat_peer_id
    ${deviceJoins} CROSS JOIN j WHERE p.member_id = j.member_id AND ${activeDevice} AND ${chatEligible}
      AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = j.category)
      AND NOT EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)
    ON CONFLICT(subscription_id, category, tag) WHERE ${groupedDeviceJob} DO UPDATE SET
      payload = excluded.payload, actor_id = excluded.actor_id, chat_peer_id = excluded.chat_peer_id,
      deliver_at = CASE WHEN push_jobs.attempts = 0 AND push_jobs.expires_at > ? THEN push_jobs.deliver_at ELSE excluded.deliver_at END,
      available_at = CASE WHEN push_jobs.attempts = 0 AND push_jobs.expires_at > ? THEN push_jobs.available_at ELSE excluded.available_at END,
      expires_at = excluded.expires_at, attempts = 0, version = push_jobs.version + 1
  `, [job.member_id, job.category, job.actor_id ?? null, job.chat_peer_id ?? null, job.tag, job.payload,
    job.deliver_at, job.expires_at, Math.max(now, job.deliver_at), now, now, excludedCategory, now, now]);
}

export async function queueNotification(
  db: EntityManager, memberId: number, category: NotificationCategory, payload: NotificationPayload, deliverAt?: number,
  excludedCategory: NotificationCategory | null = null, source?: ChatSource,
) {
  const now = Date.now();
  const at = deliverAt ?? (now + (category === 'crew' || category === 'rsvp' ? groupWindow : 0));
  const job: JobContent = {
    member_id: memberId,
    actor_id: source?.actorId,
    chat_peer_id: source?.peerId,
    category,
    tag: payload.tag,
    payload: JSON.stringify({ ...payload, memberId }),
    deliver_at: at,
    expires_at: at + hour,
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

export async function queueCrewChatNotification(db: EntityManager, memberId: number, actorId: number, messageId: number, mentioned: boolean) {
  const notifyMention = mentioned && !await isBlocked(db, memberId, actorId);
  const source = { actorId, peerId: null };
  if (notifyMention) {
    await queueNotification(db, memberId, 'mention', {
      title: 'New Crew chat mention', body: 'Open Crew chat to catch up.', url: '/chat', tag: `mention-${messageId}`,
    }, undefined, null, source);
  }
  return queueNotification(db, memberId, 'crew', {
    title: 'New Crew chat activity', body: 'Open Crew chat to catch up.', url: '/chat', tag: 'crew-chat',
  }, undefined, notifyMention ? 'mention' : null, source);
}

export async function invalidateNotifications(db: EntityManager, tag: string, cancel: readonly NotificationCategory[]) {
  await db.query('DELETE FROM push_jobs WHERE tag = ? AND category IN (SELECT value FROM json_each(?))',
    [tag, JSON.stringify(cancel)]);
}

interface Device {
  id: number;
  session_hash: string;
  categories: string;
}

async function registeredDevice(db: EntityManager, url: string) {
  const now = Date.now();
  const [device] = await db.query<Device[]>(`
    SELECT p.id, p.session_hash, p.categories ${deviceJoins} WHERE p.endpoint = ? AND ${activeDevice}
  `, [url, now, now]);
  return device;
}

interface Delivery extends JobContent {
  id: number;
  endpoint: string;
  session_hash: string;
  subscription_id: number;
  p256dh: string;
  auth: string;
  attempts: number;
  version: number;
}

function retryDelay(value: string | null, now: number) {
  if (value === null) return 0;
  const time = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(time) ? time : 0;
}

@Injectable()
export class Notifications implements OnApplicationBootstrap, OnModuleDestroy {
  private keyPair?: Promise<VapidKeys>;
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopping = false;
  isDirectFocused = (_sessionHash: string, _senderId: number) => false;

  constructor(private readonly database: Database) {}

  private deviceParams(now: number) {
    return [now, now, rootUsername, this.database.rootCredential?.id ?? null];
  }

  async enabledMembers(db: EntityManager) {
    const rows = await db.query<{ member_id: number }[]>(`
      SELECT DISTINCT p.member_id ${deviceJoins} WHERE ${eligibleDevice} AND ${optedIn}
    `, this.deviceParams(Date.now()));
    return new Set(rows.map(row => row.member_id));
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
      const reminders = await tx.query<(JobContent & { id: number })[]>(`
        SELECT * FROM push_jobs WHERE subscription_id IS NULL AND available_at <= ? ORDER BY available_at LIMIT 100
      `, [now]);
      for (const reminder of reminders) {
        await queueDevices(tx, reminder, now);
        await tx.query('DELETE FROM push_jobs WHERE id = ?', [reminder.id]);
      }
    }));
    const results = await Promise.allSettled(Array.from({ length: 4 }, () => this.drain()));
    const failure = results.find(result => result.status === 'rejected');
    if (failure) throw failure.reason;
  }

  private async queueCheckin(tx: EntityManager, now: number) {
    // The current delivery transaction removed ineligible subscriptions before reaching this step.
    const zones = await tx.query<{ time_zone: string }[]>(`
      SELECT DISTINCT p.time_zone FROM push_subscriptions p WHERE ${checkinOptedIn}
    `);
    for (const { time_zone } of zones) {
      const localNow = wallMinute(now, time_zone);
      const date = Math.floor(localNow / day) * day;
      const localSlot = checkinMinutes.map(time => date + time * minute)
        .find(time => localNow >= time && localNow < time + checkinWindow);
      if (localSlot === undefined) continue;

      const slot = Math.floor(now / minute) * minute - (localNow - localSlot);
      const tag = `checkin-${slot}`;
      const payload: NotificationPayload = {
        title: 'Daily check-in', body: 'Take a moment to check in with your crew.', url: '/chat', tag,
      };
      // Keep the local slot per session so time zone changes and subscription replacement cannot replay it.
      const unclaimed = `FROM push_subscriptions p WHERE p.time_zone = ? AND ${checkinOptedIn}
        AND NOT EXISTS (SELECT 1 FROM push_checkin_slots c WHERE c.session_hash = p.session_hash AND c.slot = ?)`;
      await tx.query(`
        INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
        SELECT p.id, p.member_id, 'checkin', ?, json_set(?, '$.memberId', p.member_id), ?, ?, ? ${unclaimed}
      `, [tag, JSON.stringify(payload), slot, slot + checkinWindow, now, time_zone, localSlot]);
      await tx.query(`
        INSERT INTO push_checkin_slots(session_hash, slot) SELECT p.session_hash, ? ${unclaimed}
      `, [localSlot, time_zone, localSlot]);
    }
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
        SELECT j.*, p.endpoint, p.p256dh, p.auth, p.session_hash
        ${deviceJoins} JOIN push_jobs j ON j.subscription_id = p.id
        WHERE j.available_at <= ? AND j.expires_at > ? AND ${eligibleJob}
        ORDER BY j.available_at, j.id LIMIT 1
      `, [now, now, ...this.deviceParams(now)]);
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
    const keys = await this.keys();
    const ttl = Math.floor((job.expires_at - Date.now()) / 1000);
    if (ttl <= 0) return;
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
      await this.database.run(db => db.query('DELETE FROM push_jobs WHERE id = ? AND version = ?', match));
      return;
    }

    let status = 0;
    let retryAfter = null;
    try {
      const send = await this.database.run(async db => {
        // Start the external request under the same serialization as the final eligibility check.
        const now = Date.now();
        const [current] = await db.query<{ id: number }[]>(`
          SELECT j.id ${deviceJoins} JOIN push_jobs j ON j.subscription_id = p.id
          WHERE j.id = ? AND j.version = ? AND j.expires_at > ? AND ${eligibleJob} AND ${chatEligible}
        `, [...match, now, ...this.deviceParams(now)]);
        if (this.stopping) return;
        if (!current || (job.category === 'direct' && job.chat_peer_id != null &&
          this.isDirectFocused(job.session_hash, job.chat_peer_id))) {
          await db.query('DELETE FROM push_jobs WHERE id = ? AND version = ?', match);
          return;
        }
        const response = fetch(request.endpoint, {
          method: request.method, headers: request.headers, body: new Uint8Array(request.body),
          redirect: 'error', signal: AbortSignal.timeout(requestTimeout),
        }).catch(() => null);
        return { response };
      });
      if (!send) return;
      const response = await send.response;
      if (!response) throw new Error('Push transport failed.');
      status = response.status;
      retryAfter = response.headers.get('retry-after');
      await response.body?.cancel();
    } catch {
      // A transport failure leaves the job eligible for a bounded retry.
    }

    await this.database.run(async db => {
      if (status === 404 || status === 410) {
        await db.query(`DELETE FROM push_subscriptions WHERE id = ? AND p256dh = ? AND auth = ?`,
          [job.subscription_id, job.p256dh, job.auth]);
      } else if ((status === 0 || status === 429 || status >= 500) && job.attempts < maxAttempts) {
        const now = Date.now();
        const next = now + Math.max(15_000 * 2 ** (job.attempts - 1), retryDelay(retryAfter, now));
        await db.query('UPDATE push_jobs SET available_at = ? WHERE id = ? AND version = ?',
          [Math.min(next, job.expires_at), ...match]);
      } else {
        await db.query('DELETE FROM push_jobs WHERE id = ? AND version = ?', match);
      }
    });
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
      return { categories: JSON.parse(device.categories) as NotificationCategory[] };
    });
  }

  @Post('prompt')
  @HttpCode(200)
  prompt(@Req() request: Request) {
    return this.accounts.asMember(request, async (db, member) => {
      if (request.get('X-Notification-Member-Id') !== String(member.id)) {
        throw new ConflictException('The signed-in account changed.');
      }
      return this.notifications.claimPrompt(db, member.id);
    });
  }

  @Post('preferences')
  @HttpCode(200)
  update(@Req() request: Request, @Body() raw: unknown) {
    return this.accounts.asMember(request, async (db, member) => {
      if (request.get('X-Notification-Member-Id') !== String(member.id)) {
        throw new ConflictException('The signed-in account changed.');
      }
      const body = object(raw);
      const category = body.category === 'all' ? 'all' : categories.find(option => option === body.category);
      if (!category) throw new BadRequestException('Choose a valid notification category.');
      const enabled = flag(body.enabled, 'Notification setting');
      const timeZone = optionalTimeZone(body.timeZone);
      const incoming = subscription(body.subscription);
      const hash = sessionHash(request);
      const device = await registeredDevice(db, incoming.endpoint);
      if (device && device.session_hash !== hash) {
        throw new ConflictException('This browser has a push subscription for another session.');
      }
      const current = device ? JSON.parse(device.categories) as NotificationCategory[] : [];
      const selected = categories.filter(option => (category === 'all' || option === category) ? enabled : current.includes(option));
      if (!selected.length) {
        await db.query('DELETE FROM push_subscriptions WHERE session_hash = ? AND endpoint = ?', [hash, incoming.endpoint]);
        return { categories: selected };
      }
      if (incoming.expiresAt !== null && incoming.expiresAt <= Date.now()) {
        throw new BadRequestException('The browser push subscription has expired.');
      }
      const [previous] = timeZone ? [] : await db.query<{ time_zone: string }[]>(
        'SELECT time_zone FROM push_subscriptions WHERE session_hash = ?', [hash],
      );
      await db.query('DELETE FROM push_subscriptions WHERE endpoint = ? AND session_hash <> ?', [incoming.endpoint, hash]);
      await db.query('DELETE FROM push_subscriptions WHERE session_hash = ? AND endpoint <> ?', [hash, incoming.endpoint]);
      await db.query(`DELETE FROM push_jobs WHERE subscription_id IN
        (SELECT id FROM push_subscriptions WHERE endpoint = ? AND (p256dh <> ? OR auth <> ?))`,
        [incoming.endpoint, incoming.p256dh, incoming.auth]);
      const [saved] = await db.query<{ id: number }[]>(`
        INSERT INTO push_subscriptions(endpoint, member_id, session_hash, p256dh, auth, categories, expires_at, time_zone)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth,
          categories = excluded.categories, expires_at = excluded.expires_at, time_zone = excluded.time_zone RETURNING id
      `, [incoming.endpoint, member.id, hash, incoming.p256dh, incoming.auth, JSON.stringify(selected), incoming.expiresAt,
        timeZone ?? previous?.time_zone ?? legacyTimeZone]);
      await db.query("DELETE FROM push_jobs WHERE subscription_id = ? AND category <> 'test' AND category NOT IN (SELECT value FROM json_each(?))",
        [saved.id, JSON.stringify(selected)]);
      return { categories: selected };
    }, { transaction: true });
  }
}
