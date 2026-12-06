import { BadRequestException, HttpException, NotFoundException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { object, trimmed } from './input';
import { day } from './schedule';

const retention = 90 * day;
type ReportSource = 'message' | 'meetup_photo';
type Reporter = { id: number; display_name: string };
const reportFields = `id, reporter_name AS reporterName, sender_name AS senderName,
  is_direct AS isDirect, announcement, sent_at AS sentAt, submitted_at AS submittedAt, resolved_at AS resolvedAt,
  source_type AS sourceType, meetup_title AS meetupTitle`;

export async function pruneMessageReports(db: EntityManager) {
  await db.query(`DELETE FROM message_reports WHERE id IN (
    SELECT id FROM message_reports WHERE submitted_at <= ? ORDER BY submitted_at LIMIT 1000
  )`, [Date.now() - retention]);
}

function reportReason(raw: unknown) {
  const input = object(raw);
  if (Object.keys(input).some(field => field !== 'reason')) throw new BadRequestException('Unknown report field.');
  return input.reason === undefined ? '' : trimmed(input.reason, 'Reason', 1000, 0);
}

async function existingReport(db: EntityManager, reporter: Reporter, source: ReportSource, sourceId: number) {
  const [existing] = await db.query<{ id: number }[]>(`
    SELECT id FROM message_reports WHERE reporter_id = ? AND source_type = ? AND source_id = ?
  `, [reporter.id, source, sourceId]);
  return existing;
}

async function reportTime(db: EntityManager, reporter: Reporter) {
  const now = Date.now();
  const [{ count }] = await db.query<{ count: number }[]>(`
    SELECT COUNT(*) AS count FROM message_reports WHERE reporter_id = ? AND submitted_at > ?
  `, [reporter.id, now - day]);
  if (count >= 10) throw new HttpException('You can submit up to 10 new reports every 24 hours.', 429);
  return now;
}

export async function submitMessageReport(db: EntityManager, reporter: Reporter,
  message: { id: number; senderId: number; displayName: string; body: string; createdAt: number; deletedAt: number | null;
    shared_photo_meetup_id: number | null; shared_meetup_photo_id: number | null },
  direct: boolean, announcement: 0 | 1, raw: unknown) {
  if (message.senderId === reporter.id) throw new BadRequestException('You cannot report your own messages.');
  const reason = reportReason(raw);
  const existing = await existingReport(db, reporter, 'message', message.id);
  if (existing) return existing;
  if (message.deletedAt !== null) throw new NotFoundException('Message not found.');
  const now = await reportTime(db, reporter);
  const [poll] = await db.query<{ options_json: string }[]>('SELECT options_json FROM chat_polls WHERE message_id = ?', [message.id]);
  const text = poll ? `${message.body}\n\nPoll options\n${(JSON.parse(poll.options_json) as string[])
    .map((label, index) => `${index + 1}. ${label}`).join('\n')}` : message.body;
  const photoId = message.shared_meetup_photo_id;
  const body = photoId === null ? text : text ? `${text}\n\nShared a meetup photo` : 'Shared a meetup photo';
  const [report] = await db.query<{ id: number }[]>(`
    INSERT INTO message_reports
      (reporter_id, sender_id, source_type, source_id, reporter_name, sender_name, is_direct, announcement, body, jpeg, reason, sent_at, submitted_at,
        shared_meetup_photo_id)
    VALUES (?, ?, 'message', ?, ?, ?, ?, ?, ?, COALESCE(
      (SELECT jpeg FROM chat_photos WHERE message_id = ?),
      (SELECT bytes FROM meetup_photos WHERE id = ? AND meetup_id = ? AND removed_at IS NULL)
    ), ?, ?, ?, ?) RETURNING id
  `, [reporter.id, message.senderId, message.id, reporter.display_name, message.displayName, Number(direct), announcement, body,
    message.id, photoId, message.shared_photo_meetup_id, reason, message.createdAt, now, photoId]);
  return report;
}

export async function submitMeetupPhotoReport(db: EntityManager, reporter: Reporter, meetupId: number, photoId: number, raw: unknown) {
  const [photo] = await db.query<{ uploader_id: number; removed_at: number | null }[]>(`
    SELECT uploader_id, removed_at FROM meetup_photos WHERE meetup_id = ? AND id = ?
  `, [meetupId, photoId]);
  if (!photo) throw new NotFoundException('Photo not found.');
  if (photo.uploader_id === reporter.id) throw new BadRequestException('You cannot report your own photos.');
  const reason = reportReason(raw);
  const existing = await existingReport(db, reporter, 'meetup_photo', photoId);
  if (existing) return existing;
  if (photo.removed_at !== null) throw new NotFoundException('Photo not found.');
  const now = await reportTime(db, reporter);
  const [report] = await db.query<{ id: number }[]>(`
    INSERT INTO message_reports(reporter_id, sender_id, source_type, source_id, meetup_id, meetup_title,
      reporter_name, sender_name, is_direct, body, jpeg, reason, sent_at, submitted_at)
    SELECT ?, p.uploader_id, 'meetup_photo', p.id, p.meetup_id, meetup.title, ?, m.display_name, 0, '', p.bytes, ?, p.created_at, ?
    FROM meetup_photos p JOIN meetups meetup ON meetup.id = p.meetup_id JOIN members m ON m.id = p.uploader_id
    WHERE p.id = ? RETURNING id
  `, [reporter.id, reporter.display_name, reason, now, photoId]);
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
  const [report] = await db.query(`SELECT ${reportFields}, body, reason, jpeg IS NOT NULL AS hasPhoto,
      source_id AS sourceId, meetup_id AS meetupId, shared_meetup_photo_id AS sharedPhotoId,
      (SELECT p.meetup_id FROM meetup_photos p WHERE p.id = message_reports.shared_meetup_photo_id AND p.removed_at IS NULL) AS sharedPhotoMeetupId,
      (source_type = 'meetup_photo' AND NOT EXISTS (
        SELECT 1 FROM meetup_photos p WHERE p.id = source_id AND p.meetup_id = message_reports.meetup_id AND p.removed_at IS NULL
      )) AS sourceRemoved
    FROM message_reports WHERE id = ? AND submitted_at > ?`, [reportId, Date.now() - retention]);
  if (!report) throw new NotFoundException('Report not found.');
  const { sharedPhotoId, sharedPhotoMeetupId, ...detail } = report;
  return { ...detail, ...(sharedPhotoId === null ? {} : {
    sharedMeetupPhoto: { photoId: sharedPhotoId, meetupId: sharedPhotoMeetupId },
  }) };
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
