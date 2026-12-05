import { BadRequestException, ConflictException } from '@nestjs/common';
import type { Request } from 'express';
import type { EntityManager } from 'typeorm';
import { blockedPair } from './member-boundaries';

interface Reminder {
  id: number;
  peerId: number;
  displayName: string;
  dueAt: number;
  note: string;
}

const openPair = `NOT ${blockedPair('r.owner_id', 'r.peer_id')}`;
const activePair = `owner.active = 1 AND peer.active = 1 AND ${openPair}`;
const reminderPair = 'JOIN members owner ON owner.id = r.owner_id JOIN members peer ON peer.id = r.peer_id';

export function connectionReminders(db: EntityManager, ownerId: number, peerId?: number, dueBy?: number) {
  return db.query<Reminder[]>(`
    SELECT r.id, r.peer_id AS peerId, peer.display_name AS displayName, r.due_at AS dueAt, r.note
    FROM connection_reminders r JOIN members peer ON peer.id = r.peer_id
    WHERE r.owner_id = ? AND ${openPair} ${peerId === undefined ? '' : 'AND r.peer_id = ?'}
    ${dueBy === undefined ? '' : 'AND peer.active = 1 AND r.due_at <= ?'}
    ORDER BY r.due_at, r.id
    ${dueBy === undefined ? '' : 'LIMIT 3'}
  `, [ownerId, ...(peerId === undefined ? [] : [peerId]), ...(dueBy === undefined ? [] : [dueBy])]);
}

export function requireReminderMember(request: Request, ownerId: number) {
  if (request.get('X-Reminder-Member-Id') !== String(ownerId)) {
    throw new ConflictException('Your signed-in account changed. Reload to continue.');
  }
}

export function reminderDueAt(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= Date.now() || value > 253402300799999) {
    throw new BadRequestException('Choose a valid future date and time.');
  }
  return value;
}

export function reminderNote(value: unknown) {
  if (typeof value !== 'string' || value.length > 240 || value.includes('\0')) {
    throw new BadRequestException('Use plain text up to 240 characters for the note.');
  }
  return value;
}

export const personalReminderEligible = `(j.category <> 'connection-reminder' OR EXISTS (
  SELECT 1 FROM connection_reminders r ${reminderPair}
  WHERE r.id = j.connection_reminder_id AND r.owner_id = j.member_id
    AND r.due_at = j.deliver_at AND r.processed = 1 AND ${activePair}
))`;

const hour = 3_600_000;
const reminderPayload = JSON.stringify({
  title: 'Virtue Crew', body: 'Open Virtue Crew to check for updates.', url: '/crew/my-reminders',
});

// Run in a transaction before changing preferences or processing the outbox.
export async function settleConnectionReminders(db: EntityManager, now: number) {
  await db.query(`
    WITH due AS MATERIALIZED (
      SELECT r.id, r.owner_id, r.due_at, 'connection-' || lower(hex(randomblob(16))) AS tag
      FROM connection_reminders r ${reminderPair}
      WHERE r.processed = 0 AND r.due_at <= ? AND r.due_at > ? AND ${activePair}
    )
    INSERT INTO push_jobs(subscription_id, member_id, category, tag, payload, deliver_at, expires_at, available_at, connection_reminder_id)
    SELECT p.id, due.owner_id, 'connection-reminder', due.tag,
      json_set(?, '$.memberId', due.owner_id, '$.tag', due.tag), due.due_at, due.due_at + ?, ?, due.id
    FROM due JOIN push_subscriptions p ON p.member_id = due.owner_id
    JOIN sessions s ON s.token_hash = p.session_hash AND s.member_id = p.member_id
    WHERE s.expires_at > ? AND (p.expires_at IS NULL OR p.expires_at > ?)
      AND EXISTS (SELECT 1 FROM json_each(p.categories) WHERE value = 'connection-reminder')
  `, [now, now - hour, reminderPayload, hour, now, now, now]);
  await db.query('UPDATE connection_reminders SET processed = 1 WHERE processed = 0 AND due_at <= ?', [now]);
  await db.query(`DELETE FROM push_jobs WHERE id IN (
    SELECT j.id FROM push_jobs j JOIN push_subscriptions p ON p.id = j.subscription_id
    WHERE j.category = 'connection-reminder' AND (
      p.snooze_until > j.deliver_at OR in_quiet_hours(j.deliver_at, p.time_zone, p.quiet_from, p.quiet_until)
        OR in_quiet_hours(?, p.time_zone, p.quiet_from, p.quiet_until)
    )
  )`, [now]);
}
