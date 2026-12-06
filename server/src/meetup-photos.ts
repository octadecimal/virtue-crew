import { BadRequestException, ConflictException, ForbiddenException, NotFoundException, StreamableFile } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { recordActivity, removalReason } from './admin-activity';
import type { Member } from './auth';
import { bodyHash } from './chat-mentions';
import { chatPhoto, chatPhotoContentType } from './chat-photo';
import { object } from './input';

type PhotoDescriptor = { id: number; uploaderId: number; displayName: string; createdAt: number };
type PhotoMeetup = { id: number; photos_open: number; confirmed_start: number | null };
export function meetupPhotosStarted(start: number | null, now = Date.now()) {
  return start !== null && start <= now;
}

export function requireMeetupPhotosStarted(start: number | null) {
  if (!meetupPhotosStarted(start)) throw new ConflictException('Photo sharing is available once the confirmed meetup starts.');
}

export const meetupPhotoUrl = (meetupId: number, photoId: number) => `/api/meetups/${meetupId}/photos/${photoId}/image`;

function describePhoto(meetupId: number, photo: PhotoDescriptor, member: Member) {
  return { ...photo, photoUrl: meetupPhotoUrl(meetupId, photo.id), canRemove: Boolean(member.is_admin || photo.uploaderId === member.id) };
}

export async function listMeetupPhotos(db: EntityManager, meetup: PhotoMeetup, member: Member) {
  if (!meetupPhotosStarted(meetup.confirmed_start)) return { photosOpen: false, ownCount: 0, items: [] };
  const photos = await db.query<PhotoDescriptor[]>(`
    SELECT p.id, p.uploader_id AS uploaderId, m.display_name AS displayName, p.created_at AS createdAt
    FROM meetup_photos p JOIN members m ON m.id = p.uploader_id
    WHERE p.meetup_id = ? AND p.removed_at IS NULL ORDER BY p.id LIMIT 100
  `, [meetup.id]);
  return {
    photosOpen: Boolean(meetup.photos_open),
    ownCount: photos.filter(photo => photo.uploaderId === member.id).length,
    items: photos.map(photo => describePhoto(meetup.id, photo, member)),
  };
}

export async function saveMeetupPhoto(db: EntityManager, meetup: PhotoMeetup, member: Member, raw: unknown) {
  requireMeetupPhotosStarted(meetup.confirmed_start);
  const { clientId, consent, photo, ...extra } = object(raw);
  if (Object.keys(extra).length) throw new BadRequestException('Unknown photo field.');
  if (consent !== true) throw new BadRequestException('Confirm permission to share this photo.');
  if (typeof clientId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(clientId)) {
    throw new BadRequestException('Choose the photo again and retry.');
  }
  if (typeof photo !== 'string' || !photo.length || photo.length > 65536) {
    throw new BadRequestException('Choose a valid photo.');
  }
  const hash = bodyHash(photo);
  const [existing] = await db.query<{ id: number; createdAt: number; request_hash: string; removed_at: number | null }[]>(`
    SELECT id, created_at AS createdAt, request_hash, removed_at FROM meetup_photos
    WHERE meetup_id = ? AND uploader_id = ? AND client_id = ?
  `, [meetup.id, member.id, clientId]);
  if (existing) {
    if (existing.removed_at !== null) throw new ConflictException('This upload was removed. Choose the photo again to start a new upload.');
    if (existing.request_hash !== hash) throw new ConflictException('This upload was already used for a different photo.');
    return { photo: { id: existing.id, createdAt: existing.createdAt }, inserted: false };
  }
  if (!meetup.photos_open) throw new ConflictException('Uploads are closed for this meetup.');
  const [{ total, mine }] = await db.query<{ total: number; mine: number }[]>(`
    SELECT COUNT(*) AS total, COUNT(CASE WHEN uploader_id = ? THEN 1 END) AS mine
    FROM meetup_photos WHERE meetup_id = ? AND removed_at IS NULL
  `, [member.id, meetup.id]);
  if (mine >= 10) throw new ConflictException('You can share up to 10 photos per meetup. Remove one before adding another.');
  if (total >= 100) throw new ConflictException('This meetup has reached its 100-photo limit.');
  const bytes = await chatPhoto(photo, true);
  if (bytes.length > 65536) throw new BadRequestException('This photo is too large after processing. Try a smaller photo.');
  const [saved] = await db.query<{ id: number; createdAt: number }[]>(`
    INSERT INTO meetup_photos(meetup_id, uploader_id, bytes, created_at, client_id, request_hash)
    VALUES (?, ?, ?, ?, ?, ?) RETURNING id, created_at AS createdAt
  `, [meetup.id, member.id, bytes, Date.now(), clientId, hash]);
  return { photo: saved, inserted: true };
}

export async function meetupPhotoImage(db: EntityManager, meetupId: number, photoId: number) {
  const [photo] = await db.query<{ bytes: Buffer; confirmed_start: number | null }[]>(`
    SELECT p.bytes, m.confirmed_start FROM meetup_photos p JOIN meetups m ON m.id = p.meetup_id
    WHERE p.meetup_id = ? AND p.id = ? AND p.removed_at IS NULL
  `, [meetupId, photoId]);
  if (!photo || !meetupPhotosStarted(photo.confirmed_start)) throw new NotFoundException('Photo not found.');
  return new StreamableFile(photo.bytes, { type: chatPhotoContentType(photo.bytes) });
}

export async function removeMeetupPhoto(db: EntityManager, meetupId: number, photoId: number, member: Member, raw: unknown) {
  const [photo] = await db.query<{ uploader_id: number; display_name: string; removed_at: number | null }[]>(`
    SELECT p.uploader_id, p.removed_at, m.display_name FROM meetup_photos p JOIN members m ON m.id = p.uploader_id
    WHERE p.meetup_id = ? AND p.id = ?
  `, [meetupId, photoId]);
  if (!photo) throw new NotFoundException('Photo not found.');
  const moderating = photo.uploader_id !== member.id;
  if (moderating && !member.is_admin) throw new ForbiddenException('Only the uploader or an administrator can remove this photo.');
  const reason = removalReason(raw);
  if (photo.removed_at !== null) return false;
  await db.query('UPDATE meetup_photos SET bytes = NULL, removed_at = ? WHERE id = ?', [Date.now(), photoId]);
  if (moderating || (member.is_admin && raw !== undefined && object(raw).reason !== undefined)) await recordActivity(db, {
    type: 'meetup_photo_removed', accountId: photo.uploader_id, actorId: member.id, displayName: photo.display_name, reason,
  });
  return true;
}
