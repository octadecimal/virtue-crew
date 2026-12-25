import { writeMarkIcon } from './mark-icon.mts';

const icon = (name: string) => new URL(`../client/android/app/src/main/res/${name}.png`, import.meta.url);

for (const [density, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]] as const) {
  await writeMarkIcon(icon(`mipmap-${density}/ic_launcher`), size, size * 0.68, { corner: 0 });
  await writeMarkIcon(icon(`mipmap-${density}/ic_launcher_round`), size, size * 0.58, { corner: size / 2 });
}

// Sizes in dp, at four pixels each. The mark stays inside the 66dp adaptive safe zone
// and the 192dp circle reserved for the splash icon.
await writeMarkIcon(icon('mipmap-xxxhdpi/ic_launcher_foreground'), 108 * 4, 42 * 4);
await writeMarkIcon(icon('drawable-xxxhdpi/splash_starburst'), 288 * 4, 210 * 4);
await writeMarkIcon(icon('drawable-xxxhdpi/ic_notification'), 24 * 4, 24 * 4, { white: true });
