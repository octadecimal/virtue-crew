import { fileURLToPath } from 'node:url';
import { build } from 'vite';

export const notificationWorkerSource = fileURLToPath(new URL('./worker/notification-worker.ts', import.meta.url));

export async function notificationWorkerCode() {
  const result = await build({
    configFile: false, logLevel: 'silent', publicDir: false,
    build: {
      target: 'es2022', write: false, minify: false,
      lib: { entry: notificationWorkerSource, name: 'NotificationWorker', formats: ['iife'] },
    },
  });
  const output = Array.isArray(result) ? result[0] : result;
  if (!output || !('output' in output) || output.output[0]?.type !== 'chunk') {
    throw new Error('Expected a single bundled notification worker.');
  }
  return output.output[0].code;
}
