import {
  BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Injectable, Post, Req, ServiceUnavailableException,
  type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import type { Request } from 'express';
import { createHash, ECDH, randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { generateRequestDetails, generateVAPIDKeys, type VapidKeys } from 'web-push';
import { Accounts, sessionHash } from './auth';
import { Database } from './database';
import { configuredFcm, pushRequestTimeout, type PushResult } from './fcm';
import { flag, object } from './input';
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

interface JobContent {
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
    INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at)
    SELECT p.id, p.member_id, ?, ?, ?, ?, ?, ?
    ${deviceJoins} WHERE p.member_id = ? AND ${activeDevice}
      AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)
      AND NOT EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = ?)
    ON CONFLICT(subscription_id, category, tag) WHERE ${groupedDeviceJob} DO UPDATE SET
      payload = excluded.payload,
      deliver_at = CASE WHEN push_jobs.attempts = 0 AND push_jobs.expires_at > ? THEN push_jobs.deliver_at ELSE excluded.deliver_at END,
      available_at = CASE WHEN push_jobs.attempts = 0 AND push_jobs.expires_at > ? THEN push_jobs.available_at ELSE excluded.available_at END,
      expires_at = excluded.expires_at, attempts = 0, version = push_jobs.version + 1
  `, [job.category, job.tag, job.payload, job.deliver_at, job.expires_at, Math.max(now, job.deliver_at),
    job.member_id, now, now, job.category, excludedCategory, now, now]);
}

export async function queueNotification(
  db: EntityManager, memberId: number, category: NotificationCategory, payload: NotificationPayload, deliverAt?: number,
  excludedCategory: NotificationCategory | null = null,
) {
  const now = Date.now();
  const at = deliverAt ?? (now + (category === 'crew' || category === 'rsvp' ? groupWindow : 0));
  const job: JobContent = {
    member_id: memberId,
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

export async function queueCrewChatNotification(db: EntityManager, memberId: number, messageId: number, mentioned: boolean) {
  if (mentioned) {
    await queueNotification(db, memberId, 'mention', {
      title: 'New Crew chat mention', body: 'Open Crew chat to catch up.', url: '/chat', tag: `mention-${messageId}`,
    });
  }
  return queueNotification(db, memberId, 'crew', {
    title: 'New Crew chat activity', body: 'Open Crew chat to catch up.', url: '/chat', tag: 'crew-chat',
  }, undefined, mentioned ? 'mention' : null);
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
    SELECT p.id, p.session_hash, p.categories ${deviceJoins} WHERE p.transport = 'web' AND p.endpoint = ? AND ${activeDevice}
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
  const category = body.category === 'all' ? 'all' as const : categories.find(option => option === body.category);
  if (!category) throw new BadRequestException('Choose a valid notification category.');
  return { category, enabled: flag(body.enabled, 'Notification setting'), timeZone: optionalTimeZone(body.timeZone) };
}

function selectedCategories(device: Device | undefined, category: NotificationCategory | 'all', enabled: boolean) {
  const previous = device ? JSON.parse(device.categories) as NotificationCategory[] : [];
  return categories.filter(option => (category === 'all' || option === category) ? enabled : previous.includes(option));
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
    const payload = JSON.parse(job.payload) as NotificationPayload;
    const sender = job.category === 'direct' && /^\/chat\/dm\/(\d+)$/.exec(payload.url);
    const match = [job.id, job.version];
    const keys = job.transport === 'web' ? await this.keys() : undefined;
    const accessToken = job.transport === 'fcm' ? await this.fcm?.accessToken() : undefined;
    // Credentials may take time to load while a session, device token or preference changes.
    const binding = job.transport === 'fcm' ? [job.fcm_token, job.binding_id] : [null, null];
    const [current] = await this.database.run(db => db.query<{ expires_at: number }[]>(`
      SELECT MIN(j.expires_at, s.expires_at, COALESCE(p.expires_at, s.expires_at)) AS expires_at
      ${deviceJoins} JOIN push_jobs j ON j.subscription_id = p.id AND j.member_id = p.member_id
      WHERE j.id = ? AND j.version = ? AND p.transport = ? AND p.fcm_token IS ? AND p.binding_id IS ? AND ${eligibleJob}
    `, [...match, job.transport, ...binding, ...this.deviceParams(Date.now())]));
    if (!current || this.stopping) return;
    if (sender && this.isDirectFocused(job.session_hash, Number(sender[1]))) {
      await this.database.run(db => db.query('DELETE FROM push_jobs WHERE id = ? AND version = ?', match));
      return;
    }
    const expiresAt = job.transport === 'fcm' ? current.expires_at : job.expires_at;
    const ttl = Math.floor((expiresAt - Date.now()) / 1000);
    if (ttl <= 0) return;
    let result: PushResult;
    if (job.transport === 'fcm') {
      result = accessToken && this.fcm ? await this.fcm.send(accessToken, job.fcm_token, {
        bindingId: job.binding_id,
        memberId: String(job.member_id),
        expiresAt: String(expiresAt),
        url: payload.url,
        tag: payload.tag,
        title: 'Virtue Crew',
        body: 'Open Virtue Crew to check for updates.',
      }, ttl) : { status: 0, retryAfter: null };
    } else {
      result = await this.sendWeb(job, keys!, ttl);
    }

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
          [Math.min(next, expiresAt), ...match]);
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
      return { categories: JSON.parse(device.categories) as NotificationCategory[] };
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
      const selected = selectedCategories(device, category, enabled);
      if (!selected.length) {
        await db.query("DELETE FROM push_subscriptions WHERE transport = 'web' AND session_hash = ? AND endpoint = ?", [hash, incoming.endpoint]);
        return { categories: selected };
      }
      if (incoming.expiresAt !== null && incoming.expiresAt <= Date.now()) {
        throw new BadRequestException('The browser push subscription has expired.');
      }
      const [native] = await db.query("SELECT id FROM push_subscriptions WHERE transport = 'fcm' AND session_hash = ?", [hash]);
      if (native) throw new ConflictException('This session already has an Android notification registration.');
      const [previous] = timeZone ? [] : await db.query<{ time_zone: string }[]>(
        "SELECT time_zone FROM push_subscriptions WHERE transport = 'web' AND session_hash = ?", [hash],
      );
      await db.query("DELETE FROM push_subscriptions WHERE transport = 'web' AND endpoint = ? AND session_hash <> ?", [incoming.endpoint, hash]);
      await db.query("DELETE FROM push_subscriptions WHERE transport = 'web' AND session_hash = ? AND endpoint <> ?", [hash, incoming.endpoint]);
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

  private nativeResponse(device?: NativeDevice) {
    const available = this.notifications.nativeAvailable;
    return device ? {
      available, categories: JSON.parse(device.categories) as NotificationCategory[],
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
      return this.nativeResponse(await updateNativeDevice(db, device, registrationToken(body.token), optionalTimeZone(body.timeZone)));
    }, { transaction: true });
  }
}
