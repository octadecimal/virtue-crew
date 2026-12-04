import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const icons = new URL('../client/public/icons/', import.meta.url);
const source = fileURLToPath(new URL('virtue-crew-starburst-512.png', icons));
const background = '#101010';

for (const [filename, size, markSize] of [
  ['virtue-crew-install-192.png', 192, 192],
  ['virtue-crew-install-512.png', 512, 512],
  // Scale down the mark to keep it inside the maskable icon's 40%-radius safe zone.
  ['virtue-crew-install-maskable-512.png', 512, 360],
] as const) {
  const mark = await sharp(source).resize(markSize, markSize).png().toBuffer();
  await sharp({ create: { width: size, height: size, channels: 3, background } })
    .composite([{ input: mark }])
    .png()
    .toFile(fileURLToPath(new URL(filename, icons)));
}
