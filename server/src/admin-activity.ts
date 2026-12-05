import { BadRequestException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { object, trimmed } from './input';

const retention = 90 * 24 * 60 * 60 * 1000;
const pageSize = 50;
const reasons = ['abuse', 'impersonation', 'other', 'account_request'] as const;
type Reason = typeof reasons[number];

interface Activity {
  type: 'registered' | 'name_changed' | 'photo_changed' | 'admin_granted' | 'admin_revoked' |
    'deactivated' | 'reactivated' | 'deleted' | 'message_removed' | 'announcement_removed' | 'meetup_removed' | 'meetup_photo_removed';
  accountId: number;
  actorId?: number;
  previousName?: string;
  displayName?: string;
  reason?: Reason;
}

export function moderationReason(value: unknown): Reason {
  if (value === undefined) return 'other';
  const reason = reasons.find(reason => reason === value);
  if (!reason) throw new BadRequestException('Choose a valid moderation reason.');
  return reason;
}

export function removalReason(raw: unknown) {
  const body = object(raw === undefined ? {} : raw);
  if (Object.keys(body).some(field => field !== 'reason')) throw new BadRequestException('Unknown removal field.');
  return moderationReason(body.reason);
}

export async function recordActivity(db: EntityManager, event: Activity) {
  await db.query(`
    INSERT INTO admin_activity(created_at, type, account_id, actor_id, previous_name, display_name, reason)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [Date.now(), event.type, event.accountId, event.actorId ?? null,
    event.previousName ?? null, event.displayName ?? null, event.reason ?? null]);
}

export function pruneActivity(db: EntityManager) {
  return db.query('DELETE FROM admin_activity WHERE created_at <= ?', [Date.now() - retention]);
}

export function normalizeActivityName(name: string | null) {
  return name?.normalize().toLowerCase() ?? '';
}

export async function searchActivity(db: EntityManager, raw: unknown) {
  const body = object(raw === undefined ? {} : raw);
  if (Object.keys(body).some(field => field !== 'name' && field !== 'before')) {
    throw new BadRequestException('Unknown activity search field.');
  }
  const name = body.name === undefined ? '' : normalizeActivityName(trimmed(body.name, 'Display name search', 80, 0));
  const cutoff = Date.now() - retention;
  const parameters: (string | number)[] = [cutoff];
  let before = '';
  if (body.before !== undefined) {
    const cursor = typeof body.before === 'string' && /^(\d{1,16})\.([1-9]\d{0,15})$/.exec(body.before);
    if (!cursor || !Number.isSafeInteger(Number(cursor[1])) || !Number.isSafeInteger(Number(cursor[2]))) {
      throw new BadRequestException('Invalid activity cursor.');
    }
    before = 'AND (created_at, id) < (?, ?)';
    parameters.push(Number(cursor[1]), Number(cursor[2]));
  }
  const matches = name ? `AND account_id IN (
    SELECT id FROM members WHERE instr(activity_name(display_name), ?) > 0
    UNION
    SELECT account_id FROM admin_activity WHERE created_at > ?
      AND (instr(activity_name(previous_name), ?) > 0 OR instr(activity_name(display_name), ?) > 0)
  )` : '';
  if (name) parameters.push(name, cutoff, name, name);
  const rows = await db.query<(Activity & { id: number; time: number })[]>(`
    SELECT id, created_at AS time, type, account_id AS accountId, actor_id AS actorId,
      previous_name AS previousName, display_name AS displayName, reason
    FROM admin_activity WHERE created_at > ? ${before} ${matches}
    ORDER BY created_at DESC, id DESC LIMIT ${pageSize + 1}
  `, parameters);
  const events = rows.slice(0, pageSize).map(({ id, time, type, accountId, actorId, previousName, displayName, reason }) => ({
    id, createdAt: new Date(time).toISOString(), type, accountId,
    ...(actorId == null ? {} : { actorId }),
    ...(previousName == null ? {} : { previousName }),
    ...(displayName == null ? {} : { displayName }),
    ...(reason == null ? {} : { reason }),
  }));
  const last = rows[pageSize - 1];
  return { events, nextCursor: rows.length > pageSize ? `${last.time}.${last.id}` : null };
}
