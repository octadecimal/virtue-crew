import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const asset = fileURLToPath(new URL('../client/public/icons/virtue-crew-starburst-512.png', import.meta.url));
const androidResources = new URL('../client/android/app/src/main/res/', import.meta.url);
const background = '#101010';
const clear = { r: 0, g: 0, b: 0, alpha: 0 };
const { width, height, hasAlpha } = await sharp(asset).metadata();
assert(width === 512 && height === 512 && hasAlpha, 'Expected the transparent 512px Virtue Crew starburst.');

async function writeIcon(directory: string, name: string, size: number, markSize: number, backing: string | typeof clear, round = false) {
  const folder = new URL(directory + '/', androidResources);
  await mkdir(folder, { recursive: true });
  const mark = await sharp(asset).resize(markSize, markSize).png().toBuffer();
  let icon = sharp({ create: { width: size, height: size, channels: 4, background: backing } }).composite([{ input: mark }]);
  if (round) {
    const radius = size / 2;
    const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${radius}" cy="${radius}" r="${radius}"/></svg>`);
    icon = sharp(await icon.png().toBuffer()).composite([{ input: mask, blend: 'dest-in' }]);
  }
  await icon.png().toFile(fileURLToPath(new URL(name + '.png', folder)));
}

for (const [density, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]] as const) {
  await writeIcon('mipmap-' + density, 'ic_launcher', size, size, background);
  await writeIcon('mipmap-' + density, 'ic_launcher_round', size, size, background, true);
}

// The starburst occupies about 79% of its source canvas. Keep it inside the
// 66dp adaptive safe zone and the 192dp circle reserved for the splash icon.
await writeIcon('mipmap-xxxhdpi', 'ic_launcher_foreground', 108 * 4, 78 * 4, clear);
await writeIcon('drawable-xxxhdpi', 'splash_starburst', 288 * 4, 210 * 4, clear);
await writeIcon('drawable-xxxhdpi', 'ic_notification', 24 * 4, 24 * 4, clear);