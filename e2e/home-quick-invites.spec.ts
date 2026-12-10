import { test, expect } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';

test('Home shows active quick invites and removes canceled invites', async ({ page }) => {
  const directory = await mkdtemp(join(tmpdir(), 'virtue-home-invites-'));
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: 'production', HOST: '127.0.0.1', PORT: '0', DB_PATH: join(directory, 'crew.sqlite') };
  delete env.ROOT_ADMIN_VERIFIER_FILE;
  delete env.DAILY_API_KEY;
  const password = 'local test password';
  execFileSync(process.execPath, ['server/dist/admin.js', 'home-test'], { cwd: process.env.E2E_APP_DIR, env, input: `${password}\n` });
  const server = spawn(process.execPath, ['server/dist/main.js'], { cwd: process.env.E2E_APP_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stderr.pipe(process.stderr);
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      server.stdout.on('data', (chunk: Buffer) => {
        const match = chunk.toString().match(/Virtue Crew listening at (http:\/\/127\.0\.0\.1:\d+)/);
        if (match) resolve(match[1]);
      });
      server.once('exit', () => reject(new Error('Server exited before listening')));
    });
    await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username: 'home-test', password } })).toBeOK();
    const member = await (await page.request.get(`${origin}/api/me`)).json();
    await expect(await page.request.post(`${origin}/api/auth/terms`, { data: { version: '2026-12-04', memberId: member.id } })).toBeOK();
    await page.goto(origin);
    const panel = page.getByRole('region', { name: 'Quick invites', exact: true });
    await expect(page.getByRole('heading', { name: 'Around the crew' })).toBeVisible();
    await expect(panel).toHaveCount(0);
    const created = await page.request.post(`${origin}/api/spontaneous`, {
      data: { clientId: 'home-invite', title: 'Coffee on Home', startsAt: Date.now() + 3_600_000, locationAddress: '10 Park Avenue' },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    await page.reload();
    const link = panel.getByRole('link', { name: /Coffee on Home/ });
    await expect(link).toHaveAttribute('href', `/meetups/anyone-free/${id}`);
    await expect(link).toContainText('10 Park Avenue');
    await expect(await page.request.post(`${origin}/api/spontaneous/${id}/cancel`)).toBeOK();
    await expect(panel).toHaveCount(0);
  } finally {
    server.kill();
    if (server.exitCode === null && server.signalCode === null) await once(server, 'exit').catch(() => {});
    await rm(directory, { recursive: true, force: true });
  }
});
