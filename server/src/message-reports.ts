import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { object, trimmed } from './input';
import { day } from './schedule';

const retention = 90 * day;
const reportFields = `id, reporter_name AS reporterName, sender_name AS senderName,
  is_direct AS isDirect, announcement, sent_at AS sentAt, submitted_at AS submittedAt, resolved_at AS resolvedAt`;

export async function pruneMessageReports(db: EntityManager) {
  await db.query(`DELETE FROM message_reports WHERE id IN (
    SELECT id FROM message_reports WHERE submitted_at <= ? ORDER BY submitted_at LIMIT 1000
  )`, [Date.now() - retention]);
}

export async function submitMessageReport(db: EntityManager, reporter: { id: number; display_name: string },
  message: { id: number; senderId: number; displayName: string; body: string; createdAt: number; deletedAt: number | null },
  direct: boolean, announcement: 0 | 1, raw: unknown) {
  if (message.senderId === reporter.id) throw new BadRequestException('You cannot report your own messages.');
  const input = object(raw);
  if (Object.keys(input).some(field => field !== 'reason')) throw new BadRequestException('Unknown report field.');
  const reason = input.reason === undefined ? '' : trimmed(input.reason, 'Reason', 1000, 0);
  const now = Date.now();
  const [existing] = await db.query<{ id: number }[]>(`
    SELECT id FROM message_reports WHERE reporter_id = ? AND source_message_id = ?
  `, [reporter.id, message.id]);
  if (existing) return existing;
  if (message.deletedAt !== null) throw new NotFoundException('Message not found.');
  const [{ count }] = await db.query<{ count: number }[]>(`
    SELECT COUNT(*) AS count FROM message_reports WHERE reporter_id = ? AND submitted_at > ?
  `, [reporter.id, now - day]);
  if (count >= 10) throw new HttpException('You can submit up to 10 new reports every 24 hours.', 429);
  const [poll] = await db.query<{ options_json: string }[]>('SELECT options_json FROM chat_polls WHERE message_id = ?', [message.id]);
  const body = poll ? `${message.body}\n\nPoll options\n${(JSON.parse(poll.options_json) as string[])
    .map((label, index) => `${index + 1}. ${label}`).join('\n')}` : message.body;
  const [report] = await db.query<{ id: number }[]>(`
    INSERT INTO message_reports
      (reporter_id, sender_id, source_message_id, reporter_name, sender_name, is_direct, announcement, body, jpeg, reason, sent_at, submitted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT jpeg FROM chat_photos WHERE message_id = ?), ?, ?, ?) RETURNING id
  `, [reporter.id, message.senderId, message.id, reporter.display_name, message.displayName, Number(direct), announcement, body,
    message.id, reason, message.createdAt, now]);
  return report;
}

export function listMessageReports(db: EntityManager, status: unknown, before: number | undefined) {
  if (status !== undefined && status !== 'open' && status !== 'resolved') throw new BadRequestException('Choose a report status.');
  return db.query(`SELECT ${reportFields} FROM message_reports
    WHERE submitted_at > ? AND resolved_at IS ${status === 'resolved' ? 'NOT ' : ''}NULL
      ${before === undefined ? '' : 'AND id < ?'}
    ORDER BY id DESC LIMIT 50
  `, before === undefined ? [Date.now() - retention] : [Date.now() - retention, before]);
}

export async function getMessageReport(db: EntityManager, reportId: number) {
  const [report] = await db.query(`SELECT ${reportFields}, body, reason, jpeg IS NOT NULL AS hasPhoto
    FROM message_reports WHERE id = ? AND submitted_at > ?`, [reportId, Date.now() - retention]);
  if (!report) throw new NotFoundException('Report not found.');
  return report;
}

export async function getReportPhoto(db: EntityManager, reportId: number) {
  const [photo] = await db.query<{ jpeg: Buffer }[]>(`
    SELECT jpeg FROM message_reports WHERE id = ? AND jpeg IS NOT NULL AND submitted_at > ?
  `, [reportId, Date.now() - retention]);
  if (!photo) throw new NotFoundException('Photo not found.');
  return photo.jpeg;
}

export async function resolveMessageReport(db: EntityManager, reportId: number) {
  const now = Date.now();
  const [report] = await db.query(`
    UPDATE message_reports SET resolved_at = COALESCE(resolved_at, ?) WHERE id = ? AND submitted_at > ? RETURNING id
  `, [now, reportId, now - retention]);
  if (!report) throw new NotFoundException('Report not found.');
}
