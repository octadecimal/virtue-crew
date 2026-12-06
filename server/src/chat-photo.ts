import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

export async function chatPhoto(value: unknown, normalizeOrientation = false) {
  try {
    if (typeof value !== 'string' || value.length > 65536) throw new Error();
    const bytes = Buffer.from(value, 'base64');
    if (!bytes.length || bytes.toString('base64') !== value) throw new Error();
    const image = sharp(bytes, { failOn: 'warning', limitInputPixels: 4_000_000 });
    const info = await image.metadata();
    if (!['jpeg', 'webp', 'png'].includes(info.format ?? '') || !info.width || !info.height || info.width > 2000 || info.height > 2000) throw new Error();
    if (normalizeOrientation) image.autoOrient();
    return info.format === 'jpeg' ? await image.jpeg({ quality: 85 }).toBuffer()
      : await image.webp({ quality: 85, alphaQuality: 100 }).toBuffer();
  } catch { throw new BadRequestException('Choose a valid photo.'); }
}

export function chatPhotoContentType(bytes: Buffer) {
  return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp' : 'image/jpeg';
}
