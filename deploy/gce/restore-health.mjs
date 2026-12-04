import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [, , main, scratch] = process.argv;
const { createApp } = await import(pathToFileURL(main).href);
const app = await createApp(join(scratch, 'virtue-crew.sqlite'), join(scratch, 'root-admin.verifier'));
try {
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address();
  const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok || (await response.json()).status !== 'ok') throw new Error('App health check failed');
} finally {
  await app.close();
}
