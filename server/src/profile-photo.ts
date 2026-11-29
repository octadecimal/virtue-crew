import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import sharp from 'sharp';

const photoSize = 160;
const maxPhotoBytes = 48 * 1024;

export async function profilePhoto(value: unknown) {
  try {
    if (typeof value !== 'string' || value.length > 4 * Math.ceil(maxPhotoBytes / 3)) throw new Error();
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length < 5 || bytes.length > maxPhotoBytes || bytes.toString('base64') !== value ||
        bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff ||
        bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new Error();
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: photoSize ** 2 });
    const { format, width, height } = await image.metadata();
    if (format !== 'jpeg' || width !== photoSize || height !== photoSize) throw new Error();
    // Re-encode pixels so request metadata and extraneous bytes never reach other members.
    const jpeg = await image.jpeg({ quality: 84 }).toBuffer();
    if (jpeg.length > maxPhotoBytes) throw new Error();
    return jpeg;
  } catch {
    throw new BadRequestException('Choose a valid JPEG profile photo.');
  }
}

export function photoUrl(id: number, version: string | null) {
  return version ? `/api/crew/${id}/photo/${version}` : null;
}

export async function storePhoto(db: EntityManager, memberId: number, jpeg: Buffer, seeded = false) {
  const version = createHash('sha256').update(jpeg).digest('hex').slice(0, 24);
  await db.query(`
    INSERT INTO member_photos(member_id, jpeg, version, is_seeded) VALUES (?, ?, ?, ?)
    ON CONFLICT(member_id) DO UPDATE SET jpeg = excluded.jpeg, version = excluded.version, is_seeded = excluded.is_seeded
  `, [memberId, jpeg, version, Number(seeded)]);
  return version;
}
