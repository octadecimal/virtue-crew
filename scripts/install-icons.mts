import { writeMarkIcon } from './mark-icon.mts';

const icon = (name: string) => new URL(`../client/public/icons/virtue-crew-${name}.png`, import.meta.url);

await writeMarkIcon(icon('install-192'), 192, 192 * 0.68, { corner: 0 });
await writeMarkIcon(icon('install-512'), 512, 512 * 0.68, { corner: 0 });
// Smaller, to look right in a round mask. It is well inside the maskable icon's 40%-radius safe zone.
await writeMarkIcon(icon('install-maskable-512'), 512, 512 * 0.58, { corner: 0 });
// The iPhone rounds the corners itself.
await writeMarkIcon(icon('starburst-180'), 180, 180 * 0.68, { corner: 0 });
// The browser tab and the browser notification show these as they are, on light or dark.
// The mark is larger at 16px, where a shrunken 32px icon is dim. Chrome shrinks the 32px icon anyway.
await writeMarkIcon(icon('starburst-16'), 16, 16 * 0.86, { corner: 4 });
await writeMarkIcon(icon('starburst-32'), 32, 32 * 0.78, { corner: 7 });
await writeMarkIcon(icon('starburst-192'), 192, 192 * 0.68, { corner: 42 });
// Android draws the badge as a silhouette.
await writeMarkIcon(icon('badge-96'), 96, 96, { white: true });
