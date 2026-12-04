import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const publicDirectory = new URL('../client/public/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', publicDirectory), 'utf8')) as {
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
};

async function checkIcon(size: number, purpose: 'any' | 'maskable') {
  const icon = manifest.icons.find(icon => icon.sizes === `${size}x${size}` && (icon.purpose ?? 'any') === purpose);
  assert.ok(icon, `Manifest needs a ${size}px ${purpose} icon`);
  assert.equal(icon.type, 'image/png');
  const image = sharp(fileURLToPath(new URL(`.${icon.src}`, publicDirectory)));
  const { width, height, format } = await image.metadata();
  assert.deepEqual({ width, height, format }, { width: size, height: size, format: 'png' });

  const { isOpaque } = await image.stats();
  const onWhite = await image.clone().flatten({ background: '#fff' }).toBuffer();
  const { channels: colors } = await sharp(onWhite).stats();
  assert.deepEqual({
    opaque: isOpaque,
    darkBacking: colors.slice(0, 3).every(color => color.min <= 32),
    brightMark: colors.slice(0, 3).every(color => color.max >= 235),
  }, { opaque: true, darkBacking: true, brightMark: true }, icon.src);
  return sharp(onWhite);
}

for (const size of [192, 512]) {
  test(`${size}px install icon stays opaque and visible on white`, async () => {
    await checkIcon(size, 'any');
  });
}

test('512px maskable install icon keeps the starburst inside the safe circle', async () => {
  const image = await checkIcon(512, 'maskable');
  const { data, info: { width, height, channels } } = await image.raw().toBuffer({ resolveWithObject: true });
  const background = data.readUIntBE(0, channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) > width * 0.4) {
        assert.equal(data.readUIntBE((y * width + x) * channels, channels), background, `Artwork outside safe circle at ${x},${y}`);
      }
    }
  }
});
