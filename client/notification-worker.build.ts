import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { transformWithEsbuild } from 'vite';

export const notificationWorkerSource = fileURLToPath(new URL('./worker/notification-worker.ts', import.meta.url));

export async function notificationWorkerCode() {
  const source = await readFile(notificationWorkerSource, 'utf8');
  const { code } = await transformWithEsbuild(source, notificationWorkerSource, { loader: 'ts', target: 'es2022' });
  return code;
}
