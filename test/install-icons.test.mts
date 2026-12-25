import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const publicDirectory = new URL('../client/public/', import.meta.url);
const androidResources = new URL('../client/android/app/src/main/res/', import.meta.url);
const manifest = JSON.parse(readFileSync(new URL('manifest.webmanifest', publicDirectory), 'utf8')) as {
  icons: { src: string; sizes: string; type: string; purpose?: string }[];
};
const page = readFileSync(new URL('../client/index.html', import.meta.url), 'utf8');

const dark = [16, 16, 16, 255];
const amber = [233, 164, 95, 255];
const warmWhite = [251, 233, 210, 255];
const white = [255, 255, 255, 255];
const clear = [0, 0, 0, 0];

async function readIcon(file: URL) {
  const image = sharp(fileURLToPath(file));
  const { width, height, format } = await image.metadata();
  const data = await image.ensureAlpha().raw().toBuffer();
  const pixel = (x: number, y: number) => {
    const start = (Math.floor(y) * width + Math.floor(x)) * 4;
    return [...data.subarray(start, start + 4)];
  };
  return { width, height, format, pixel };
}

// Checks an icon's size, its backing, and the mark's colors, width, and height. `drawing` is the share
// of the icon that the mark's whole 512-unit view box takes.
async function checkIcon(file: URL, size: number, drawing: number, backing: number[], [arms, head] = [amber, warmWhite]) {
  const { width, height, format, pixel } = await readIcon(file);
  assert.deepEqual({ width, height, format }, { width: size, height: size, format: 'png' });
  const at = (units: number) => size / 2 + (units - 256) / 512 * size * drawing;
  for (const [part, y, color] of [['foot of the V', 400, arms], ['head', 128, head], ['space between the arms', 206, backing]] as const) {
    const found = pixel(at(256), at(y));
    // At 16px the mark's edges share these pixels with the tile.
    assert.ok(found.every((value, channel) => Math.abs(value - color[channel]) <= 10), `the ${part} is ${found}, not ${color}`);
  }

  // The stroke ends 34 units past the arms and the foot, and the head starts at 78, so the mark is centered.
  const drawn = (x: number, y: number) => {
    const color = pixel(x, y);
    // Outside a rounded tile there is neither tile nor mark.
    return color[3] >= backing[3] && color.some((value, channel) => Math.abs(value - backing[channel]) > 40);
  };
  const pixels = Array.from({ length: size }, (_, index) => index);
  const middle = at(256);
  const columns = pixels.filter(x => drawn(x, at(172)));
  const rows = pixels.filter(y => drawn(middle, y));
  for (const [edge, expected] of [[columns[0], at(90)], [columns.at(-1)! + 1, at(422)], [rows[0], at(78)], [rows.at(-1)! + 1, at(434)]] as const) {
    assert.ok(Math.abs(edge - expected) <= 1, `the mark ends at ${edge}, not ${expected}`);
  }
  return pixel;
}

const icon = (name: string) => new URL(`icons/virtue-crew-${name}.png`, publicDirectory);

for (const [size, purpose, name, drawing] of [
  [192, 'any', 'install-192', 0.68],
  [512, 'any', 'install-512', 0.68],
  [512, 'maskable', 'install-maskable-512', 0.58],
] as const) {
  test(`${size}px ${purpose} install icon is the mark on an opaque dark square`, async () => {
    const entry = manifest.icons.find(icon => icon.sizes === `${size}x${size}` && icon.purpose === purpose);
    assert.equal(entry?.type, 'image/png');
    // Chrome offers an installed app a new icon only when the icon's entry changes.
    assert.equal(entry.src, `/icons/virtue-crew-${name}.png?v=3`);
    await checkIcon(icon(name), size, drawing, dark);
    assert.equal((await sharp(fileURLToPath(icon(name))).stats()).isOpaque, true);
  });
}

test('512px maskable install icon keeps the mark inside the safe circle', async () => {
  const { width, height, pixel } = await readIcon(icon('install-maskable-512'));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) > width * 0.4) {
        assert.deepEqual(pixel(x, y), dark, `Artwork outside safe circle at ${x},${y}`);
      }
    }
  }
});

test('the iPhone icon is the mark on an opaque dark square', async () => {
  assert.match(page, /<link rel="apple-touch-icon" sizes="180x180" href="\/icons\/virtue-crew-starburst-180\.png\?v=3" \/>/);
  await checkIcon(icon('starburst-180'), 180, 0.68, dark);
  assert.equal((await sharp(fileURLToPath(icon('starburst-180'))).stats()).isOpaque, true);
});

for (const [name, size, drawing] of [['starburst-16', 16, 0.86], ['starburst-32', 32, 0.78], ['starburst-192', 192, 0.68]] as const) {
  test(`the ${size === 192 ? 'browser notification' : `${size}px tab`} icon is the mark on a dark tile with rounded corners`, async () => {
    const pixel = await checkIcon(icon(name), size, drawing, dark);
    const last = size - 1;
    for (const [x, y] of [[0, 0], [last, 0], [0, last], [last, last]]) assert.equal(pixel(x, y)[3], 0, `corner ${x},${y}`);
    for (const [x, y] of [[size / 2, 0], [size / 2, last], [0, size / 2], [last, size / 2]]) assert.deepEqual(pixel(x, y), dark);
  });
}

test('the page asks for the new tab icons', () => {
  assert.match(page, /<link rel="icon" type="image\/png" sizes="16x16" href="\/icons\/virtue-crew-starburst-16\.png\?v=3" \/>/);
  assert.match(page, /<link rel="icon" type="image\/png" sizes="32x32" href="\/icons\/virtue-crew-starburst-32\.png\?v=3" \/>/);
});

test('the browser badge is the white mark on nothing', async () => {
  await checkIcon(icon('badge-96'), 96, 1, clear, [white, white]);
});

for (const [name, size, drawing, backing, colors] of [
  ...([['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]] as const).flatMap(([density, size]) => [
    [`mipmap-${density}/ic_launcher`, size, 0.68, dark] as const,
    [`mipmap-${density}/ic_launcher_round`, size, 0.58, dark] as const,
  ]),
  ['mipmap-xxxhdpi/ic_launcher_foreground', 432, 42 / 108, clear],
  ['drawable-xxxhdpi/splash_starburst', 1152, 210 / 288, clear],
  ['drawable-xxxhdpi/ic_notification', 96, 1, clear, [white, white]],
] as const) {
  test(`Android ${name} is the mark`, async () => {
    const pixel = await checkIcon(new URL(`${name}.png`, androidResources), size, drawing, [...backing], colors && [...colors]);
    assert.deepEqual(pixel(0, 0), name.endsWith('/ic_launcher') ? dark : clear);
  });
}
