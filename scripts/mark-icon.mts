import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const mark = readFileSync(new URL('../client/assets/virtue-crew-mark.svg', import.meta.url), 'utf8');
const background = '#101010';

/**
 * Writes one square PNG with the mark in its center. `drawing` is the width of the mark's whole view box,
 * and `corner` the corner radius of the dark tile behind it, both in pixels. Without a `corner` there is no tile.
 */
export async function writeMarkIcon(file: URL, size: number, drawing: number, { corner, white }: { corner?: number; white?: boolean } = {}) {
  const offset = (size - drawing) / 2;
  const tile = corner === undefined ? '' : `<rect width="${size}" height="${size}" rx="${corner}" fill="${background}"/>`;
  const placed = mark.replace('<svg ', `<svg x="${offset}" y="${offset}" width="${drawing}" height="${drawing}" `);
  const icon = sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">${tile}${
    white ? placed.replace(/#[0-9a-f]{6}/g, '#ffffff') : placed}</svg>`));
  await (corner === 0 ? icon.removeAlpha() : icon).png().toFile(fileURLToPath(file));
}
