import assert from 'node:assert/strict';
import { test, expect } from '@playwright/test';
import type { Browser, BrowserContext, Locator, Page, Route } from '@playwright/test';
import { execFileSync, spawn } from 'node:child_process';
import type { ChildProcessByStdio, ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { on, once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Readable } from 'node:stream';
import packageJson from '../package.json';

const pacificZone = 'America/Los_Angeles';
test.use({ timezoneId: pacificZone });

const image = process.env.E2E_DOCKER_IMAGE;
const appDir = process.env.E2E_APP_DIR;
const version = `v${process.env.VITE_APP_VERSION || `${packageJson.version}-dev`}`;
const username = 'e2e-admin';
const password = 'virtue crew local test 2026';

declare global {
  interface Window {
    chatSmoothScrolls: number;
    interruptNextChatScroll?: boolean;
    blockPush?: boolean;
    allowPush?: boolean;
    permissionRequested?: number;
    testChatAudio: { starts: number; resumeAttempts: number };
  }
}

async function expectBalancedFooter(control: Locator) {
  const { above, below } = await control.evaluate(row => {
    const footer = row.parentElement!;
    const card = footer.parentElement!;
    const bounds = row.getBoundingClientRect();
    const bottomBorder = parseFloat(getComputedStyle(card).borderBottomWidth) * card.currentCSSZoom;
    const above = bounds.top - footer.previousElementSibling!.getBoundingClientRect().bottom;
    const below = card.getBoundingClientRect().bottom - bottomBorder - bounds.bottom;
    return { above: above / footer.currentCSSZoom, below: below / card.currentCSSZoom };
  });
  expect(Math.abs(above - 10), 'gap above footer controls').toBeLessThan(1);
  expect(Math.abs(below - 10), 'gap below footer controls').toBeLessThan(1);
  expect(Math.abs(above - below)).toBeLessThan(1);
}

async function boundingBox(locator: Locator) {
  const bounds = await locator.boundingBox();
  assert.ok(bounds, 'Expected a visible element with a bounding box');
  return bounds;
}

// Chat redraws its messages when it connects, which closes an open sheet.
async function expectChatConnected(page: Page) {
  await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);
}

async function openMessageActions(page: Page, message: Locator) {
  await expect(message).toBeVisible();
  await expectChatConnected(page);
  await message.hover();
  await message.getByRole('button', { name: 'Message actions', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Message Actions' });
  await expect(sheet).toBeVisible();
  return sheet;
}

async function chooseMessageAction(page: Page, message: Locator, action: 'Edit' | 'Delete') {
  const sheet = await openMessageActions(page, message);
  await sheet.getByRole('button', { name: action, exact: true }).click();
  await expect(sheet).toHaveCount(0);
}

async function expectMessageActions(page: Page, message: Locator, labels: string[]) {
  const sheet = await openMessageActions(page, message);
  await expect(sheet.locator('.dialog-actions').getByRole('button')).toHaveText(labels);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
}

async function controlSize(locator: Locator) {
  return locator.evaluate(node => {
    const { width, height } = node.getBoundingClientRect();
    return { width, height };
  });
}

// The center and the four edges of a 44px square around a control all land on it.
async function expectFingerTarget(control: Locator) {
  await expect(control).toBeVisible();
  const missed = await control.evaluate(node => {
    node.scrollIntoView({ block: 'center' });
    const box = node.getBoundingClientRect();
    return [[0, 0], [-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]].filter(([dx, dy]) => {
      const hit = document.elementFromPoint(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy);
      return !hit || !node.contains(hit);
    });
  });
  expect(missed).toEqual([]);
}

async function checkPopupBlockConfirmation(page: Page, popup: Locator) {
  const block = popup.getByRole('button', { name: 'Block', exact: true });
  await block.click();
  const confirmation = page.locator('[role="alertdialog"]');
  await expect(confirmation).toBeVisible();
  const cancel = confirmation.getByRole('button', { name: 'Cancel', exact: true });
  await expect.poll(() => cancel.evaluate(node => {
    const box = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
  })).toBe(true);
  await cancel.click();
  await expect(confirmation).toHaveCount(0);
  await expect(popup).toBeVisible();
  await expect(block).toBeFocused();
  await block.click();
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(popup).toBeVisible();
  await expect(block).toBeFocused();
  await block.click();
  await confirmation.getByRole('button', { name: 'Block', exact: true }).click();
  const unblock = popup.getByRole('button', { name: 'Unblock', exact: true });
  await expect(unblock).toBeEnabled();
  const toast = popup.locator('.save-toast');
  await expect(toast.getByRole('status')).toHaveText('Member blocked.');
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(popup.getByRole('link', { name: 'Send Private Message' })).toHaveCount(0);
  await expect(popup.getByRole('link', { name: 'View Full Profile' })).toBeVisible();
  await unblock.click();
  await confirmation.getByRole('button', { name: 'Unblock', exact: true }).click();
  await expect(block).toBeEnabled();
  await expect(popup.getByRole('link', { name: 'Send Private Message' })).toBeVisible();
}

async function expectKeyboardDialog(page: Page, dialog: Locator, field: Locator) {
  await field.focus();
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 340 });
    Object.defineProperty(window.visualViewport!, 'offsetTop', { configurable: true, value: 80 });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => {
    const box = await boundingBox(dialog);
    const input = await boundingBox(field);
    const footer = await boundingBox(dialog.getByRole('button', { name: 'Cancel' }));
    return box.y >= 80 && box.y + box.height <= 420 && input.y >= 80 && input.y + input.height <= footer.y && footer.y + footer.height <= 420;
  }).toBe(true);
  await page.evaluate(() => {
    delete (window.visualViewport as unknown as { height?: number }).height;
    delete (window.visualViewport as unknown as { offsetTop?: number }).offsetTop;
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
}

async function checkMeetupReminder(card: Locator, dismiss: Locator, content?: Locator) {
  const [dismissElement, contentElement] = await Promise.all([dismiss.elementHandle(), content?.elementHandle()]);
  // The reminder can move as the lists above it finish loading.
  const { box, button, size, text } = await card.evaluate((region, { dismiss, content }) => {
    const rect = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const { width, height } = getComputedStyle(dismiss);
    return { box: rect(region), button: rect(dismiss), size: { width, height }, text: content && rect(content) };
  }, { dismiss: dismissElement, content: contentElement });
  expect(Math.abs(box.y + box.height / 2 - button.y - button.height / 2)).toBeLessThan(1);
  expect(box.x + box.width - button.x - button.width).toBeLessThan(7 * button.width / 44);
  expect(parseFloat(size.width)).toBeCloseTo(44, 1);
  expect(parseFloat(size.height)).toBeCloseTo(44, 1);
  if (text) expect(Math.abs(text.y + text.height / 2 - button.y - button.height / 2)).toBeLessThan(1);
}

interface AppFixture {
  origin: string;
  restart(): Promise<string>;
  configureRoot(): Promise<string>;
  completeMeetup(id: number): void;
  setMeetupStart(id: number, start: number, videoRoom?: boolean): void;
  setQuickInviteStart(id: number, start: number): void;
  setMemberValue(username: string, column: 'accepted_terms_version' | 'home_time_zone', value: string): void;
  setLegacyDisplayName(id: number, name: string): void;
}

function docker(args: string[], options?: Omit<ExecFileSyncOptionsWithStringEncoding, 'encoding'>) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000, ...options }).trim();
}

async function localAddress(stdout: Readable) {
  const lines = createInterface({ input: stdout });
  try {
    for await (const [line] of on(lines, 'line', { close: ['close'], signal: AbortSignal.timeout(20_000) })) {
      const match = /^Virtue Crew listening at http:\/\/(127\.0\.0\.1:\d+)$/.exec(line);
      if (match) return match[1];
    }
    throw new Error('Server exited before reporting its listening address');
  } finally {
    lines.close();
  }
}

const withApp = test.extend<{
  app: AppFixture;
  appBrowser: Pick<Browser, 'newContext' | 'newPage'>;
  suppressNotificationPrompt: boolean;
  acceptAdminTerms: boolean;
}>({
  acceptAdminTerms: true,
  app: async ({ acceptAdminTerms }, use) => {
    const name = `virtue-crew-e2e-${randomUUID()}`;
    const directory = image ? undefined : await mkdtemp(join(tmpdir(), 'virtue-crew-e2e-'));
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      DB_PATH: directory && join(directory, 'crew.sqlite'),
    };
    delete env.ROOT_ADMIN_VERIFIER_FILE;
    delete env.DAILY_API_KEY;
    let child: ChildProcessByStdio<null, Readable, Readable> | undefined;
    let container: string | undefined;

    async function start() {
      let address;
      if (image) {
        container = docker(['run', '--detach', '--name', name,
          '--publish', '127.0.0.1::8080', '--volume', `${name}:/data`,
          ...(env.ROOT_ADMIN_VERIFIER_FILE ? ['--env', 'ROOT_ADMIN_VERIFIER_FILE=/data/root.verifier'] : []), image]);
        address = docker(['port', container, '8080/tcp']);
      } else {
        env.PORT = '0';
        child = spawn(process.execPath, ['server/dist/main.js'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.pipe(process.stdout);
        child.stderr.pipe(process.stderr);
        address = await localAddress(child.stdout);
      }
      const origin = `http://${address}`;
      await expect.poll(async () => {
        const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(1000) }).catch(() => null);
        return response?.status;
      }, { timeout: 20_000, message: 'Production /api/health responds' }).toBe(200);
      return origin;
    }

    async function stop() {
      if (container) {
        docker(['rm', '--force', container]);
        container = undefined;
      }
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, 'exit');
      }
    }

    try {
      if (image) docker(['volume', 'create', name]);
      const origin = await start();
      const args = ['server/dist/admin.js', username];
      const input = `${password}\n`;
      if (container) docker(['exec', '-i', container, 'node', ...args], { input });
      else execFileSync(process.execPath, args, { cwd: appDir, env, input, timeout: 10_000 });
      if (acceptAdminTerms) {
        const login = await fetch(`${origin}/api/auth/login`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) });
        const cookie = login.headers.get('set-cookie')?.split(';')[0];
        assert.ok(cookie);
        const profile = await fetch(`${origin}/api/me`, { headers: { Cookie: cookie } });
        const { id: memberId } = await profile.json() as { id: number };
        const acceptance = await fetch(`${origin}/api/auth/terms`, { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', Cookie: cookie }, body: JSON.stringify({ version: '2026-12-04', memberId }) });
        assert.equal(acceptance.status, 204);
      }
      function updateTestDatabase(script: string, ...values: string[]) {
        const args = ['-e', script, ...values];
        if (container) docker(['exec', container, 'node', ...args]);
        else execFileSync(process.execPath, args, { cwd: appDir, env, timeout: 10_000 });
      }
      function setMeetupStart(id: number, start: number, videoRoom = false) {
        updateTestDatabase(`const db = require('better-sqlite3')(process.env.DB_PATH, { fileMustExist: true });
          const start = Number(process.argv[2]);
          const date = new Date(start).toISOString().slice(0, 10);
          const id = Number(process.argv[1]);
          const result = db.prepare('UPDATE meetups SET confirmed_start = ?, proposed_start = ?, start_date = ?, end_date = ? WHERE id = ?')
            .run(start, start, date, date, id);
          if (result.changes !== 1) throw new Error('Expected one meetup');
          if (process.argv[3] === 'true') db.prepare('UPDATE meetups SET daily_room_name = ?, daily_room_url = ? WHERE id = ?')
            .run('mock-' + id, 'https://crew-test.daily.co/mock-' + id, id);`, String(id), String(start), String(videoRoom));
      }
      function setQuickInviteStart(id: number, start: number) {
        updateTestDatabase(`const db = require('better-sqlite3')(process.env.DB_PATH, { fileMustExist: true });
          const result = db.prepare('UPDATE spontaneous_invitations SET starts_at = ? WHERE id = ?')
            .run(Number(process.argv[2]), Number(process.argv[1]));
          if (result.changes !== 1) throw new Error('Expected one quick invite');`, String(id), String(start));
      }
      function setMemberValue(member: string, column: 'accepted_terms_version' | 'home_time_zone', value: string) {
        updateTestDatabase(`const db = require('better-sqlite3')(process.env.DB_PATH, { fileMustExist: true });
          const result = db.prepare('UPDATE members SET ' + process.argv[2] + ' = ? WHERE username = ?')
            .run(process.argv[3], process.argv[1]);
          if (result.changes !== 1) throw new Error('Expected one member');`, member, column, value);
      }
      await use({ origin, setMeetupStart, setQuickInviteStart, setMemberValue, restart: async () => { await stop(); return start(); }, completeMeetup: id => {
        // Move a confirmed meetup into the past in this test's disposable database.
        const script = `const db = require('better-sqlite3')(process.env.DB_PATH, { fileMustExist: true });
          const start = Date.now() - 86400000;
          const date = new Date(start).toISOString().slice(0, 10);
          const result = db.prepare('UPDATE meetups SET confirmed_start = ?, proposed_start = ?, start_date = ?, end_date = ? WHERE id = ? AND confirmed_start IS NOT NULL')
            .run(start, start, date, date, Number(process.argv[1]));
          if (result.changes !== 1) throw new Error('Expected one confirmed meetup');`;
        updateTestDatabase(script, String(id));
      }, setLegacyDisplayName: (id, name) => {
        updateTestDatabase(`const db = require('better-sqlite3')(process.env.DB_PATH, { fileMustExist: true });
          const result = db.prepare('UPDATE members SET display_name = ? WHERE id = ?')
            .run(process.argv[2], Number(process.argv[1]));
          if (result.changes !== 1) throw new Error('Expected one member');`, String(id), name);
      }, configureRoot: async () => {
        if (container) {
          docker(['exec', '-i', container, 'sh', '-c', 'node server/dist/admin.js --root-verifier > /data/root.verifier'], { input });
          env.ROOT_ADMIN_VERIFIER_FILE = '/data/root.verifier';
        } else {
          const verifier = execFileSync(process.execPath, ['server/dist/admin.js', '--root-verifier'], { cwd: appDir, env, input });
          if (!directory) throw new Error('Missing local test directory');
          env.ROOT_ADMIN_VERIFIER_FILE = join(directory, 'root.verifier');
          await writeFile(env.ROOT_ADMIN_VERIFIER_FILE, verifier);
        }
        await stop();
        return start();
      } });
    } finally {
      if (container) console.log(docker(['logs', container]));
      await stop();
      if (image) docker(['volume', 'rm', name]);
      else if (directory) await rm(directory, { recursive: true, force: true });
    }
  },
  suppressNotificationPrompt: false,
  context: async ({ app, context, suppressNotificationPrompt }, use) => {
    try {
      if (suppressNotificationPrompt) await skipNotificationPrompt(context);
      await use(context);
    } finally {
      // The inherited context fixture may tear down after the app.
      await context.close();
    }
  },
  appBrowser: async ({ app, browser, suppressNotificationPrompt }, use) => {
    const contexts: BrowserContext[] = [];

    async function prepareContext(context: BrowserContext) {
      contexts.push(context);
      if (suppressNotificationPrompt) await skipNotificationPrompt(context);
      return context;
    }

    try {
      await use({
        async newContext(options) {
          return prepareContext(await browser.newContext({ timezoneId: pacificZone, ...options }));
        },
        async newPage(options) {
          const page = await browser.newPage({ timezoneId: pacificZone, ...options });
          await prepareContext(page.context());
          return page;
        },
      });
    } finally {
      const results = await Promise.allSettled(contexts.map(context => context.close()));
      const failure = results.find(result => result.status === 'rejected');
      if (failure) throw failure.reason;
    }
  },
});

async function acceptTerms(client: Page | BrowserContext, origin: string) {
  const response = await client.request.get(`${origin}/api/me`);
  await expect(response).toBeOK();
  const { id: memberId } = await response.json() as { id: number };
  await expect(await client.request.post(`${origin}/api/auth/terms`, { data: { version: '2026-12-04', memberId } })).toBeOK();
}

async function signInOperator(client: Page | BrowserContext, origin: string) {
  await expect(await client.request.post(`${origin}/api/auth/login`, { data: { username: 'dylanh', password } })).toBeOK();
  await acceptTerms(client, origin);
}

async function skipNotificationPrompt(context: BrowserContext) {
  await context.route('**/api/notifications/prompt', route => route.fulfill({ json: { show: false } }));
}

const app = withApp.extend({ suppressNotificationPrompt: true });
const termsApp = app.extend({ acceptAdminTerms: false });

const checkShutdownOrder = app.extend({
  app: async ({ app, browser }, use) => {
    await use(app);
    expect(browser.contexts().length, 'Open browser contexts at app teardown').toBe(0);
  },
});

termsApp('an unaccepted member can delete their account without accepting terms', async ({ app, page, appBrowser }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await acceptTerms(page, app.origin);
  await expect(await page.request.post(`${app.origin}/api/admin/members`, {
    data: { username: 'delete-without-terms', password, displayName: 'Delete test' },
  })).toBeOK();
  const member = await appBrowser.newPage();
  await member.goto(`${app.origin}/login`);
  await member.getByLabel('Username').fill('delete-without-terms');
  await member.getByLabel('Password').fill(password);
  await member.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(member.getByRole('heading', { name: 'Before you continue' })).toBeVisible();
  const trigger = member.getByRole('button', { name: 'delete your account', exact: true });
  await expect(trigger).toBeVisible();
  await trigger.click();
  const dialog = member.getByRole('alertdialog');
  await dialog.getByLabel('Your current password').fill('wrong');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(dialog.getByLabel('Your current password')).toBeEmpty();
  await dialog.getByLabel('Your current password').fill('wrong');
  await dialog.getByRole('button', { name: 'Delete my account' }).click();
  await expect(dialog.getByText('Current password is incorrect.')).toBeVisible();
  const me = await member.request.get(`${app.origin}/api/me`);
  expect((await me.json()).acceptedTermsVersion).toBeNull();
  await dialog.getByLabel('Your current password').fill(password);
  await dialog.getByRole('button', { name: 'Delete my account' }).click();
  await expect(member.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect((await member.request.post(`${app.origin}/api/auth/login`, { data: { username: 'delete-without-terms', password } })).status()).toBe(401);
});

termsApp('terms prompt follows account changes and acceptance on return', async ({ app, page, appBrowser }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await acceptTerms(page, app.origin);
  for (const name of ['prompt-one', 'prompt-two']) {
    await expect(await page.request.post(`${app.origin}/api/admin/members`, { data: { username: name, password, displayName: name } })).toBeOK();
  }
  const member = await appBrowser.newPage();
  await expect(await member.request.post(`${app.origin}/api/auth/login`, { data: { username: 'prompt-one', password } })).toBeOK();
  await member.goto(`${app.origin}/profile`);
  await expect(member.getByRole('heading', { name: 'Before you continue' })).toBeVisible();
  await expect(await member.request.post(`${app.origin}/api/auth/login`, { data: { username: 'prompt-two', password } })).toBeOK();
  await member.getByRole('button', { name: 'Agree and Continue' }).click();
  await expect(member.getByText('Your signed-in account changed. Reload and try again.')).toBeVisible();
  await member.getByRole('button', { name: 'delete your account', exact: true }).click();
  const dialog = member.getByRole('alertdialog');
  await dialog.getByLabel('Your current password').fill(password);
  await dialog.getByRole('button', { name: 'Delete my account' }).click();
  await expect(dialog.getByText('Your signed-in account changed. Reload and try again.')).toBeVisible();
  expect((await (await member.request.get(`${app.origin}/api/me`)).json()).acceptedTermsVersion).toBeNull();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await member.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(member.getByText('Your signed-in account changed. Reload and try again.')).toHaveCount(0);
  await acceptTerms(member, app.origin);
  await member.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(member.getByRole('heading', { name: 'Before you continue' })).toHaveCount(0);
});

termsApp('the terms screen reads the same for a new version and returns from each document', async ({ app, page }) => {
  app.setMemberValue(username, 'accepted_terms_version', '2000-01-01');
  await page.goto(`${app.origin}/crew?from=terms`);
  await signIn(page, username, password, false);
  const heading = page.getByRole('heading', { name: 'Before you continue', level: 1 });
  await expect(page.getByText('Please read our terms and privacy policy. They explain how the crew works and how we look after your information.', { exact: true })).toBeVisible();
  await expect(page.getByRole('main').getByRole('button')).toHaveText(['Agree and Continue', 'Sign Out', 'delete your account']);
  for (const [name, path] of [['Terms of Service', '/terms'], ['Privacy Policy', '/privacy'], ['How account deletion works', '/account-deletion']]) {
    await page.getByRole('link', { name, exact: true }).click();
    await expect(page).toHaveURL(`${app.origin}${path}`);
    await page.getByRole('link', { name: 'Back to Virtue Crew' }).click();
    await expect(page).toHaveURL(`${app.origin}/crew?from=terms`);
    await expect(heading).toBeVisible();
  }
  // The return address survives moving between the documents, from their text and from the footer.
  const information = page.getByRole('navigation', { name: 'Virtue Crew information' });
  const article = page.getByRole('article');
  const trips = [
    ['Terms of Service', article.getByRole('link', { name: 'Privacy Policy', exact: true })],
    ['Terms of Service', article.getByRole('link', { name: 'Account deletion', exact: true })],
    ['Privacy Policy', article.getByRole('link', { name: 'how to delete your account', exact: true })],
    ['Terms of Service', information.getByRole('link', { name: 'Account deletion', exact: true })],
  ] as const;
  for (const [first, second] of trips) {
    await page.getByRole('link', { name: first, exact: true }).click();
    const url = page.url();
    await second.click();
    await expect(page).not.toHaveURL(url);
    await page.getByRole('link', { name: 'Back to Virtue Crew' }).click();
    await expect(page).toHaveURL(`${app.origin}/crew?from=terms`);
    await expect(heading).toBeVisible();
  }
  await page.getByRole('button', { name: 'Agree and Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Crew', exact: true })).toBeVisible();
});

termsApp('terms prompt signs out when the session expires on return', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile`);
  await expect(page.getByRole('heading', { name: 'Before you continue' })).toBeVisible();
  await expect(await page.request.post(`${app.origin}/api/auth/logout`)).toBeOK();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

termsApp('terms acceptance gates existing members and is explicit at registration', async ({ app, page, appBrowser }) => {
  await page.goto(`${app.origin}/profile?from=terms#account`);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Before you continue' })).toBeVisible();
  await page.getByRole('link', { name: 'How account deletion works', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Delete your Virtue Crew account' })).toBeVisible();
  await page.goBack();
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(page.getByLabel('Username')).toBeVisible();
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Before you continue' })).toBeVisible();
  await page.getByRole('link', { name: 'Terms of Service', exact: true }).click();
  await expect(page).toHaveURL(`${app.origin}/terms`);
  await page.getByRole('link', { name: 'Back to Virtue Crew' }).click();
  await page.getByRole('link', { name: 'Privacy Policy', exact: true }).click();
  await expect(page).toHaveURL(`${app.origin}/privacy`);
  await page.getByRole('link', { name: 'Back to Virtue Crew' }).click();
  await page.getByRole('button', { name: 'Agree and Continue' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile?from=terms#account`);
  await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'Account', exact: true })).toBeVisible();
  await page.goto(`${app.origin}/admin/invites`);
  await page.getByRole('textbox', { name: 'Recipient name' }).fill('Terms test');
  await page.getByRole('button', { name: 'Generate invite' }).click();
  await page.getByRole('checkbox', { name: 'Include invitation message' }).uncheck();
  const invite = page.getByLabel('New invitation link');
  await expect(invite).toHaveValue(/\/join\//);
  const member = await appBrowser.newPage();
  await member.goto(await invite.inputValue());
  await expect(member.getByText(/you accept the/i)).toBeVisible();
  await member.getByLabel('Username').fill('terms-member');
  await member.getByLabel('Password').fill(password);
  for (const [label, path] of [['Terms of service', '/terms'], ['Privacy policy', '/privacy']]) {
    for (const area of [member.locator('form'), member.getByRole('contentinfo')]) {
      const popup = member.waitForEvent('popup', { timeout: 5000 });
      await area.getByRole('link', { name: label }).click();
      const policy = await popup;
      await expect(policy).toHaveURL(`${app.origin}${path}`);
      await policy.close();
      await expect(member.getByLabel('Username')).toHaveValue('terms-member');
      await expect(member.getByLabel('Password')).toHaveValue(password);
    }
  }
  const beforeRegistration = await page.request.get(`${app.origin}/api/admin/members`);
  expect((await beforeRegistration.json() as { username: string }[]).some(person => person.username === 'terms-member')).toBe(false);
  await member.getByRole('button', { name: 'Agree and create account' }).click();
  await expect(member.getByRole('heading', { name: 'Before you continue' })).toHaveCount(0);
  await expect(member).toHaveURL(/\/setup/);
});

app('legal footer appears on sign-in, registration and account only', async ({ app, page, appBrowser }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const footer = page.getByRole('contentinfo').filter({ hasText: 'Virtue Crew contributors' });
  async function checkFooter() {
    await expect(footer).toHaveCount(1);
    await expect(footer).toContainText(`© ${new Date().getFullYear()} Virtue Crew contributors`);
    for (const [name, path] of [['Terms of service', '/terms'], ['Privacy policy', '/privacy']]) {
      const link = footer.getByRole('link', { name, exact: true });
      await expect(link).toHaveAttribute('href', path);
      await link.click();
      await expect(page).toHaveURL(`${app.origin}${path}`);
      await page.goBack();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  }
  await page.goto(`${app.origin}/login`);
  await checkFooter();
  await signIn(page, username);
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(`${app.origin}/admin/invites`);
  await page.getByRole('textbox', { name: 'Recipient name' }).fill('Footer test');
  await page.getByRole('button', { name: 'Generate invite' }).click();
  await page.getByRole('checkbox', { name: 'Include invitation message' }).uncheck();
  const invite = page.getByLabel('New invitation link');
  await expect(invite).toHaveValue(/\/join\//);
  const member = await appBrowser.newPage({ viewport: { width: 320, height: 740 } });
  await member.goto(await invite.inputValue());
  const registrationFooter = member.getByRole('contentinfo').filter({ hasText: 'Virtue Crew contributors' });
  await expect(registrationFooter).toHaveCount(1);
  await expect(registrationFooter.getByRole('link', { name: 'Terms of service' })).toHaveAttribute('href', '/terms');
  await expect(registrationFooter.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy');
  await page.goto(app.origin);
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await checkFooter();
  for (const path of ['/meetups', '/chat', '/setup', '/profile']) {
    await page.goto(`${app.origin}${path}`);
    await expect(footer).toHaveCount(0);
  }
  await page.goto(`${app.origin}/profile#account`);
  await checkFooter();
  await openProfileSection(page, 'Sharing and Privacy');
  await expect(footer).toHaveCount(0);
  await page.goto(`${app.origin}/reset/invalid`);
  await expect(footer).toHaveCount(0);
});

app('Home keeps the legal footer while loading and after an error', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const release = Promise.withResolvers<void>();
  await page.route('**/api/home', async route => { await release.promise; await route.continue(); });
  await page.goto(app.origin);
  const footer = page.getByRole('contentinfo').filter({ hasText: 'Virtue Crew contributors' });
  await expect(footer).toHaveCount(1);
  await expect(footer.getByRole('link', { name: 'Terms of service' })).toHaveAttribute('href', '/terms');
  release.resolve();
  await page.unrouteAll({ behavior: 'wait' });
  await page.route('**/api/home', route => route.fulfill({ status: 500, json: { message: 'Dashboard unavailable' } }));
  await page.reload();
  await expect(page.getByText('Dashboard unavailable')).toBeVisible();
  await expect(footer).toHaveCount(1);
  await expect(footer.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute('href', '/privacy');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

checkShutdownOrder('graceful shutdown starts after browser contexts close', async ({ page, appBrowser, app }) => {
  await page.goto(app.origin);
  const context = await appBrowser.newContext();
  await context.newPage();
  await appBrowser.newPage();
});

app('opening the app and interacting reports activity without idle reports', async ({ app, appBrowser }) => {
  const page = await appBrowser.newPage({ timezoneId: 'America/Chicago' });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.clock.install();
  const activityPath = `${app.origin}/api/auth/activity`;
  const reports: string[] = [];
  page.on('request', request => {
    if (request.url() === activityPath) reports.push(request.method());
  });
  const activityReport = () => page.waitForResponse(activityPath, { timeout: 5000 });

  const opening = activityReport();
  await page.goto(`${app.origin}/admin/users`);
  const opened = await opening;
  assert.equal(opened.status(), 204);
  assert.equal(await opened.request().headerValue('x-notification-time-zone'), 'America/Chicago');
  await page.getByRole('button', { name: 'Keep my time zone' }).click();
  const heading = page.getByRole('heading', { name: 'Admin', exact: true });
  await heading.click();
  await page.clock.fastForward(61_000);
  await expect(page.getByRole('columnheader', { name: 'Last active' })).toBeVisible();
  assert.deepEqual(reports, ['POST']);

  await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }));
  await heading.click();
  assert.deepEqual(reports, ['POST']);

  const foreground = activityReport();
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal((await foreground).status(), 204);

  await page.clock.fastForward(61_000);
  const interaction = activityReport();
  await heading.click();
  assert.equal((await interaction).status(), 204);
  assert.deepEqual(reports, ['POST', 'POST', 'POST']);
  await page.close();
});

async function saveWindow(page: Page, date: string, start: string, end: string) {
  await page.getByRole('button', { name: 'Add a Date and Time' }).click();
  const window = page.getByRole('group', { name: 'Window 1', exact: true });
  await window.getByLabel('Date', { exact: true }).fill(date);
  await window.getByLabel('From', { exact: true }).fill(start);
  await window.getByLabel('Until', { exact: true }).fill(end);
  await saveFreeTime(page);
}

async function saveFreeTime(page: Page) {
  await page.getByRole('button', { name: 'Save free time' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Free time saved.' })).toBeVisible();
}

// The one button of the planning form and of a reschedule, whatever it currently says.
const planButton = (scope: Page | Locator) => scope.locator('.plan-actions').getByRole('button');

async function pickListedTime(scope: Page | Locator, region = 'Selected dates') {
  await scope.getByRole('region', { name: region }).getByRole('radio').first().check();
}

// With no saved free time the time field is already open.
async function typeTime(scope: Page | Locator, time: string) {
  const other = scope.getByRole('radio', { name: 'Pick another time' });
  const field = scope.getByLabel('Start time', { exact: true });
  await expect(other.or(field).first()).toBeVisible();
  if (await other.isVisible()) await other.check();
  await field.fill(time);
}

async function openMoreDetails(page: Page) {
  await page.getByRole('button', { name: /^More Details/ }).click();
}

async function openFreeTime(page: Page) {
  await page.getByRole('main').getByRole('link', { name: 'Free Time', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Free Time', exact: true })).toBeVisible();
}

app('travel keeps schedule inputs in the saved zone until it is changed in Profile', async ({ app, page, appBrowser }) => {
  const navigateToFreeTime = (viewer: Page) => viewer.getByRole('navigation', { name: 'Main navigation' })
    .getByRole('link', { name: 'Free Time', exact: true }).click();
  await page.goto(app.origin);
  await signIn(page, username);
  await navigateToFreeTime(page);
  const future = new Date(Date.now() + 7 * 86_400_000);
  const date = future.toISOString().slice(0, 10);
  const start = `${date}T16:00:00.000Z`;
  const end = `${date}T19:00:00.000Z`;
  // Both American zones switch on the same dates. Compute the dated fixture's
  // equivalent 09:00 Pacific instant for either season using the platform.
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', timeZoneName: 'short' })
    .formatToParts(new Date(start)).find(part => part.type === 'timeZoneName')?.value === 'PST' ? 1 : 0;
  const window = {
    start: new Date(Date.parse(start) + offset * 3_600_000).toISOString(),
    end: new Date(Date.parse(end) + offset * 3_600_000).toISOString(),
  };
  const api = `${app.origin}/api`;
  const weekly = [{ days: [future.getUTCDay()], start: '09:00', end: '12:00', exceptions: [] }];
  await expect(await page.request.put(`${api}/me/availability`, { data: { windows: [], weekly } })).toBeOK();
  const created = await page.request.post(`${api}/meetups`, {
    data: { title: 'Home hours meetup', startDate: date, endDate: date, durationMinutes: 180 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  expect(await (await page.request.get(`${api}/meetups/${id}`)).json())
    .toMatchObject({ suggestions: [{ ...window, count: 1, includesMe: true }] });
  await expect(await page.request.post(`${api}/meetups/${id}/proposal`, {
    data: { start: window.start, proposalVersion: 0 },
  })).toBeOK();
  await expect(await page.request.patch(`${api}/me/availability`, { data: { add: [window], remove: [] } })).toBeOK();

  const traveling = await appBrowser.newContext({ timezoneId: 'America/New_York' });
  try {
    const viewer = await traveling.newPage();
    await viewer.goto(app.origin);
    await signIn(viewer, username);
    const prompt = viewer.getByRole('dialog', { name: 'Update your time zone?' });
    await expect(prompt).toContainText(pacificZone);
    await expect(prompt).toContainText('America/New_York');
    await prompt.getByRole('button', { name: 'Keep my time zone' }).click();
    await viewer.reload();
    await navigateToFreeTime(viewer);
    const home = viewer.getByLabel('Time Zone', { exact: true });
    const weeklyWindow = viewer.getByRole('group', { name: 'Weekly window 1', exact: true });
    const datedWindow = viewer.getByRole('group', { name: 'Window 1', exact: true });
    await expect(home).toHaveCount(0);
    await expect(viewer.getByLabel('Home Time Zone', { exact: true })).toHaveCount(0);
    await expect(prompt).toHaveCount(0);
    await expect(weeklyWindow.getByLabel('From')).toHaveValue('09:00');
    await expect(weeklyWindow.getByLabel('Until')).toHaveValue('12:00');
    await expect(datedWindow.getByLabel('From')).toHaveValue('09:00');
    await expect(datedWindow.getByLabel('Until')).toHaveValue('12:00');
    await viewer.goto(`${app.origin}/meetups/${id}`);
    await expect(viewer.getByText(/12:00.*3:00.*PM.*E[DS]T/)).toBeVisible();
    await viewer.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
    await openProfileSection(viewer, 'About You');
    await expect(home).toHaveValue(pacificZone);
    await home.selectOption('America/Denver');
    await viewer.getByRole('button', { name: 'Save changes' }).click();
    await expect(viewer.getByText('Profile saved.', { exact: true })).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await home.selectOption('America/New_York');
    await viewer.getByRole('button', { name: 'Save changes' }).click();
    await expect(viewer.getByText('Profile saved.', { exact: true })).toBeVisible();
    await viewer.reload();
    await expect(home).toHaveValue('America/New_York');
    await navigateToFreeTime(viewer);
    await expect(weeklyWindow.getByLabel('From')).toHaveValue('09:00');
    await expect(datedWindow.getByLabel('From')).toHaveValue('12:00');
    const options = viewer.waitForRequest(`${api}/meetups/time-options`);
    await viewer.goto(`${app.origin}/meetups/new`);
    await expect(viewer.getByRole('heading', { name: 'Plan a Meetup' })).toBeVisible();
    await expect(viewer.getByLabel('Planning Time Zone')).toHaveCount(0);
    expect((await options).postDataJSON()).toMatchObject({ planningTimeZone: 'America/New_York' });
    await viewer.goto(`${app.origin}/meetups/${id}`);
    await viewer.getByRole('button', { name: 'Propose another time' }).click();
    await expect(viewer.getByText(`Times for this meetup use ${pacificZone}.`, { exact: true })).toBeVisible();
    expect(await (await viewer.request.get(`${api}/me/availability`)).json())
      .toEqual({ homeTimeZone: 'America/New_York', windows: [window], weekly });
    expect(await (await viewer.request.get(`${api}/meetups/${id}`)).json())
      .toMatchObject({ planningTimeZone: 'America/Los_Angeles', proposedStart: window.start });
  } finally {
    await traveling.close();
  }
});

app('time zone changes defer to a schedule draft and can be retried safely', async ({ app, appBrowser }) => {
  const api = `${app.origin}/api`;
  await using page = await appBrowser.newPage({ timezoneId: undefined });
  const cdp = await page.context().newCDPSession(page);
  async function detect(timezoneId: string) {
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  }
  await detect('US/Pacific');
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/free-time`);
  const prompt = page.getByRole('dialog', { name: 'Update your time zone?' });
  const add = page.getByRole('button', { name: 'Add a Date and Time' });
  await expect(add).toBeVisible();
  await expect(prompt).toHaveCount(0);

  await detect('America/Vancouver');
  await expect(prompt).toContainText('America/Vancouver');
  await prompt.getByRole('button', { name: 'Keep my time zone' }).click();
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await page.getByRole('button', { name: 'Weekday Evenings' }).click();
  await saveWindow(page, date, '09:00', '10:00');
  const saved = page.getByRole('group', { name: 'Window 1', exact: true });
  const before = await (await page.request.get(`${api}/me/availability`)).json();
  await add.click();
  const window = page.getByRole('group', { name: 'Window 2', exact: true });
  await window.getByLabel('From', { exact: true }).fill('09:00');
  await detect('America/New_York');
  await expect(prompt).toHaveCount(0);
  await expect(window.getByLabel('From', { exact: true })).toHaveValue('09:00');
  await window.getByRole('button', { name: 'Remove window 2' }).click();
  await expect(prompt).toContainText('America/New_York');
  await page.route(`${api}/me`, route => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 503, json: { message: 'Please try again.' } }) : route.fallback(), { times: 1 });
  const update = prompt.getByRole('button', { name: 'Update time zone' });
  await update.click();
  await expect(prompt.getByRole('alert')).toHaveText('Please try again.');
  expect(await (await page.request.get(`${api}/me`)).json()).toMatchObject({ homeTimeZone: pacificZone });
  await expect(await page.request.patch(`${api}/me`, { data: { aboutMe: 'Updated in another tab.' } })).toBeOK();
  await update.click();
  await expect(prompt).toHaveCount(0);
  await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Time zone updated.');

  await expect(saved.getByLabel('From', { exact: true })).toHaveValue('12:00');
  await expect(saved.getByLabel('Until', { exact: true })).toHaveValue('13:00');
  await expect(page.getByRole('group', { name: 'Weekly window 1' }).getByLabel('From', { exact: true })).toHaveValue('18:00');
  expect(await (await page.request.get(`${api}/me/availability`)).json())
    .toEqual({ ...before, homeTimeZone: 'America/New_York' });
  await saved.getByLabel('From', { exact: true }).fill('09:00');
  await saved.getByLabel('Until', { exact: true }).fill('10:00');
  await saveFreeTime(page);
  const localClock = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit' });
  const availability = await (await page.request.get(`${api}/me/availability`)).json();
  expect(availability.homeTimeZone).toBe('America/New_York');
  expect(availability.windows.map(({ start, end }: { start: string; end: string }) =>
    [localClock.format(new Date(start)), localClock.format(new Date(end))])).toEqual([['09:00', '10:00']]);
  await page.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'About You');
  await expect(page.getByLabel('About Me', { exact: true })).toHaveValue('Updated in another tab.');

  await expect(await page.request.patch(`${api}/me`, { data: { setupStep: 1, homeTimeZone: pacificZone } })).toBeOK();
  await page.goto(`${app.origin}/setup`);
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  await expect(prompt).toHaveCount(0);
  await page.getByRole('link', { name: 'Close setup' }).click();
  await openProfileSection(page, 'About You');
  await expect(page.getByLabel('Time Zone', { exact: true })).toHaveValue(pacificZone);
  await expect(prompt).toHaveCount(0);
});

async function signIn(page: Page, login: string, secret = password, accept = true) {
  await page.getByLabel('Username').fill(login);
  await page.getByLabel('Password').fill(secret);
  const loginResponse = page.waitForResponse(response => response.url().endsWith('/api/auth/login') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  if ((await loginResponse).ok() && accept) {
    const me = await page.request.get(new URL('/api/me', page.url()).href);
    if (me.ok() && (await me.json()).acceptedTermsVersion !== '2026-12-04') {
      await page.getByRole('button', { name: 'Agree and Continue' }).click();
    }
  }
}

// Sections open from the Profile list, so go back to the list first when one is already open.
async function openProfileSection(page: Page, name: 'About You' | 'Sharing and Privacy' | 'Notifications' | 'Account') {
  const list = page.getByRole('navigation', { name: 'Profile sections' });
  const back = page.getByRole('link', { name: 'Back to Profile', exact: true });
  await expect(list.or(back)).toBeVisible();
  if (await back.isVisible()) await back.click();
  await list.getByRole('link', { name, exact: true }).click();
}

// Opens the ⋯ menu on a meetup's page.
async function openMeetupMenu(page: Page) {
  await page.getByRole('button', { name: 'More actions' }).click();
}

async function createViewer(admin: Page | BrowserContext, viewer: Page | BrowserContext, origin: string, login: string, displayName = login) {
  await expect(await admin.request.post(`${origin}/api/admin/members`, {
    data: { username: login, password, displayName },
  })).toBeOK();
  await expect(await viewer.request.post(`${origin}/api/auth/login`, {
    data: { username: login, password },
  })).toBeOK();
  await acceptTerms(viewer, origin);
  await expect(await viewer.request.patch(`${origin}/api/me`, { data: { setupStep: 0 } })).toBeOK();
}

const nextMeetup = /^(Up Next|Finding a Time)/;

function homeRow(fields: { id: number; title: string } & Record<string, unknown>) {
  return {
    startDate: '2026-12-06', endDate: '2026-12-06', durationMinutes: 60, planningTimeZone: pacificZone, organizerId: 99,
    organizerName: 'Organizer', confirmedStart: null, proposedStart: null, meetingSpot: null, meetingAddress: null,
    meetupType: 'inPerson', hasVideoCall: false, proposalVersion: 1, rsvp: 'yes', proposalFitsSchedule: null, ...fields,
  };
}

app('Home is the landing page and the brand link returns to it', async ({ page, app }) => {
  const origin = await app.configureRoot();
  await signInOperator(page, origin);
  await page.goto(origin);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const brand = page.getByRole('banner').getByRole('link', { name: 'Virtue Crew', exact: true });
  const home = page.getByRole('heading', { name: 'Home', exact: true });
  const actions = ['Anyone Free?', 'Plan a Meetup', 'Call Someone'].map(name => page.getByRole('link', { name, exact: true }));
  const next = page.getByRole('region', { name: nextMeetup });

  async function expectHomeNavigation() {
    await expect(home).toBeVisible();
    await expect(brand).toHaveAttribute('href', '/');
    await expect(nav.getByRole('link').first()).toHaveText('Home');
    await expect(nav.locator('[aria-current="page"]')).toHaveText('Home');
  }

  async function expectQuickActions(direction: 'row' | 'column') {
    for (const action of actions) {
      await expect(action.locator('svg[aria-hidden="true"]')).toBeVisible();
      await expect(action).toHaveCSS('flex-direction', direction);
    }
    const [first, middle, last] = await Promise.all(actions.map(boundingBox));
    const content = await boundingBox(next);
    for (const box of [middle, last]) {
      expect(box.width).toBeCloseTo(first.width, 1);
      expect(box.height).toBeCloseTo(first.height);
      expect(box.y).toBeCloseTo(first.y);
    }
    expect(first.height).toBeGreaterThanOrEqual(44);
    expect(first.x).toBeCloseTo(content.x);
    expect(last.x + last.width).toBeCloseTo(content.x + content.width, 1);
  }

  await expectHomeNavigation();
  await expect(page.getByRole('heading', { name: 'Around the Crew' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Browse meetups' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your Meetups' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Ideas Gaining Interest' })).toHaveCount(0);
  const emptyFeed = await boundingBox(page.getByRole('region', { name: 'Around the Crew' }));
  const emptyCard = await boundingBox(next);
  expect(emptyFeed.x).toBeGreaterThan(emptyCard.x + emptyCard.width);
  await expectQuickActions('row');
  await page.getByRole('link', { name: 'Plan a Meetup' }).click();
  await expect(page).toHaveURL(`${origin}/meetups/new`);
  await expect(nav.getByRole('link', { name: 'Meetups', exact: true })).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: '← Meetups' }).click();
  await expect(page).toHaveURL(`${origin}/meetups`);
  await expect(page.locator('main')).toBeFocused();
  await brand.press('Enter');
  await expect(page).toHaveURL(`${origin}/`);
  await expectHomeNavigation();
  await expect(page.getByRole('link', { name: 'Anyone Free?', exact: true })).toHaveAttribute('href', '/meetups/anyone-free/new');
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const response = await page.request.post(`${origin}/api/meetups`, { data: {
    title: 'Coffee at the library', startDate: date, endDate: date, durationMinutes: 60, meetingSpot: 'Library lobby',
    start: `${date}T20:00:00Z`, planningTimeZone: 'UTC', acknowledgeAvailability: true,
  } });
  await expect(response).toBeOK();
  const { id } = await response.json() as { id: number };
  await expect(await page.request.post(`${origin}/api/meetups`, { data: {
    title: 'Another crew plan', startDate: date, endDate: date, durationMinutes: 60,
  } })).toBeOK();
  const ideaResponse = await page.request.post(`${origin}/api/activity-ideas`, { data: { title: 'Crew game night' } });
  await expect(ideaResponse).toBeOK();
  const { id: ideaId } = await ideaResponse.json() as { id: number };
  await page.reload();
  const feed = page.getByRole('region', { name: 'Around the Crew' });
  const others = page.getByRole('region', { name: 'Your Meetups' });
  await expect(next).toContainText('Library lobby');
  await expect(feed.getByRole('link', { name: 'Coffee at the library' })).toHaveAttribute('href', `/meetups/${id}`);
  await expect(others).toContainText('Another crew plan');
  await expect(others).toContainText('Time to come');
  await expect(others.getByRole('link', { name: 'See All' })).toHaveAttribute('href', '/meetups');
  const announcement = await page.request.post(`${origin}/api/chat/announcements/messages`, { data: {
    clientId: 'home-live-announcement', body: 'A temporary crew announcement',
  } });
  await expect(announcement).toBeOK();
  const posted = await announcement.json() as { id: number };
  await expect(feed).toContainText('A temporary crew announcement');
  await expect(await page.request.delete(`${origin}/api/chat/announcements/messages/${posted.id}`)).toBeOK();
  await expect(feed).not.toContainText('A temporary crew announcement');
  expect((await boundingBox(others)).x).toBeLessThan((await boundingBox(feed)).x);
  expect((await boundingBox(next)).y).toBeCloseTo((await boundingBox(feed)).y, 0);
  await page.setViewportSize({ width: 320, height: 740 });
  await expectHomeNavigation();
  await expectQuickActions('column');
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect((await boundingBox(others)).y).toBeLessThan((await boundingBox(feed)).y);
  await expect(next).toContainText('Proposed');
  await feed.getByRole('link', { name: 'Crew game night' }).click();
  await expect(page).toHaveURL(`${origin}/meetups/ideas/${ideaId}`);
  await expect(page.getByRole('article', { name: 'Crew game night' })).toBeVisible();
  await expect(page.locator('main')).toBeFocused();
  await brand.press('Enter');
  await expect(page).toHaveURL(`${origin}/`);
  await expectHomeNavigation();
  await next.click({ position: { x: 12, y: 12 } });
  await expect(page).toHaveURL(`${origin}/meetups/${id}`);
  await expect(nav.getByRole('link', { name: 'Meetups', exact: true })).toHaveAttribute('aria-current', 'page');
});

app('Home groups activity at device-local midnight without moving the mobile ideas card', async ({ page, app }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.clock.setFixedTime(new Date('2026-12-05T09:00:00Z'));
  await page.setViewportSize({ width: 390, height: 844 });
  const feed = [
    '2026-12-05T08:30:00Z', '2026-12-05T08:00:00Z', '2026-12-05T07:59:00Z',
    '2026-12-04T23:59:00Z', '2026-12-04T00:01:00Z',
  ].map((timestamp, index) => ({
    key: `meetup-${index}`, kind: 'meetup', createdAt: Date.parse(timestamp), href: `/meetups/${index + 1}`,
    title: `Crew plan ${index + 1}`, detail: null,
  }));
  await page.route('**/api/home', route => route.fulfill({ json: {
    feed, featured: null, yourMeetups: [], upcoming: [], invitation: null, comingUp: [], attention: [], reminders: [], awaitingReply: [],
    ideasGainingInterest: [{ id: 1, title: 'Crew game night', interestCount: 2, expiresAt: Date.parse('2026-12-06T09:00:00Z') }],
  } }));
  await page.goto(app.origin);
  const activity = page.getByRole('region', { name: 'Around the Crew' });
  const ideas = activity.getByRole('heading', { name: 'Ideas Gaining Interest' });
  await expect(activity.getByRole('separator').or(activity.locator('time')).or(ideas)).toHaveText([
    '30 min ago', '1 hr ago',
    'Yesterday', 'Yesterday', 'Ideas Gaining Interest', 'Yesterday',
    'Dec 3', 'Dec 3',
  ]);
});

app('Home summarizes coming plans and wraps the hero on narrow screens', async ({ page, app }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const now = Date.now();
  const title = 'A long meetup title ' + 'forTheWholeCrew'.repeat(5);
  const address = 'A long street address ' + 'nearTheLibrary'.repeat(5);
  const plans = Array.from({ length: 4 }, (_, index) => homeRow({
    id: index + 1, title: index === 0 ? title : `Upcoming plan ${index + 1}`,
    confirmedStart: new Date(now + (index + 1) * 86_400_000).toISOString(), meetingAddress: address,
  }));
  await page.route('**/api/home', route => route.fulfill({ json: {
    feed: [], featured: { meetup: plans[0], reason: 'upNext', replyNeeded: 0 }, yourMeetups: plans.slice(1),
    attention: [], reminders: [], ideasGainingInterest: [],
  } }));
  await page.goto(app.origin);
  const others = page.getByRole('region', { name: 'Your Meetups' });
  await expect(others.getByRole('listitem').getByRole('link')).toHaveCount(3);
  await expect(others.getByRole('listitem').locator('strong')).toHaveText(['Upcoming plan 2', 'Upcoming plan 3', 'Upcoming plan 4']);
  const all = others.getByRole('link', { name: 'See All' });
  await expect(all).toHaveAttribute('href', '/meetups');
  expect((await boundingBox(all)).height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 320, height: 740 });
  const hero = page.getByRole('region', { name: nextMeetup });
  await expect(hero.getByText(address, { exact: true })).toBeVisible();
  const chevron = await boundingBox(hero.locator('.lucide-chevron-right'));
  const titleBox = await boundingBox(hero.getByRole('heading', { name: title }));
  expect(chevron.x).toBeGreaterThanOrEqual(titleBox.x + titleBox.width);
  await expect(hero.getByRole('link', { name: new RegExp(`^View Meetup: ${title}$`) })).toHaveAttribute('href', '/meetups/1');
  await expect(hero.getByRole('button', { name: 'Join call', exact: true })).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  expect((await boundingBox(all)).height).toBeGreaterThanOrEqual(44);
});

app('Home keeps a joinable virtual meetup featured until its scheduled end', async ({ page, app }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const now = Date.now();
  const date = new Date(now + 86_400_000).toISOString().slice(0, 10);
  async function createMeetup(title: string, start: number, meetupType: 'inPerson' | 'virtual', videoRoom = false): Promise<number> {
    const response = await page.request.post(`${api}/meetups`, { data: { title, startDate: date, endDate: date, durationMinutes: 60, meetupType } });
    await expect(response).toBeOK();
    const { id } = await response.json() as { id: number };
    app.setMeetupStart(id, start, videoRoom);
    return id;
  }
  await createMeetup('Library coffee in progress', now - 30 * 60_000, 'inPerson');
  await createMeetup('Virtual coffee without a room', now - 20 * 60_000, 'virtual');
  const current = await createMeetup('Virtual coffee in progress', now - 15 * 60_000, 'virtual', true);
  const following = await createMeetup('Future library coffee', now + 2 * 60 * 60_000, 'inPerson');
  const featured = async () => {
    const response = await page.request.get(`${api}/home`);
    await expect(response).toBeOK();
    const { upcoming } = await response.json() as { upcoming: { id: number }[] };
    return upcoming[0]?.id;
  };
  expect(await featured()).toBe(current);
  app.setMeetupStart(current, now - 60 * 60_000);
  expect(await featured()).toBe(following);
});

async function expectJoinFillsCard(card: Locator, join: Locator) {
  const [cardBox, joinBox] = await Promise.all([card.boundingBox(), join.boundingBox()]);
  if (!cardBox || !joinBox) throw new Error('Card or Join call button is not visible');
  const left = joinBox.x - cardBox.x;
  const right = cardBox.x + cardBox.width - (joinBox.x + joinBox.width);
  const bottom = cardBox.y + cardBox.height - (joinBox.y + joinBox.height);
  expect(Math.abs(left - right)).toBeLessThanOrEqual(1);
  expect(Math.abs(bottom - left)).toBeLessThanOrEqual(1);
}

app('Home opens the featured call before start and advances at the scheduled end', async ({ page, app }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const now = Math.floor(Date.now() / 1000) * 1000;
  const start = now + 16 * 60_000;
  const end = start + 30 * 60_000;
  const date = new Date(start).toISOString().slice(0, 10);
  const meetup = homeRow({ id: 1, title: 'Virtual crew coffee', confirmedStart: new Date(start).toISOString(), durationMinutes: 30,
    startDate: date, endDate: date, meetingAddress: null, meetupType: 'virtual', hasVideoCall: true });
  const following = { ...meetup, id: 2, title: 'Later crew coffee', confirmedStart: new Date(end + 60 * 60_000).toISOString() };
  await page.clock.install({ time: now });
  await page.route('**/api/home', async route => {
    const time = await page.evaluate(() => Date.now());
    return route.fulfill({ json: { feed: [], featured: { meetup: time < end ? meetup : following, reason: 'today', replyNeeded: 0 },
      yourMeetups: time < end ? [following] : [], attention: [], reminders: [], ideasGainingInterest: [] } });
  });
  await page.route('**/api/meetups/1/join', route => route.fulfill({ status: 503, json: { message: 'Video service unavailable' } }));
  await page.goto(app.origin);
  const hero = page.getByRole('region', { name: nextMeetup });
  const join = hero.getByRole('button', { name: 'Join call', exact: true });
  await expect(hero.getByRole('link', { name: 'View Meetup: Virtual crew coffee' })).toHaveAttribute('href', '/meetups/1');
  await expect(join).toHaveCount(0);
  await page.clock.fastForward(60_000);
  await expect(join).toBeEnabled();
  await expectJoinFillsCard(hero, join);
  await join.click();
  await expect(hero.getByRole('status')).toHaveText('Video service unavailable');
  await expect(page).toHaveURL(`${app.origin}/`);
  await page.clock.fastForward(15 * 60_000);
  await expect(hero.getByRole('heading', { name: meetup.title })).toBeVisible();
  await expect(join).toBeEnabled();
  await page.clock.fastForward(30 * 60_000);
  await expect(hero.getByRole('link', { name: 'View Meetup: Later crew coffee' })).toHaveAttribute('href', '/meetups/2');
  await expect(join).toHaveCount(0);
});

app('Home refreshes time-limited cards without leaving the page', async ({ page, app }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const now = Date.now();
  await page.clock.install({ time: now });
  let replyExpired = false;
  let ideaExpired = false;
  await page.route('**/api/home', route => {
    return route.fulfill({ json: {
      feed: [], featured: null, attention: [], reminders: [],
      yourMeetups: !replyExpired ? [homeRow({ id: 100, title: 'Starting soon', confirmedStart: new Date(now + 10_000).toISOString() })] : [],
      ideasGainingInterest: !ideaExpired ? [{ id: 100, title: 'Expiring soon', interestCount: 2, expiresAt: now + 20_000 }] : [],
    } });
  });
  await page.goto(app.origin);
  await expect(page.getByRole('link', { name: /Starting soon/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Expiring soon/ })).toBeVisible();
  await expect(page.getByRole('region', { name: nextMeetup })).not.toContainText('No upcoming meetups yet');
  await page.clock.runFor(1000);
  replyExpired = true;
  await page.clock.fastForward(10_001);
  await expect(page.getByRole('link', { name: /Starting soon/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Expiring soon/ })).toBeVisible();
  ideaExpired = true;
  await page.clock.fastForward(10_000);
  await expect(page.getByRole('region', { name: 'Ideas Gaining Interest' })).toHaveCount(0);
});

app('Home surfaces replies and ranked ideas around the full responsive feed', async ({ page, app, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using viewer = await appBrowser.newPage();
  await createViewer(page, viewer, origin, 'home-dashboard-viewer');
  const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  const replyTitle = 'A very long meetup title ' + 'forTheWholeCrew'.repeat(5);
  const ideaTitle = 'A very long activity idea ' + 'forTheWholeCrew'.repeat(5);
  const createMeetup = async (title: string, hour: string) => {
    const response = await page.request.post(`${api}/meetups`, { data: {
      title, startDate: date, endDate: date, durationMinutes: 60,
      start: `${date}T${hour}:00:00Z`, planningTimeZone: 'UTC', acknowledgeAvailability: true,
    } });
    await expect(response).toBeOK();
    return (await response.json() as { id: number }).id;
  };
  const heroId = await createMeetup('The first invitation', '18');
  const replyId = await createMeetup(replyTitle, '20');
  const proposedIdea = await page.request.post(`${api}/activity-ideas`, { data: { title: ideaTitle } });
  await expect(proposedIdea).toBeOK();
  const { id: ideaId } = await proposedIdea.json() as { id: number };
  await expect(await page.request.post(`${api}/activity-ideas`, { data: { title: 'An idea without interest' } })).toBeOK();
  await expect(await page.request.post(`${api}/chat/crew/messages`, { data: {
    clientId: 'home-unread-message', body: 'An unread crew message',
  } })).toBeOK();

  await viewer.setViewportSize({ width: 1024, height: 800 });
  await viewer.goto(origin);
  const card = viewer.getByRole('region', { name: nextMeetup });
  const others = viewer.getByRole('region', { name: 'Your Meetups' });
  const ideas = viewer.getByRole('region', { name: 'Ideas Gaining Interest' });
  const feed = viewer.getByRole('region', { name: 'Around the Crew' });
  const feedItems = feed.getByRole('listitem').filter({ has: viewer.locator('time') });
  await expect(card.getByRole('link', { name: 'View Meetup: The first invitation' })).toHaveAttribute('href', `/meetups/${heroId}`);
  await expect(others.getByRole('link', { name: 'The first invitation' })).toHaveCount(0);
  await expect(others.getByRole('link', { name: replyTitle })).toHaveAttribute('href', `/meetups/${replyId}`);
  await expect(viewer.getByRole('main').getByRole('link', { name: /unread/i })).toHaveCount(0);
  await expect(ideas).toHaveCount(0);
  await expect(await page.request.put(`${api}/activity-ideas/${ideaId}/interest`, { data: { interested: true } })).toBeOK();
  await expect(ideas.getByText('1 interested')).toBeVisible();
  expect((await boundingBox(ideas)).x).toBeLessThan((await boundingBox(feed)).x);
  expect((await boundingBox(ideas)).y).toBeGreaterThan((await boundingBox(others)).y);
  const desktopFeed = await feedItems.getByRole('link').allTextContents();
  expect(desktopFeed.length).toBeGreaterThanOrEqual(4);
  expect((await boundingBox(feed)).x).toBeGreaterThan((await boundingBox(card)).x + (await boundingBox(card)).width);
  expect(Math.abs((await boundingBox(feed)).y - (await boundingBox(card)).y)).toBeLessThanOrEqual(1);
  const feedLink = await boundingBox(feedItems.first().getByRole('link'));
  const firstFeedPanel = await boundingBox(feed.locator('.panel').first());
  expect(feedLink.height).toBeCloseTo(firstFeedPanel.height, 0);
  expect(feedLink.width).toBeCloseTo(firstFeedPanel.width, 0);
  await viewer.setViewportSize({ width: 1023, height: 800 });
  await expect.poll(async () => (await boundingBox(feed)).x).toBeCloseTo((await boundingBox(card)).x, 0);

  await viewer.setViewportSize({ width: 320, height: 740 });
  await viewer.reload();
  await expect(others).toBeVisible();
  expect((await boundingBox(others)).y).toBeLessThan((await boundingBox(feed)).y);
  await expect(ideas).toHaveCount(1);
  await expect(feedItems.getByRole('link')).toHaveText(desktopFeed);
  const focusedFeedLink = feedItems.nth(3).getByRole('link');
  await focusedFeedLink.focus();
  await expect(await page.request.put(`${api}/activity-ideas/${ideaId}/interest`, { data: { interested: false } })).toBeOK();
  await expect(ideas).toHaveCount(0);
  await expect(focusedFeedLink).toBeFocused();
  await expect(await page.request.put(`${api}/activity-ideas/${ideaId}/interest`, { data: { interested: true } })).toBeOK();
  await expect(ideas).toHaveCount(1);
  await expect(focusedFeedLink).toBeFocused();
  expect((await boundingBox(feedItems.nth(2))).y).toBeLessThan((await boundingBox(ideas)).y);
  expect((await boundingBox(feedItems.nth(3))).y).toBeGreaterThan((await boundingBox(ideas)).y);
  await expect.poll(() => viewer.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  for (const link of [others.getByRole('link', { name: 'See All' }), ideas.getByRole('link', { name: 'Browse activity ideas' })]) {
    expect((await boundingBox(link)).height).toBeGreaterThanOrEqual(44);
  }
  await expect(ideas.getByRole('link', { name: 'Browse activity ideas' })).toHaveAttribute('href', '/meetups/ideas');
  await ideas.getByRole('link', { name: ideaTitle }).click();
  await expect(viewer).toHaveURL(`${origin}/meetups/ideas/${ideaId}`);
  await viewer.getByRole('button', { name: 'I’m Interested' }).click();
  await expect(viewer.getByText('2 interested')).toBeVisible();
  await viewer.goBack();
  await expect(ideas.getByText('2 interested')).toBeVisible();
  await others.getByRole('link', { name: replyTitle }).click();
  await expect(viewer).toHaveURL(`${origin}/meetups/${replyId}`);
  await viewer.getByRole('button', { name: 'Maybe', exact: true }).click();
  await expect(viewer.getByText('You might make it. The crew can see your reply.')).toBeVisible();
  await viewer.goBack();
  // Leaving Home ends the visit, so the card follows the rule again.
  await expect(card.getByRole('link', { name: 'View Meetup: The first invitation' })).toBeVisible();
  await expect(others.getByRole('listitem')).toContainText(['Maybe']);
});

app('Home keeps the card a member replied to while it changes, and offers the next', async ({ page, app, appBrowser }) => {
  test.setTimeout(90_000);
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using viewer = await appBrowser.newPage();
  await createViewer(page, viewer, origin, 'home-reply', 'New Arrival');
  const createMeetup = async (title: string, days: number) => {
    const start = new Date(Date.now() + days * 86_400_000).toISOString();
    const date = start.slice(0, 10);
    const response = await page.request.post(`${api}/meetups`, { data: {
      title, startDate: date, endDate: date, durationMinutes: 60, start, planningTimeZone: 'UTC', acknowledgeAvailability: true,
    } });
    await expect(response).toBeOK();
    return (await response.json() as { id: number }).id;
  };
  const first = await createMeetup('Coffee and a walk', 3);
  await createMeetup('Board games', 5);

  await viewer.setViewportSize({ width: 390, height: 844 });
  await viewer.goto(origin);
  const card = viewer.getByRole('region', { name: nextMeetup });
  const title = card.getByRole('link', { name: 'View Meetup: Coffee and a walk' });
  const yes = card.getByRole('button', { name: 'Yes', exact: true });
  await expect(card.getByRole('heading', { name: 'Up Next · Reply Needed' })).toBeVisible();
  // A new member does not see their own arrival.
  await expect(viewer.getByRole('region', { name: 'Around the Crew' })).toBeVisible();
  await expect(viewer.getByText('New Arrival joined the crew')).toHaveCount(0);

  // The proposal moves between the tap and the server's answer.
  await viewer.route('**/api/meetups/*/rsvp', async route => {
    const start = new Date(Date.now() + 4 * 86_400_000).toISOString();
    await expect(await page.request.post(`${api}/meetups/${first}/proposal`, { data: {
      proposalVersion: 1, startDate: start.slice(0, 10), endDate: start.slice(0, 10), start, acknowledgeAvailability: true,
    } })).toBeOK();
    await route.continue();
  }, { times: 1 });
  const spoken = card.getByRole('status').filter({ hasText: /Awaiting your reply|You’re going|You might make it|You can’t make it/ });
  await expect(yes).toBeVisible();
  await expect(spoken).toHaveCount(0);
  for (const width of [320, 390]) {
    await viewer.setViewportSize({ width, height: 844 });
    for (const size of ['32px', '']) {
      await viewer.evaluate(size => { document.documentElement.style.fontSize = size; }, size);
      for (const name of ['Yes', 'Maybe', 'No']) {
        expect(await card.getByRole('button', { name, exact: true }).evaluate(button => {
          const range = document.createRange();
          range.selectNodeContents([...button.childNodes].find(node => node.textContent?.trim() && node.nodeType === Node.TEXT_NODE)!);
          return range.getClientRects().length;
        }), `${name} stays on one line at ${width}px ${size}`).toBe(1);
      }
    }
  }
  await expect(yes).not.toHaveAttribute('aria-disabled', 'true');
  await yes.focus();
  await yes.press('Enter');
  await expect(card.getByText('The proposed time changed. Refresh and try again.')).toBeVisible();
  await expect(title).toBeVisible();
  await expect(yes).toHaveAttribute('aria-pressed', 'false');
  await expect(yes).not.toHaveAttribute('aria-disabled', 'true');

  await yes.press('Enter');
  await expect(yes).toHaveAttribute('aria-pressed', 'true');
  await expect(viewer.getByText('Reply saved.')).toBeVisible();
  await expect(card).toContainText('You’re going.');
  await expect(spoken).toHaveCount(0);
  await expect(yes).toBeFocused();
  await expect(card.getByRole('link', { name: 'Next: Board games' })).toBeVisible();

  // The server now picks an earlier meetup, which waits for the next visit.
  await createMeetup('Breakfast first', 2);
  await expect(card.getByRole('link', { name: 'Next: Breakfast first' })).toBeVisible();
  await expect(title).toBeVisible();
  await expect(yes).toBeFocused();

  await expect(card).toContainText('Proposed');
  await expect(await page.request.post(`${api}/meetups/${first}/confirm`, { data: { proposalVersion: 2 } })).toBeOK();
  await expect(card).not.toContainText('Proposed');
  await expect(yes).toBeFocused();

  app.setMeetupStart(first, Date.now() - 60_000);
  await viewer.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card.getByText('Happening now')).toBeVisible();
  await expect(yes).toHaveCount(0);
  await expect(card).toBeFocused();

  await expect(await page.request.delete(`${api}/meetups/${first}`)).toBeOK();
  await expect(card.getByText('This meetup is no longer available.')).toBeVisible();
  await card.getByRole('link', { name: 'Next: Breakfast first' }).click();
  await expect(viewer.getByRole('heading', { name: 'Breakfast first' })).toBeVisible();
});

app('Home replies to a series date that has no meetup yet and follows the new meetup', async ({ page, app, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using viewer = await appBrowser.newPage();
  await createViewer(page, viewer, origin, 'home-series');
  const start = new Date(Date.now() + 2 * 86_400_000);
  start.setUTCHours(20, 0, 0, 0);
  const date = start.toISOString().slice(0, 10);
  const response = await page.request.post(`${api}/meetups`, { data: {
    title: 'Weekly walk', startDate: date, endDate: date, durationMinutes: 60, start: start.toISOString(),
    planningTimeZone: pacificZone, recurrence: { key: 'home-series', acknowledgeDst: true },
  } });
  await expect(response).toBeOK();
  const { id: current } = await response.json() as { id: number };
  await expect(await page.request.post(`${api}/meetups/${current}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  // The date under way was never answered, so the next one is on the card.
  app.setMeetupStart(current, Date.now() - 10 * 60_000);

  await viewer.goto(origin);
  const card = viewer.getByRole('region', { name: nextMeetup });
  const title = card.getByRole('link', { name: 'View Meetup: Weekly walk' });
  const maybe = card.getByRole('button', { name: 'Maybe', exact: true });
  await expect(title).toHaveAttribute('href', /\/meetups\?series=\d+&date=1$/);
  // Replies are ignored while Home refreshes, which it does once more when live updates connect.
  await viewer.waitForLoadState('networkidle');
  await expect(maybe).not.toHaveAttribute('aria-disabled', 'true');
  await maybe.focus();
  await maybe.press('Enter');
  await expect(maybe).toHaveAttribute('aria-pressed', 'true');
  await expect(title).toHaveAttribute('href', /\/meetups\/\d+$/);
  await expect(maybe).toBeFocused();
  const created = Number((await title.getAttribute('href'))!.split('/').pop());
  await expect(card).toContainText('Proposed');
  await expect(await page.request.post(`${api}/meetups/${created}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await expect(card).not.toContainText('Proposed');
  await expect(maybe).toHaveAttribute('aria-pressed', 'true');
});

app('Home points to the members free to call and drops a call button when they stop', async ({ page, app, context, appBrowser }) => {
  test.setTimeout(90_000);
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using dana = await appBrowser.newContext();
  await crewPeer(context, dana, origin, 'dana', 'Dana Brooks', { free: true, phone: '415-555-0106' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(origin);
  const list = page.getByRole('region', { name: 'Free to Call Now' });
  const call = list.getByRole('link', { name: 'Call Dana Brooks' });
  await expect(call).toHaveAttribute('href', 'tel:+14155550106');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  const message = list.getByRole('link', { name: 'Message Dana Brooks' });
  await message.focus();
  await setFreeNow(dana, origin, false);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(call).toHaveCount(0);
  await expect(list.getByRole('listitem')).toContainText('Not free right now');
  await expect(message).toBeFocused();
  await setFreeNow(dana, origin, true);
  await page.reload();
  await message.focus();
  await page.evaluate(() => { document.hasFocus = () => false; });
  await setFreeNow(dana, origin, false);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(list).toHaveCount(0);
  await expect(page.locator('main')).toBeFocused();
  await setFreeNow(dana, origin, true);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(list).toHaveCount(0);
  const someone = page.getByRole('link', { name: 'Call Someone 1 free now' });
  await expect(someone).toBeVisible();
  await someone.click();
  await expect(page).toHaveURL(`${origin}/crew?show=available`);
  await expect(page.getByRole('list', { name: 'Free to Call Now' })).toContainText('Dana Brooks');
});

app('private connection reminders open from profiles and survive opening a due DM', async ({ page, app, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newPage();
  await createViewer(page, peer, origin, 'reminder-contact', 'Reminder Contact');
  const { id: peerId } = await (await peer.request.get(`${api}/me`)).json() as { id: number };
  const { id: ownerId } = await (await page.request.get(`${api}/me`)).json() as { id: number };
  const action = 'Remind me to connect';
  await page.goto(`${origin}/crew/${ownerId}`);
  await expect(page.getByRole('heading', { name: username })).toBeVisible();
  await expect(page.getByRole('button', { name: action })).toHaveCount(0);
  await page.goto(`${origin}/crew/${peerId}`);
  const desktop = page.viewportSize()!;
  const widths = [desktop.width, 390, 320];
  const resize = (width: number) => page.setViewportSize({ width, height: desktop.height });
  async function checkProfileActions(profile: Locator, available: Locator, narrow: boolean) {
    const message = await boundingBox(profile.getByRole('link', { name: 'Send Private Message' }));
    const remind = await boundingBox(profile.getByRole('button', { name: action }));
    const space = await boundingBox(available);
    expect(message.x).toBeCloseTo(space.x, 0);
    expect(remind.x + remind.width).toBeCloseTo(space.x + space.width, 0);
    expect(message.width).toBeCloseTo(remind.width, 0);
    const gap = narrow ? remind.y - message.y - message.height : remind.x - message.x - message.width;
    expect(gap).toBeGreaterThanOrEqual(12);
    if (!narrow) expect(message.y).toBe(remind.y);
    const form = profile.getByRole('form');
    const formBox = await boundingBox(form);
    expect(formBox.x).toBeCloseTo(space.x, 0);
    expect(formBox.width).toBeCloseTo(space.width, 0);
    const saveBox = await boundingBox(form.getByRole('button', { name: 'Save reminder' }));
    const cancelBox = await boundingBox(form.getByRole('button', { name: 'Cancel' }));
    const field = await boundingBox(form.getByLabel('Private note (optional)'));
    expect(saveBox.y).toBe(cancelBox.y);
    expect(saveBox.x).toBeCloseTo(field.x, 0);
    expect(cancelBox.x + cancelBox.width).toBeCloseTo(field.x + field.width, 0);
    expect(cancelBox.x - saveBox.x - saveBox.width).toBeGreaterThanOrEqual(12);
  }
  const profile = page.locator('.crew-profile-hero');
  await profile.getByRole('button', { name: action }).click();
  await expect(page.getByRole('heading', { name: 'New reminder for Reminder Contact' })).toBeVisible();
  for (const width of widths) {
    await resize(width);
    await checkProfileActions(profile, profile, width !== desktop.width);
  }
  await resize(desktop.width);
  const date = page.getByLabel('Due date and time');
  await expect(date).toHaveValue(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  await expect(page.getByText('America/Los_Angeles', { exact: false })).toBeVisible();
  const save = page.getByRole('button', { name: 'Save reminder' });
  await date.fill('2030-03-10T02:30');
  await expect(page.getByText('This local time does not exist.', { exact: false })).toBeVisible();
  await expect(save).toBeDisabled();
  await date.fill('2030-11-03T01:30');
  await expect(page.getByText('This local time occurs twice.', { exact: false })).toBeVisible();
  await expect(save).toBeDisabled();
  const expectedInstant = '2030-11-03T09:30:00.000Z';
  await page.getByLabel('Time occurrence').selectOption(expectedInstant);
  await page.getByLabel('Private note (optional)').fill('<b>Private check-in</b>');
  const saveSize = await controlSize(save);
  const saveReply = Promise.withResolvers<void>();
  await page.route('**/api/me/connection-reminders', async route => {
    if (route.request().method() === 'POST') await saveReply.promise;
    await route.continue();
  });
  try {
    await save.click();
    await expect(save).toHaveAttribute('aria-busy', 'true');
    await expect(save).toHaveText('Save reminder');
    expect(await controlSize(save)).toEqual(saveSize);
  } finally {
    saveReply.resolve();
  }
  await expect(page.locator('.save-toast')).toContainText('Reminder saved.');
  await page.unroute('**/api/me/connection-reminders');
  await page.getByRole('button', { name: action }).click();
  await expect(page.getByRole('heading', { name: 'Edit reminder for Reminder Contact' })).toBeVisible();
  await expect(page.getByLabel('Private note (optional)')).toHaveValue('<b>Private check-in</b>');
  await page.getByLabel('Time occurrence').selectOption('2030-11-03T08:30:00.000Z');
  await save.click();
  await page.getByRole('button', { name: action }).click();
  await expect(page.getByLabel('Time occurrence')).toHaveValue('2030-11-03T08:30:00.000Z');
  await page.getByLabel('Time occurrence').selectOption(expectedInstant);
  await save.click();
  await expect(await peer.request.post(`${api}/chat/dm/${ownerId}/messages`, {
    data: { body: 'Hello from the crew', clientId: 'connection-reminder-dm' },
  })).toBeOK();
  await page.getByRole('link', { name: 'Send Private Message' }).click();
  await page.getByRole('log').getByRole('button', { name: 'View Reminder Contact’s profile', exact: true }).click();
  const popup = page.getByRole('dialog', { name: 'Reminder Contact', exact: true });
  await popup.getByRole('button', { name: action }).click();
  await expect(popup.getByRole('heading', { name: 'Edit reminder for Reminder Contact' })).toBeVisible();
  for (const width of widths) {
    await resize(width);
    await checkProfileActions(popup, popup.getByRole('link', { name: 'View Full Profile' }), width !== desktop.width);
  }
  await resize(desktop.width);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('navigation').getByRole('link', { name: 'Crew', exact: true }).click();
  await page.getByRole('navigation', { name: 'Crew sections' }).getByRole('link', { name: 'My Reminders' }).click();
  const card = page.getByRole('article').filter({ hasText: 'Check in with Reminder Contact' });
  await expect(card.locator('time')).toHaveAttribute('datetime', expectedInstant);
  await expect(card.getByText('<b>Private check-in</b>', { exact: true })).toBeVisible();
  await using travel = await appBrowser.newPage({ timezoneId: 'America/New_York' });
  await expect(await travel.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await travel.goto(`${origin}/crew/my-reminders`);
  await expect(travel.getByRole('article').locator('time')).toHaveAttribute('datetime', expectedInstant);
  await expect(travel.getByRole('article').locator('time')).toHaveText('Sun, Nov 3, 2030 · 4:30 AM');
  await peer.goto(`${origin}/crew/my-reminders`);
  await expect(peer.getByText('You have no reminders.', { exact: false })).toBeVisible();

  const endpoint = `${api}/me/connection-reminders`;
  const headers = { 'X-Reminder-Member-Id': String(ownerId) };
  const [{ id }] = await (await page.request.get(endpoint, { headers })).json() as { id: number }[];
  await expect(await page.request.patch(`${endpoint}/${id}`, { headers, data: { dueAt: Date.now() + 1500 } })).toBeOK();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const message = card.getByRole('link', { name: 'Message', exact: true });
  const actions = [message, ...['Dismiss', 'Edit', 'Delete'].map(name => card.getByRole('button', { name, exact: true }))];
  await expect(message).toBeVisible();
  for (const width of widths) {
    await resize(width);
    const boxes = await Promise.all(actions.map(boundingBox));
    const bounds = await boundingBox(card.locator('time'));
    expect(boxes[0].x).toBeCloseTo(bounds.x, 0);
    expect(boxes[3].x + boxes[3].width).toBeCloseTo(bounds.x + bounds.width, 0);
    for (const [index, button] of boxes.entries()) {
      expect(button.y).toBe(boxes[0].y);
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeCloseTo(boxes[0].width, 0);
      if (index > 0) expect(button.x - boxes[index - 1].x - boxes[index - 1].width).toBeGreaterThanOrEqual(8);
    }
    for (const action of actions) await expect(action.locator('svg')).toBeVisible();
  }
  await resize(desktop.width);
  await message.click();
  await expect(page).toHaveURL(`${origin}/chat/dm/${peerId}`);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeEmpty();
  await page.goBack();
  await card.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByText('You have no reminders.', { exact: false })).toBeVisible();
});

app('completed meetup feedback is named, editable, removable and private', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${api}/me`, { data: { displayName: 'Jordan Host', setupStep: 0 } })).toBeOK();
  const attendee = await appBrowser.newPage();
  const outsider = await appBrowser.newPage();
  await createViewer(page, attendee, origin, 'feedback-attendee', 'Casey Attendee');
  await createViewer(page, outsider, origin, 'feedback-outsider', 'Other Member');
  await expect(await attendee.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();

  const created = await page.request.post(`${api}/meetups`, { data: {
    title: 'Coffee at the library', startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60,
    planningTimeZone: 'UTC', start: '2099-01-03T20:00:00Z', acknowledgeAvailability: true,
  } });
  await expect(created).toBeOK();
  const { id }: { id: number } = await created.json();
  const path = `/meetups/${id}`;
  await expect(await attendee.request.post(`${api}${path}/rsvp`, { data: { answer: 'maybe', proposalVersion: 1 } })).toBeOK();
  await expect(await page.request.post(`${api}${path}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  app.completeMeetup(id);

  await attendee.route(`${api}${path}/feedback`, route => route.fulfill({ json: { role: 'pending', retryAfterMs: 150 } }), { times: 1 });
  await attendee.goto(origin + path);
  const form = attendee.getByRole('region', { name: 'Private Feedback', exact: true });
  await expect(form.getByText('Shared with Jordan Host, the organizer')).toBeVisible();
  await expect(form.getByText(/Your name, Casey Attendee, will appear.*even if you hide your name/)).toBeVisible();
  const answer = form.getByRole('textbox', { name: 'What worked well?' });
  await expect(answer).toHaveAttribute('maxlength', '2000');
  await answer.fill('  A quiet spot to talk.  ');
  const attended = form.getByRole('checkbox', { name: 'I attended this meetup.' });
  const send = form.getByRole('button', { name: 'Send private feedback' });
  await expect(attended).not.toBeChecked();
  await expect(send).toBeDisabled();
  await attended.check();
  const releaseFailure = Promise.withResolvers<void>();
  await attendee.route(`${api}${path}/feedback`, async route => {
    await releaseFailure.promise;
    await route.fulfill({ status: 503, json: { message: 'Could not save. Try again.' } });
  }, { times: 1 });
  const size = await controlSize(send);
  try {
    await send.click();
    await expect(send).toBeDisabled();
    await expect(send).toHaveAttribute('aria-busy', 'true');
    expect(await controlSize(send)).toEqual(size);
  } finally {
    releaseFailure.resolve();
  }
  await expect(form.getByRole('status')).toHaveText('Could not save. Try again.');
  await expect(answer).toHaveValue('  A quiet spot to talk.  ');
  await expect(attended).toBeChecked();
  await send.click();

  const saved = attendee.getByRole('region', { name: 'Your Private Feedback' });
  await expect(saved.getByText('A quiet spot to talk.', { exact: true })).toBeVisible();
  await expect(saved.getByRole('heading')).toBeFocused();
  await expect(attendee.getByRole('status').filter({ hasText: 'Private feedback sent.' })).toBeVisible();
  await page.goto(origin + path);
  const inbox = page.getByRole('region', { name: 'Private Feedback (1)' });
  await expect(inbox.getByRole('heading', { name: 'Casey Attendee' })).toBeVisible();
  await expect(inbox.getByText('A quiet spot to talk.', { exact: true })).toBeVisible();
  await expect(inbox.getByRole('button')).toHaveCount(0);
  await page.getByRole('link', { name: 'Meet Again', exact: true }).click();
  await expect(page.getByLabel('What are we doing?', { exact: true })).toHaveValue('Coffee at the library');
  await page.getByLabel('What day?', { exact: true }).fill('2099-01-04');
  await typeTime(page, '12:00');
  await page.getByRole('checkbox', { name: 'I’m available for this meetup. Keep my saved free time as is.' }).check();
  const nextMeetup = page.waitForResponse(response => response.url() === `${api}/meetups` && response.request().method() === 'POST');
  await planButton(page).click();
  await page.getByRole('region', { name: 'Review Meetup' }).getByRole('button', { name: 'Propose this time' }).click();
  const { id: nextId }: { id: number } = await (await nextMeetup).json();
  await expect(await page.request.post(`${api}/meetups/${nextId}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  app.completeMeetup(nextId);
  await page.goto(`${origin}/meetups/${nextId}`);
  await expect(page.getByRole('region', { name: 'Private Feedback (0)' }).getByText('No feedback yet.')).toBeVisible();
  await page.goto(origin + path);
  await expect(inbox.getByText('A quiet spot to talk.', { exact: true })).toBeVisible();
  await outsider.goto(origin + path);
  await expect(outsider.getByRole('heading', { name: 'Who’s Coming' })).toBeVisible();
  await expect(outsider.getByText(/private feedback|A quiet spot to talk\.|Casey Attendee/i)).toHaveCount(0);
  expect((await outsider.request.get(`${api}${path}/feedback`)).status()).toBe(404);

  const edit = saved.getByRole('button', { name: 'Edit feedback' });
  await edit.click();
  const improvement = saved.getByRole('textbox', { name: 'What could improve?' });
  await expect(saved.getByRole('textbox', { name: 'What worked well?' })).toBeFocused();
  await improvement.fill('More seats.');
  await saved.getByRole('button', { name: 'Cancel' }).click();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(improvement).toBeEmpty();
  await improvement.fill('More seats.');
  await saved.getByRole('button', { name: 'Save changes' }).click();
  await expect(saved.getByText('More seats.', { exact: true })).toBeVisible();
  await expect(edit).toBeFocused();
  await page.reload();
  await expect(inbox.getByText('More seats.', { exact: true })).toBeVisible();
  await expect(inbox.getByText(/^Updated /)).toBeVisible();

  await edit.click();
  await improvement.fill('Discard this draft.');
  await saved.getByRole('button', { name: 'Cancel' }).click();
  const remove = saved.getByRole('button', { name: 'Delete feedback' });
  await remove.click();
  const confirmation = attendee.getByRole('alertdialog', { name: 'Delete feedback' });
  await expect(confirmation.getByText(/can’t undo what Jordan Host already read/)).toBeVisible();
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(remove).toBeFocused();
  await remove.click();
  await confirmation.getByRole('button', { name: 'Delete feedback' }).click();
  await expect(form.getByRole('heading')).toBeFocused();
  await expect(attended).not.toBeChecked();
  await expect(answer).toHaveValue('');
  await expect(form.getByRole('textbox', { name: 'What could improve?' })).toHaveValue('');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Private Feedback (0)' }).getByText('No feedback yet.')).toBeVisible();
});

app('member reminders stay available after configuration and are acknowledged once', async ({ page, app, appBrowser }) => {
  const admin = await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } });
  await expect(admin).toBeOK();
  await using member = await appBrowser.newPage({ hasTouch: true });
  await createViewer(page, member, app.origin, 'reminder-viewer', 'Reminder Viewer');

  await page.goto(`${app.origin}/admin/actions`);
  const card = page.getByRole('listitem').filter({ hasText: '@reminder-viewer' });
  const schedule = card.getByRole('button', { name: 'Schedule reminder' });
  const sobriety = card.getByRole('button', { name: 'Sober date reminder' });
  await card.locator('summary').click();
  const notifications = card.getByRole('button', { name: 'Notification reminder' });
  const feedback = page.locator('.save-toast').getByRole('status');
  await expect(schedule).toBeVisible();
  await expect(notifications).toBeVisible();

  await expect(await member.request.put(`${app.origin}/api/me/availability`, {
    data: { windows: [], weekly: [{ days: [1], start: '09:00', end: '10:00', exceptions: [] }] },
  })).toBeOK();
  const profile = await member.request.get(`${app.origin}/api/me`);
  const { id } = await profile.json();
  const membersPath = `${app.origin}/api/admin/members`;
  await page.route(membersPath, async route => {
    const response = await route.fetch();
    const members: { id: number }[] = await response.json();
    await route.fulfill({ response, json: members.map(member =>
      member.id === id ? { ...member, notificationsEnabled: true } : member,
    ) });
  }, { times: 1 });
  await page.reload();
  await card.locator('summary').click();
  await expect(card.getByRole('button', { name: 'Test notification' })).toBeEnabled();
  await expect(schedule).toBeVisible();
  await expect(notifications).toBeVisible();

  const dialog = member.getByRole('dialog', { name: /^Review your / });
  async function visit(path = '/') {
    const checked = member.waitForResponse(response => response.url().endsWith('/api/me/reminders') && response.ok());
    await member.goto(app.origin + path);
    await checked;
  }
  await visit();
  await expect(dialog).toHaveCount(0);
  await schedule.click();
  await expect(feedback).toHaveText('Schedule reminder queued.');
  await schedule.click();
  await expect(feedback).toHaveText('Schedule reminder already queued.');
  await visit();
  await expect(dialog).toHaveAccessibleName('Review your schedule');
  await expect(dialog).toHaveAccessibleDescription('Keep your availability up to date so your crew can find meetup times that work for you.');
  await dialog.getByRole('button', { name: 'Review Free Time' }).click();
  await expect(member).toHaveURL(/\/free-time$/);
  await expect(member.getByRole('heading', { name: 'Free Time', exact: true })).toBeVisible();
  await expect(dialog).toHaveCount(0);

  await member.getByRole('button', { name: 'Add a Date and Time' }).click();
  const draft = member.getByRole('group', { name: 'Window 1', exact: true });
  await draft.getByLabel('From', { exact: true }).fill('13:00');
  await draft.getByLabel('Until', { exact: true }).fill('14:00');
  await notifications.click();
  await expect(feedback).toHaveText('Notifications reminder queued.');
  const checked = member.waitForResponse('**/api/me/reminders', { timeout: 5000 });
  await member.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(await (await checked).json()).toMatchObject({ reminder: { kind: 'notifications' } });
  await expect(dialog).toBeHidden();
  await expect(draft.getByLabel('From', { exact: true })).toHaveValue('13:00');
  await member.getByRole('button', { name: 'Save free time' }).click();
  await expect(dialog).toHaveAccessibleName('Review your notifications');
  await expect(dialog).toHaveAccessibleDescription('Check your notification settings so you don’t miss messages, meetup plans, and updates from your crew.');
  await dialog.getByRole('button', { name: 'Review Notifications' }).click();
  await expect(member).toHaveURL(/\/profile#notifications$/);
  await expect(member.getByRole('heading', { name: 'Notifications', exact: true })).toBeFocused();
  const availability = await (await member.request.get(app.origin + '/api/me/availability')).json();
  expect(availability.windows).toHaveLength(1);
  await visit();
  await expect(dialog).toHaveCount(0);

  await sobriety.click();
  await expect(feedback).toHaveText('Sober date reminder queued.');
  await sobriety.click();
  await expect(feedback).toHaveText('Sober date reminder already queued.');
  await visit();
  const soberDialog = member.getByRole('dialog', { name: 'Add your sober date' });
  await expect(soberDialog).toBeVisible();
  await soberDialog.getByRole('button', { name: 'Add Sober Date' }).click();
  await expect(member).toHaveURL(/\/profile#privacy$/);
  await member.getByLabel('Sobriety date', { exact: true }).fill('2020-01-01');
  await member.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(member.locator('.save-toast').getByRole('status')).toBeVisible();
  await page.reload();
  await card.locator('summary').click();
  await expect(sobriety).toHaveCount(0);

  await schedule.click();
  await visit();
  for (const width of [768, 1024]) {
    await member.setViewportSize({ width, height: 900 });
    await expectFingerTarget(dialog.getByRole('button', { name: 'Close reminder' }));
  }
  await member.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  for (const dismiss of [
    async () => {
      const close = dialog.getByRole('button', { name: 'Close reminder' });
      await close.hover();
      await expect(close).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await close.click();
    },
    () => member.mouse.click(6, 6),
    () => member.keyboard.press('Escape'),
  ]) {
    await schedule.click();
    await expect(feedback).toHaveText('Schedule reminder queued.');
    await visit();
    await expect(dialog).toBeVisible();
    await dismiss();
    await expect(dialog).toBeHidden();
    await visit();
    await expect(dialog).toHaveCount(0);
  }

  await expect(await page.request.patch(`${app.origin}/api/admin/members/${id}`, { data: { active: false } })).toBeOK();
  await page.reload();
  await expect(card.getByText('Deactivated', { exact: true })).toBeVisible();
  await card.locator('summary').click();
  await expect(schedule).toBeVisible();
  await expect(notifications).toBeVisible();
});

async function skipOptionalSetup(page: Page, startAt = 1) {
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  const skip = page.getByRole('button', { name: 'Skip for Now', exact: true });
  for (let step = startAt; step <= 3; step++) await next.click();
  for (let step = 4; step <= 6; step++) await skip.click();
  await next.click();
  await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
}

async function expectFullWidth(action: Locator) {
  await expect(action).toBeVisible();
  const unfilledWidth = await action.evaluate(link => {
    if (!(link instanceof HTMLElement) || !link.parentElement) throw new Error('Expected an action inside a parent element');
    const parent = link.parentElement;
    const { paddingLeft, paddingRight } = getComputedStyle(parent);
    return Math.abs(parent.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight) - link.offsetWidth);
  });
  expect(unfilledWidth).toBeLessThanOrEqual(1);
}

withApp.describe.configure({ timeout: 90_000 });

withApp('member reminders wait for setup, then check on return', async ({ app, page, appBrowser: browser }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using member = await browser.newPage();
  await skipNotificationPrompt(member.context());
  await createViewer(page, member, origin, 'reminder-return', 'Reminder Return');
  const { id } = await (await member.request.get(`${origin}/api/me`)).json();
  const adminPath = `${origin}/api/admin/members/${id}`;
  await expect(await page.request.post(`${adminPath}/setup`)).toBeOK();
  await expect(await page.request.post(`${adminPath}/reminders`, { data: { kind: 'schedule' } })).toBeOK();

  const reminder = member.getByRole('dialog', { name: /^Review your / });
  await member.goto(`${origin}/profile`);
  const closeSetup = member.getByRole('link', { name: 'Close setup' });
  await expect(closeSetup).toBeVisible();
  await expect(reminder).toHaveCount(0);
  const checked = member.waitForResponse(response => response.url().endsWith('/api/me/reminders') && response.ok());
  await closeSetup.click();
  await checked;
  await expect(reminder).toHaveAccessibleName('Review your schedule');
  await member.keyboard.press('Escape');
  await expect(reminder).toHaveCount(0);

  const admin = await (await page.request.get(`${origin}/api/me`)).json();
  await expect(await page.request.post(`${origin}/api/admin/members/${admin.id}/reminders`, { data: { kind: 'schedule' } })).toBeOK();
  await expect(await member.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const checkOtherSession = member.waitForResponse(response => response.url().endsWith('/api/me/reminders') && response.ok());
  await member.evaluate(() => window.dispatchEvent(new Event('focus')));
  await checkOtherSession;
  await expect(reminder).toHaveCount(0);

  await expect(await member.request.post(`${origin}/api/auth/login`, { data: { username: 'reminder-return', password } })).toBeOK();
  await expect(await page.request.post(`${adminPath}/reminders`, { data: { kind: 'notifications' } })).toBeOK();
  await member.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(reminder).toHaveAccessibleName('Review your notifications');
});

withApp('the weekly notification prompt waits for an open member reminder', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const { id } = await (await page.request.get(`${origin}/api/me`)).json();
  await expect(await page.request.post(`${origin}/api/admin/members/${id}/reminders`, { data: { kind: 'schedule' } })).toBeOK();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/notifications/prompt', async route => {
    await held;
    await route.continue();
  });

  const reminder = page.getByRole('dialog', { name: 'Review your schedule' });
  const prompt = page.getByRole('dialog', { name: 'Stay in touch' });
  const promptRequested = page.waitForRequest('**/api/notifications/prompt', { timeout: 5000 });
  const promptResponse = page.waitForResponse('**/api/notifications/prompt', { timeout: 5000 });
  await page.route('**/api/me/reminders', async route => {
    await promptRequested;
    await route.continue();
  });
  try {
    await page.goto(`${origin}/crew`);
    await promptRequested;
    await expect(reminder).toBeVisible();
  } finally {
    release();
  }
  const claimed = await promptResponse;
  expect(await claimed.json()).toEqual({ show: true });
  await expect(prompt).toBeHidden();
  await reminder.getByRole('button', { name: 'Close reminder' }).click({ timeout: 5000 });
  await expect(reminder).toBeHidden();
  await expect(prompt).toBeVisible();
});

app('account deletion keeps confirmation open on errors and signs out after success', async ({ app, page, appBrowser: browser }) => {
  await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } });
  const context = await browser.newContext();
  try {
    await createViewer(page, context, app.origin, 'delete-self', 'Delete Self');
    const member = await context.newPage();
    await member.goto(`${app.origin}/profile`);
    await openProfileSection(member, 'Account');
    await member.getByRole('button', { name: 'Delete my account' }).click();
    const dialog = member.getByRole('alertdialog');
    await expect(dialog).toContainText("including the other person's messages");
    await dialog.getByLabel('Your current password').fill('wrong');
    await dialog.getByRole('button', { name: 'Delete my account' }).click();
    await expect(dialog.getByText('Current password is incorrect.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await member.getByRole('button', { name: 'Delete my account' }).click();
    await dialog.getByLabel('Your current password').fill(password);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await member.route('**/api/me', async route => {
      if (route.request().method() === 'DELETE') await held;
      await route.continue();
    });
    await dialog.getByRole('button', { name: 'Delete my account' }).click();
    const deleting = dialog.getByRole('button', { name: 'Delete my account' });
    await expect(deleting).toBeDisabled();
    await expect(deleting).toHaveAttribute('aria-busy', 'true');
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await member.keyboard.press('Escape');
    await expect(dialog).toBeVisible();
    release();
    await expect(member).toHaveURL(/\/login$/);
    expect((await member.request.get(`${app.origin}/api/me`)).status()).toBe(401);
  } finally { await context.close(); }
});

withApp('a fresh session stays free of the beta notice after setup', async ({ app, page }) => {
  const { origin } = app;
  await skipNotificationPrompt(page.context());
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
  const notice = page.getByRole('dialog', { name: 'Virtue Crew is in beta', includeHidden: true });

  await page.goto(`${origin}/SeTuP///?next=%2Fcrew#setup`);
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await expect(page).toHaveURL(`${origin}/`);
  const home = page.getByRole('heading', { name: 'Home', level: 1 });
  await expect(home).toBeVisible();
  await expect(notice).toHaveCount(0);

  await page.reload();
  await expect(home).toBeVisible();
  await expect(notice).toHaveCount(0);
});

withApp('the weekly notification prompt opens check-in settings', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/crew`);
  const prompt = page.getByRole('dialog', { name: 'Stay in touch' });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole('button', { name: 'Not now' })).toBeVisible();
  await prompt.getByRole('link', { name: 'Choose notifications' }).click();
  await expect(page).toHaveURL(`${origin}/profile#notifications`);
  await expect(prompt).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Notifications', exact: true })).toBeFocused();
  const dailyCheckIn = page.getByRole('group', { name: 'Daily Check-in', exact: true });
  const checkIn = dailyCheckIn.getByRole('switch', { name: 'Daily check-in reminders' });
  await expect(checkIn).not.toBeChecked();
  await expect(dailyCheckIn.getByLabel('First Check-in Time')).toBeDisabled();
  await expect(dailyCheckIn.getByLabel('Second Check-in Time')).toBeDisabled();
  await expect(checkIn).toHaveAccessibleDescription('Two reminders to check in with your crew each day.');
  await expect(page.getByText(/^This Device ·/)).toHaveCount(0);

  const response = page.waitForResponse(`${origin}/api/notifications/prompt`);
  await page.goto(`${origin}/crew`);
  expect(await (await response).json()).toEqual({ show: false });
  await expect(prompt).toBeHidden();
});

app('chat delivers messages live, fills gaps after reconnect, and opens private threads from profiles', async ({ app, appBrowser: browser }) => {
  const adminDevice = await browser.newContext({ viewport: { width: 320, height: 720 } });
  const memberDevice = await browser.newContext({ viewport: { width: 320, height: 720 } });
  const admin = await adminDevice.newPage();
  const member = await memberDevice.newPage();
  await member.addInitScript(() => {
    Math.random = () => .99;
    window.chatSmoothScrolls = 0;
    const scrollTo = Element.prototype.scrollTo;
    Element.prototype.scrollTo = function (this: Element, ...args: [options?: ScrollToOptions] | [x: number, y: number]) {
      const result = Reflect.apply(scrollTo, this, args);
      if (this.classList.contains('chat-history') && typeof args[0] === 'object' && args[0].behavior === 'smooth') {
        window.chatSmoothScrolls++;
        if (window.interruptNextChatScroll) {
          window.interruptNextChatScroll = false;
          this.addEventListener('scroll', () => {
            this.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
          }, { once: true });
        }
      }
      return result;
    };
  });
  const smoothScrolls = () => member.evaluate(() => window.chatSmoothScrolls);

  async function send(page: Page, body: string, nextLine?: string) {
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    await draft.click();
    await expect(draft).toBeFocused();
    expect((await boundingBox(draft)).height).toBeLessThan(50);
    await draft.fill(body);
    if (nextLine) {
      await draft.press('End');
      await draft.press('Shift+Enter');
      await page.keyboard.insertText(nextLine);
      await expect.poll(() => draft.innerText()).toBe(`${body}\n${nextLine}`);
      body += `\n${nextLine}`;
    }
    await draft.press('Enter');
    await expect(draft).toBeEmpty();
    const messages = page.getByRole('log').locator('li p');
    await expect.poll(() => messages.last().textContent()).toBe(body);
  }

  try {
    await admin.goto(app.origin);
    await signIn(admin, username);
    const adminNav = admin.getByRole('navigation', { name: 'Main navigation' });
    await expect(adminNav.getByRole('link', { name: 'Chat', exact: true })).toBeVisible();
    await expect(adminNav.getByRole('link')).toHaveCount(5);
    expect(await adminNav.evaluate(nav => nav.scrollWidth)).toBe(320);
    await adminNav.getByRole('link', { name: 'Chat', exact: true }).click();
    const adminConversations = admin.getByRole('navigation', { name: 'Conversations' });
    const crewChat = adminConversations.getByRole('link', { name: 'Crew Chat', exact: true });
    await expect(crewChat).toHaveAttribute('aria-current', 'page');
    await expect(admin.getByRole('main').getByRole('heading')).toHaveCount(0);
    await expect(admin.getByText('No messages yet.', { exact: true })).toBeVisible();
    await expect(admin.getByRole('status').filter({ hasText: 'Reconnecting' })).toHaveCount(0);
    await createViewer(adminDevice, memberDevice, app.origin, 'e2e-chat-member');
    const joinNotice = admin.getByRole('log').getByRole('listitem').filter({ hasText: 'e2e-chat-member joined the crew.' });
    await expect(joinNotice).toBeVisible();
    await expect(joinNotice.getByRole('button')).toHaveCount(0);
    const peer = await (await memberDevice.request.get(`${app.origin}/api/me`)).json();
    const author = await (await adminDevice.request.get(`${app.origin}/api/me`)).json();
    await member.goto(app.origin);
    const memberNav = member.getByRole('navigation', { name: 'Main navigation' });
    await expect(memberNav.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);
    await memberNav.getByRole('link', { name: 'Chat', exact: true }).click();
    await expect(member.getByText('e2e-chat-member joined the crew.', { exact: true })).toBeVisible();
    await expect(member.getByRole('status').filter({ hasText: 'Reconnecting' })).toHaveCount(0);
    await send(admin, 'Hello, crew!', 'See you soon.');
    await expect.poll(() => member.getByRole('log').locator('li p').last().textContent()).toBe('Hello, crew!\nSee you soon.');
    await expect(member.getByRole('log').getByText(author.displayName, { exact: true })).toBeVisible();

    await member.bringToFront();
    await memberDevice.setOffline(true);
    await expect(member.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible();
    for (let index = 1; index <= 52; index++) {
      await expect(await adminDevice.request.post(`${app.origin}/api/chat/crew/messages`, {
        data: { body: `Missed message ${index}`, clientId: `missed-${index}` },
      })).toBeOK();
    }
    await expect(member.getByText('Missed message 52', { exact: true })).toHaveCount(0);
    await memberDevice.setOffline(false);
    const history = member.getByRole('log');
    await expect(history.getByText('Missed message 52', { exact: true })).toBeVisible();
    await expect(history.getByText(/^Missed message \d+$/)).toHaveCount(52);
    expect(await smoothScrolls()).toBe(0);
    const firstMessage = history.getByText('Hello, crew! See you soon.', { exact: true });
    await expect(firstMessage).toHaveCount(1);

    const jump = member.getByRole('button', { name: 'Jump to bottom' });
    const expectFollowing = async () => {
      await expect(jump).toHaveCount(0);
      await expect.poll(() => history.evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop))
        .toBeLessThanOrEqual(2);
    };
    await expectFollowing();
    await member.bringToFront();
    await expect(member.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Crew Chat', exact: true }))
      .toHaveAccessibleDescription('');
    await history.focus();
    await history.press('Home');
    await expect(jump).toBeVisible();

    const editor = member.getByRole('textbox', { name: 'Message', exact: true });
    for (const viewport of [{ width: 320, height: 520 }, { width: 1280, height: 800 }, { width: 900, height: 400 }]) {
      await member.setViewportSize(viewport);
      await expect(async () => {
        expect(await history.evaluate(timeline => ({
          historyScrolls: timeline.scrollHeight > timeline.clientHeight,
          pageFits: document.scrollingElement!.scrollWidth <= innerWidth && document.scrollingElement!.scrollHeight <= innerHeight,
        }), undefined, { timeout: 500 })).toEqual({ historyScrolls: true, pageFits: true });
        const editorBefore = await editor.boundingBox({ timeout: 500 });
        assert.ok(editorBefore);
        let bottom = viewport.height;
        if (viewport.width < 1024) {
          const navBox = await memberNav.boundingBox({ timeout: 500 });
          assert.ok(navBox);
          bottom = navBox.y;
        }
        const gap = bottom - editorBefore.y - editorBefore.height;
        expect(gap).toBeGreaterThanOrEqual(0);
        expect(gap).toBeLessThan(44);
        await history.evaluate(timeline => { timeline.scrollTop = 0; }, undefined, { timeout: 500 });
        expect(await editor.boundingBox({ timeout: 500 })).toEqual(editorBefore);
      }).toPass({ timeout: 5_000 });
    }
    await member.setViewportSize({ width: 320, height: 720 });
    await member.reload();
    await expect(history.getByText('Missed message 52', { exact: true })).toBeVisible();
    await expect(firstMessage).toHaveCount(0);
    await history.evaluate(timeline => { timeline.scrollTop = 0; });
    const oldestVisible = history.getByText('Missed message 3', { exact: true });
    const previousY = (await boundingBox(oldestVisible)).y;
    await member.getByRole('button', { name: 'Load older messages' }).click();
    await expect(firstMessage).toHaveCount(1);
    await expect.poll(async () => Math.abs((await boundingBox(oldestVisible)).y - previousY)).toBeLessThanOrEqual(1);
    await expect(jump).toBeVisible();
    const readingPosition = await history.evaluate(log => log.scrollTop);
    await send(admin, 'Incoming while reading');
    await expect(history.getByText('Incoming while reading', { exact: true })).toBeVisible();
    expect(await history.evaluate(log => log.scrollTop)).toBe(readingPosition);
    await send(member, 'Outgoing while reading');
    expect(await history.evaluate(log => log.scrollTop)).toBe(readingPosition);
    const jumpBox = await boundingBox(jump);
    expect(jumpBox.y + jumpBox.height).toBeLessThan((await boundingBox(editor)).y);

    await jump.focus();
    await jump.press('Enter');
    await expect(history).toBeFocused();
    await expectFollowing();
    await send(admin, 'Arrival after jumping');
    await expect(history.getByText('Arrival after jumping', { exact: true })).toBeVisible();
    await expectFollowing();
    await history.hover();
    await member.mouse.wheel(0, -400);
    await expect(jump).toBeVisible();
    await member.mouse.wheel(0, 8_000);
    await expectFollowing();
    await history.press('Home');
    await expect(jump).toBeVisible();
    await history.press('End');
    await expectFollowing();
    expect(await smoothScrolls()).toBe(1);

    await member.emulateMedia({ reducedMotion: 'reduce' });
    await send(admin, 'Arrival with reduced motion');
    await expect(history.getByText('Arrival with reduced motion', { exact: true })).toBeVisible();
    await expectFollowing();
    expect(await smoothScrolls()).toBe(1);

    await member.emulateMedia({ reducedMotion: 'no-preference' });
    await member.evaluate(() => { window.interruptNextChatScroll = true; });
    await send(admin, 'Arrival interrupted by scrolling up');
    await expect.poll(smoothScrolls).toBe(2);
    await expect(jump).toBeVisible();
    await expect.poll(() => history.evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop)).toBeGreaterThan(2);
    await jump.click();
    await expectFollowing();
    expect(await smoothScrolls()).toBe(2);

    await admin.goto(`${app.origin}/crew/${peer.id}`);
    const profileAction = admin.getByRole('link', { name: /Private Message$/ });
    await expectFullWidth(profileAction);
    await expect(profileAction).toHaveAccessibleName('Send Private Message');
    await profileAction.click();
    await expect(admin).toHaveURL(`${app.origin}/chat/dm/${peer.id}`);
    const newConversation = adminConversations.getByRole('link', { name: peer.displayName, exact: true });
    await expect(newConversation).toHaveAttribute('aria-current', 'page');
    await expect(admin.getByRole('main').getByRole('heading')).toHaveCount(0);
    await crewChat.click();
    await expect(newConversation).toHaveCount(0);
    await admin.goBack();
    await expect(newConversation).toHaveAttribute('aria-current', 'page');
    await send(admin, 'A private hello');
    await crewChat.click();
    await expect(newConversation).toHaveCount(1);
    await newConversation.click();
    const conversations = member.getByRole('navigation', { name: 'Conversations' });
    await expect(history.getByText('A private hello', { exact: true })).toHaveCount(0);
    await conversations.getByRole('link', { name: author.displayName, exact: true }).click();
    await expect(history.getByText('A private hello', { exact: true })).toBeVisible();
    await expect(firstMessage).toHaveCount(0);
    await send(member, 'Private reply');
    await expect(admin.getByRole('log').getByText('Private reply', { exact: true })).toBeVisible();
    const ownBubble = admin.locator('.chat-bubble').filter({ hasText: 'A private hello' });
    const peerBubble = admin.locator('.chat-bubble').filter({ hasText: 'Private reply' });
    expect((await boundingBox(ownBubble)).x).toBeGreaterThan((await boundingBox(peerBubble)).x);
    expect(await ownBubble.evaluate(node => getComputedStyle(node).backgroundColor))
      .not.toBe(await peerBubble.evaluate(node => getComputedStyle(node).backgroundColor));
    await memberDevice.clearCookies();
    await member.reload();
    await signIn(member, 'e2e-chat-member');
    await expect(member).toHaveURL(`${app.origin}/chat/dm/${author.id}`);
    await expect(history.getByText('Private reply', { exact: true })).toBeVisible();
    await member.setViewportSize({ width: 1280, height: 800 });
    await memberNav.getByRole('link', { name: 'Meetups', exact: true }).click();
    await expect(member.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
  } finally {
    await Promise.all([adminDevice.close(), memberDevice.close()]);
  }
});

app('Announcements joins the conversation order and reserves its composer for the Operator', async ({ app, page, context, appBrowser }) => {
  const origin = await app.configureRoot();
  const member = await appBrowser.newContext();
  try {
    await signInOperator(context, origin);
    await createViewer(context, member, origin, 'announcement-viewer', 'Announcement Viewer');
    const { id } = await (await member.request.get(`${origin}/api/me`)).json();
    const announce = `${origin}/api/chat/announcements/messages`;
    const send = (url: string, body: string) => context.request.post(url, { data: { body, clientId: body.replaceAll(' ', '-') } });
    await page.goto(`${origin}/chat`);
    const links = page.getByRole('navigation', { name: 'Conversations' }).getByRole('link');
    const names = () => links.evaluateAll(items => items.map(item => item.getAttribute('aria-label')));
    await expect.poll(names).toEqual(['Crew Chat', 'Announcements']);
    await expect(await send(announce, 'First notice')).toBeOK();
    await expect(await send(`${origin}/api/chat/dm/${id}/messages`, 'Newer direct message')).toBeOK();
    await expect.poll(names).toEqual(['Crew Chat', 'Announcement Viewer', 'Announcements']);
    await page.getByRole('link', { name: 'Announcements', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await composer.click();
    await page.keyboard.insertText('Live notice');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeEnabled();
    const posted = page.waitForResponse(response => response.url() === announce && response.request().method() === 'POST', { timeout: 5000 });
    await composer.press('Enter');
    expect((await posted).status()).toBe(201);
    await expect(page.getByRole('log').getByText('Live notice')).toBeVisible();
    await expect.poll(names).toEqual(['Crew Chat', 'Announcements', 'Announcement Viewer']);

    const viewer = await member.newPage();
    await viewer.goto(`${origin}/chat/announcements`);
    const viewerComposer = viewer.getByRole('textbox', { name: 'Message', exact: true });
    const postingNotice = viewer.getByText('Only the Operator can post announcements', { exact: true });
    const row = viewer.getByRole('listitem').filter({ hasText: 'Live notice' });
    await expect(row).toBeVisible();
    await expect(postingNotice).toHaveCount(0);
    await expect(viewerComposer).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Reply to message' })).toHaveCount(0);
    await row.hover();
    await row.getByRole('button', { name: 'Add reaction' }).click();
    await viewer.getByRole('button', { name: 'Thumbs up', exact: true }).click();
    await expect(row.getByRole('button', { name: 'Thumbs up, 1 reaction', exact: true })).toHaveAttribute('aria-pressed', 'true');

    await expect(viewer.getByRole('button', { name: 'Chat actions' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Chat actions' }).click();
    await page.getByRole('button', { name: 'Create Poll' }).click();
    const pollForm = page.getByRole('dialog', { name: 'Create Poll' });
    await pollForm.getByRole('textbox', { name: 'Question' }).fill('Keep the new time?');
    await pollForm.getByRole('button', { name: 'Create Poll' }).click();
    const poll = (client: Page) => client.getByRole('log').getByRole('listitem').filter({ hasText: 'Keep the new time?' });
    await expect(poll(viewer).getByText('Results appear when the poll closes.')).toBeVisible();
    await poll(viewer).getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(poll(viewer).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(poll(page).getByText('1 vote', { exact: true })).toBeVisible();
    await expect(poll(page).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await poll(page).getByRole('button', { name: 'Close Poll' }).click();
    await page.getByRole('alertdialog', { name: 'Close Poll?' }).getByRole('button', { name: 'Close Poll' }).click();
    await expect(poll(viewer).getByRole('button', { name: 'Yes, 1 vote' })).toBeDisabled();

    const changeRole = (isAdmin: boolean) => context.request.patch(`${origin}/api/admin/members/${id}`, { data: { isAdmin } });
    const adminRow = viewer.getByRole('navigation', { name: 'Profile sections' }).getByRole('link', { name: 'Admin', exact: true });
    const openProfile = () => viewer.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
    await expect(await changeRole(true)).toBeOK();
    await openProfile();
    await expect(adminRow).toBeVisible();
    await viewer.goBack();
    await expect(postingNotice).toHaveCount(0);
    await expect(viewerComposer).toHaveCount(0);
    expect((await member.request.post(announce, { data: { body: 'Forbidden notice', clientId: 'forbidden-notice' } })).status()).toBe(403);

    const meetup = await context.request.post(`${origin}/api/meetups`, {
      data: { title: 'Announcement meetup', startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60 },
    });
    await expect(meetup).toBeOK();
    const { id: meetupId } = await meetup.json() as { id: number };
    const meetupUrl = `${origin}/meetups/${meetupId}`;
    const destination = async (tab: Page) => {
      await tab.goto(meetupUrl);
      if (tab !== page) await openMeetupMenu(tab);
      await tab.getByRole('button', { name: 'Share to Chat', exact: true }).click();
      return tab.getByRole('combobox', { name: 'Conversation' });
    };
    await expect((await destination(viewer)).getByRole('option', { name: 'Announcements', exact: true })).toHaveCount(0);
    await viewer.getByRole('button', { name: 'Cancel', exact: true }).click();
    await (await destination(page)).selectOption('announcements');
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(page.getByRole('log').getByRole('link', { name: 'Announcement meetup' })).toHaveAttribute('href', `/meetups/${meetupId}`);

    await expect(await changeRole(false)).toBeOK();
    await openProfile();
    await expect(adminRow).toHaveCount(0);
  } finally {
    await member.close();
  }
});

app('Meetups offers shortcuts only when no upcoming meetups are loaded', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await page.clock.setFixedTime(new Date('2026-12-05T07:30:00Z'));
  const meetup = {
    id: 1, title: 'Past meetup', organizerId: 1, organizerName: 'Jordan', meetupType: 'inPerson',
    startDate: '2026-12-04', endDate: '2026-12-04', planningTimeZone: pacificZone,
    confirmedStart: '2026-12-04T20:00:00Z', proposedStart: null, proposalVersion: 1, rsvp: null,
    proposalFitsSchedule: null, durationMinutes: 60, meetingSpot: null, meetingAddress: null,
  };
  let response: 'history' | 'empty' | 'upcoming' | 'error' = 'history';
  await page.route(/\/api\/meetups(?:\?series=\d+)?$/, route => response === 'error'
    ? route.fulfill({ status: 500, json: { error: 'Could not load meetups' } })
    : route.fulfill({ json: response === 'empty' ? [] : [{ ...meetup,
      confirmedStart: response === 'upcoming' ? '2026-12-06T20:00:00Z' : meetup.confirmedStart }] }));
  const card = page.getByRole('region', { name: 'No Upcoming Meetups' });
  await page.goto(origin + '/meetups');
  await expect(card).toBeVisible();
  await expect(card.getByRole('link', { name: 'Plan a Meetup' })).toHaveAttribute('href', '/meetups/new');
  await expect(card.getByRole('link', { name: 'Suggest an activity idea' })).toHaveAttribute('href', '/meetups/ideas/new');
  await expect(page.getByRole('region', { name: 'Meetup History' })).toContainText('Past meetup');
  await expect(page.getByRole('group', { name: 'Filter meetups' })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Anyone Free?', exact: true })).toBeVisible();
  response = 'empty';
  await page.reload();
  await expect(card).toBeVisible();
  await page.goto(origin + '/meetups?series=1');
  await expect(page.getByText('There are no dates in this series.')).toBeVisible();
  await expect(card).toHaveCount(0);
  response = 'upcoming';
  await page.goto(origin + '/meetups');
  await expect(page.getByRole('region', { name: 'This Week', exact: true }).getByRole('link')).toContainText('Past meetup');
  await expect(card).toHaveCount(0);
  response = 'error';
  await page.reload();
  await expect(page.getByRole('button', { name: 'Try again' }).first()).toBeVisible();
  await expect(card).toHaveCount(0);
});

app('Meetups lists upcoming meetups by week with chips and filters, and separates history', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const { id: viewerId } = await (await page.request.get(origin + '/api/me')).json();
  await page.clock.setFixedTime(new Date('2026-12-05T07:30:00Z'));
  const defaults = {
    organizerId: viewerId + 1, organizerName: 'Jordan', meetupType: 'inPerson',
    startDate: '2026-12-04', endDate: '2026-12-04', planningTimeZone: pacificZone,
    confirmedStart: null, proposedStart: null, proposalVersion: 1, rsvp: null,
    proposalFitsSchedule: null, durationMinutes: 60, meetingSpot: null, meetingAddress: null,
  };
  await page.route(/\/api\/meetups(?:\?series=\d+)?$/, route => route.fulfill({ json: [
    { ...defaults, id: 1, title: 'Later meetup', confirmedStart: '2026-12-06T20:00:00Z' },
    { ...defaults, id: 2, title: 'Next meetup', confirmedStart: '2026-12-05T20:00:00Z' },
    { ...defaults, id: 3, title: 'In progress', confirmedStart: '2026-12-05T07:00:00Z' },
    { ...defaults, id: 4, title: 'Just finished', confirmedStart: '2026-12-05T06:30:00Z' },
    { ...defaults, id: 5, title: 'Needs my reply', proposedStart: '2026-12-05T07:45:00Z' },
    { ...defaults, id: 6, title: 'Already declined', proposedStart: '2026-12-05T07:45:00Z', rsvp: 'no' },
    { ...defaults, id: 7, title: 'My proposal', proposedStart: '2026-12-05T07:45:00Z', organizerId: viewerId, rsvp: 'yes' },
    { ...defaults, id: 8, title: 'Still Friday in Pacific' },
    { ...defaults, id: 9, title: 'Over in Tokyo', planningTimeZone: 'Asia/Tokyo' },
    { ...defaults, id: 10, title: 'Proposal time passed', proposedStart: '2026-12-05T04:00:00Z' },
    { ...defaults, id: 11, title: 'Earlier completed', startDate: '2026-12-05', confirmedStart: '2026-12-05T02:00:00Z' },
    { ...defaults, id: 12, title: 'Next month', confirmedStart: '2027-01-06T20:00:00Z', rsvp: 'maybe' },
  ] }));
  await page.goto(origin + '/meetups');
  const region = (name: string) => page.getByRole('region', { name, exact: true });
  const row = (id: number) => page.locator(`#meetup-row-${id}`);
  await expect(region('This Week').getByRole('listitem')).toHaveCount(7);
  await expect(region('Later').getByRole('link')).toHaveText([/Next month/]);
  for (const [id, chip] of [
    [1, 'Reply needed'], [2, 'Reply needed'], [3, 'Happening now'], [5, 'Reply needed'], [6, 'Can’t make it'],
    [7, 'Going'], [8, 'Add free time'], [12, 'Maybe'],
  ] as const) await expect(row(id).locator('.meetup-chip')).toHaveText(chip);
  await expect(row(5)).toContainText('proposed');
  await expect(row(2)).not.toContainText('proposed');
  await expect(row(8)).toContainText('Time to come');
  await expect(page.getByRole('main').getByRole('group', { name: /^Reply to / })).toHaveCount(0);
  const titles = await region('This Week').getByRole('link').allTextContents();
  const position = (title: string) => titles.findIndex(text => text.includes(title));
  expect(position('Next meetup')).toBeLessThan(position('Later meetup'));
  const reminder = page.getByRole('link', { name: 'Set Up Free Time' });
  const anyoneFree = page.getByRole('link', { name: 'Anyone Free?', exact: true });
  // One column below 1024px; above it, both are beside the list.
  await page.setViewportSize({ width: 1023, height: 720 });
  await expect(page.getByText('Send a Quick Invite')).toHaveCount(0);
  expect((await boundingBox(region('Later'))).y).toBeLessThan((await boundingBox(anyoneFree)).y);
  expect((await boundingBox(anyoneFree)).y).toBeLessThan((await boundingBox(reminder)).y);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByText('Send a Quick Invite')).toBeVisible();
  expect((await boundingBox(region('Later'))).x).toBeLessThan((await boundingBox(anyoneFree)).x);
  expect((await boundingBox(anyoneFree)).y).toBeLessThan((await boundingBox(reminder)).y);

  const filters = page.getByRole('group', { name: 'Filter meetups' });
  await expect(filters.getByRole('button')).toHaveText(['All', 'Reply Needed3', 'Going2']);
  await expect(filters.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'true');
  await filters.getByRole('button', { name: 'Going 2' }).click();
  await expect(region('This Week').getByRole('link')).toHaveText([/My proposal/]);
  await expect(region('Later').getByRole('link')).toHaveText([/Next month/]);
  await filters.getByRole('button', { name: 'Reply Needed 3' }).click();
  await expect(filters.getByRole('button', { name: 'Reply Needed 3' })).toHaveAttribute('aria-pressed', 'true');
  await expect(region('This Week').getByRole('group', { name: /^Reply to / })).toHaveCount(3);
  await expect(row(5)).toContainText('No saved availability');
  await expect(region('Later')).toHaveCount(0);
  await filters.getByRole('button', { name: 'All' }).click();
  await expect(region('Meetup History').getByRole('link')).toHaveText([
    /Just finished/, /Proposal time passed/, /Earlier completed/, /Over in Tokyo/,
  ]);
  const historyRows = region('Meetup History').getByRole('listitem');
  await expect(historyRows.filter({ hasText: 'Just finished' })).toContainText('Completed');
  await expect(historyRows.filter({ hasText: 'Over in Tokyo' })).toContainText('Expired');
  await expect(historyRows.filter({ has: page.getByRole('link', { name: /Proposal time passed/i }) })).toContainText('Proposal Time Passed');
  await expect(page.getByRole('main').locator('.meetup-row')).toHaveCount(12);
  await expect(page.getByRole('region', { name: 'No Upcoming Meetups' })).toHaveCount(0);
  await page.goto(origin + '/meetups?series=1');
  await expect(region('Past Dates').getByRole('link')).toHaveText([
    /Just finished/, /Proposal time passed/, /Earlier completed/, /Over in Tokyo/,
  ]);
});

app('a virtual meetup keeps a separate Join button on its row while the call can be joined', async ({ app, page }) => {
  const { origin } = app;
  const start = new Date('2026-12-05T20:00:00Z');
  const opensAt = start.getTime() - 15 * 60_000;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.clock.install({ time: opensAt - 60_000 });
  await page.clock.pauseAt(opensAt - 1_000);
  const meetup = {
    id: 1, title: 'Virtual meetup', organizerId: 1, organizerName: 'Jordan', meetupType: 'virtual',
    startDate: '2026-12-05', endDate: '2026-12-05', planningTimeZone: pacificZone,
    confirmedStart: start.toISOString(), proposedStart: null, proposalVersion: 1, rsvp: null,
    proposalFitsSchedule: null, durationMinutes: 30, meetingSpot: null, meetingAddress: null, hasVideoCall: true,
  };
  await page.route('**/api/meetups', route => route.fulfill({ json: [meetup,
    { ...meetup, id: 2, title: 'Later in-person meetup', meetupType: 'inPerson', confirmedStart: '2026-12-05T21:00:00Z', hasVideoCall: false },
    { ...meetup, id: 3, title: 'Virtual meetup without a room', confirmedStart: '2026-12-05T20:45:00Z', hasVideoCall: false },
  ] }));
  const callUrl = 'https://crew-test.daily.co/featured?t=mock-token';
  let attempts = 0;
  await page.route('**/api/meetups/1/join', route => {
    expect(route.request().method()).toBe('POST');
    return ++attempts === 1
      ? route.fulfill({ status: 503, json: { message: 'Try joining again.' } })
      : route.fulfill({ json: { url: callUrl } });
  });
  await page.route(callUrl, route => route.fulfill({ body: 'Mocked video call' }));

  await page.goto(origin + '/meetups');
  const card = page.locator('#meetup-row-1');
  const details = card.getByRole('link', { name: /Virtual meetup/ });
  const join = card.getByRole('button', { name: 'Join call for Virtual meetup', exact: true });
  await expect(details).toHaveAttribute('href', '/meetups/1');
  await expect(card.getByRole('button')).toHaveCount(0);
  await page.clock.runFor(1_000);
  await expect(join).toBeEnabled();
  await expect(join).toHaveText('Join call');
  await expectJoinFillsCard(card, join);
  await details.focus();
  await page.keyboard.press('Tab');
  await expect(join).toBeFocused();
  await join.press('Enter');
  await expect(card.getByRole('status')).toHaveText('Try joining again.');
  await expect(page).toHaveURL(origin + '/meetups');

  await page.clock.fastForward(15 * 60_000);
  await expect(details).toBeVisible();
  await join.click();
  await expect(page).toHaveURL(callUrl);
  await page.goto(origin + '/meetups');
  await expect(join).toBeVisible();
  await page.clock.fastForward(30 * 60_000);
  // The call stays open for an hour after the end, so the history row still offers it.
  await expect(page.getByRole('region', { name: 'Meetup History' })).toContainText('Virtual meetup');
  await expect(join).toBeVisible();
  await page.clock.fastForward(65 * 60_000);
  await expect(join).toHaveCount(0);
});

app('Meetups groups recurring dates by series and keeps replies on the displayed occurrence', async ({ app, page }) => {
  const { origin } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const { id: viewerId } = await (await page.request.get(origin + '/api/me')).json();
  await page.clock.setFixedTime(new Date('2026-12-05T07:30:00Z'));
  const defaults = {
    title: 'Coffee', organizerId: viewerId + 1, organizerName: 'Jordan', meetupType: 'inPerson',
    startDate: '2026-12-05', endDate: '2026-12-05', planningTimeZone: pacificZone,
    confirmedStart: null, proposedStart: null, proposalVersion: 1, rsvp: null,
    proposalFitsSchedule: null, durationMinutes: 60, meetingSpot: null, meetingAddress: null,
  };
  const daily = { ...defaults, seriesId: 10, seriesFrequency: 'daily' };
  const weekly = { ...defaults, seriesId: 20, seriesFrequency: 'weekly' };
  const rows = [
    { ...daily, id: 1, confirmedStart: '2026-12-04T06:00:00Z' },
    { ...daily, id: 2, confirmedStart: '2026-12-05T06:00:00Z' },
    { ...daily, id: 3, confirmedStart: '2026-12-05T07:00:00Z' },
    { ...daily, id: 4, confirmedStart: '2026-12-06T07:00:00Z' },
    { ...daily, id: 5, proposedStart: '2026-12-07T07:00:00Z' },
    { ...daily, id: 6, proposedStart: '2026-12-08T07:00:00Z' },
    { ...daily, id: 7, proposedStart: '2026-12-09T07:00:00Z' },
    { ...weekly, id: 8, proposedStart: '2026-12-05T15:00:00Z' },
    { ...weekly, id: 9, confirmedStart: '2026-12-12T15:00:00Z' },
    { ...weekly, id: 10, proposedStart: '2026-12-19T15:00:00Z' },
    { ...defaults, id: 11, proposedStart: '2026-12-05T20:00:00Z' },
    { ...daily, seriesId: 30, id: 12, organizerId: viewerId, proposedStart: '2026-12-05T12:00:00Z', proposalFitsSchedule: true },
  ];
  let replied = false;
  let showNext = false;
  await page.route(/\/api\/meetups(?:\?series=\d+)?$/, route => {
    const series = new URL(route.request().url()).searchParams.get('series');
    const entries = showNext
      ? [...rows, { ...weekly, seriesId: 40, id: 13, confirmedStart: '2026-12-05T23:00:00Z' }]
      : rows;
    return route.fulfill({ json: entries
      .filter(row => series === null || ('seriesId' in row && String(row.seriesId) === series))
      .map(row => replied && row.id === 8 ? { ...row, rsvp: 'yes' } : row) });
  });
  await page.route(/\/api\/meetups\/series\/\d+\/dates$/, route => route.fulfill({ json: [] }));
  await page.route(/\/api\/meetups\/(?:2|3|8)$/, route => {
    const id = Number(new URL(route.request().url()).pathname.split('/').at(-1));
    const meetup = rows.find(row => row.id === id);
    return route.fulfill({ json: { ...meetup, rsvp: replied && id === 8 ? 'yes' : null } });
  });
  await page.route(/\/api\/meetups\/[23]\/photos$/, route => route.fulfill({ json: { items: [], ownCount: 0, photosOpen: false } }));
  await page.route(origin + '/api/meetups/8/rsvp', async route => {
    expect(route.request().postDataJSON()).toEqual({ answer: 'yes', proposalVersion: 1 });
    replied = true;
    await route.fulfill({ status: 204 });
  });
  await page.goto(origin + '/meetups');
  const upcoming = page.getByRole('region', { name: 'This Week', exact: true });
  const history = page.getByRole('region', { name: 'Meetup History' });
  const filters = page.getByRole('group', { name: 'Filter meetups' });
  await expect(upcoming.getByRole('listitem')).toHaveCount(4);
  await expect(upcoming.locator('.meetup-link')).toHaveCount(4);
  for (const [index, id] of [3, 12, 8, 11].entries()) {
    await expect(upcoming.locator('.meetup-link').nth(index)).toHaveAttribute('href', `/meetups/${id}`);
  }
  await expect(upcoming.getByText('Recurs Daily')).toHaveCount(2);
  await expect(upcoming.getByText('Recurs Weekly')).toBeVisible();
  await expect(page.getByRole('link', { name: 'View dates', exact: true })).toHaveCount(0);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(await page.evaluate(() => document.documentElement.clientWidth));
  }
  const weeklyRow = upcoming.getByRole('listitem').filter({ hasText: 'Recurs Weekly' });
  const weeklyLink = weeklyRow.locator('a[href="/meetups/8"]');
  await weeklyLink.focus();
  await expect(upcoming.locator('.meetup-link').first()).toHaveAttribute('href', '/meetups/3');
  await page.getByRole('heading', { name: 'Planned Meetups' }).click();
  await expect(weeklyLink).not.toBeFocused();
  await weeklyLink.click();
  await expect(page).toHaveURL(origin + '/meetups/8');
  const proposedTime = page.getByRole('region', { name: 'When and Where' });
  await proposedTime.getByRole('link', { name: 'View series dates' }).click();
  await expect(page).toHaveURL(origin + '/meetups?series=20');
  await page.getByRole('link', { name: 'Show all meetups' }).click();
  await page.setViewportSize({ width: 1280, height: 844 });
  await filters.getByRole('button', { name: 'Reply Needed 3' }).click();
  await expect(upcoming.getByRole('listitem')).toHaveCount(3);
  await expect(upcoming.locator('#meetup-row-12').getByText('Fits your schedule', { exact: true })).toHaveClass(/\bfits\b/);
  const yes = weeklyRow.getByRole('button', { name: 'Yes', exact: true });
  await yes.focus();
  await yes.press('Enter');
  await expect(yes).toHaveAttribute('aria-pressed', 'true');
  await expect(yes).toBeFocused();
  await expect(weeklyRow.locator('.meetup-chip')).toHaveText('Going');
  await expect(filters.getByRole('button', { name: 'Reply Needed 2' })).toBeVisible();
  await expect(filters.getByRole('button', { name: 'Going 1' })).toBeVisible();
  await expect(upcoming.locator('.meetup-link').nth(1)).toHaveAttribute('href', '/meetups/8');
  await expect(history.getByRole('listitem')).toHaveCount(1);
  await expect(history.getByRole('link')).toHaveAttribute('href', '/meetups?series=10&history=1');
  await filters.getByRole('button', { name: 'All' }).click();
  await filters.getByRole('button', { name: 'Reply Needed 2' }).click();
  await expect(upcoming.getByRole('listitem')).toHaveCount(2);
  await filters.getByRole('button', { name: 'All' }).click();
  await expect(upcoming.locator('a[href="/meetups/8"]')).toBeVisible();

  await upcoming.locator('a[href="/meetups/3"]').click();
  await expect(page).toHaveURL(origin + '/meetups/3');
  await page.getByRole('link', { name: 'View series dates' }).click();
  const seriesUpcoming = page.getByRole('region', { name: 'Upcoming Dates' });
  await expect(seriesUpcoming.getByRole('listitem')).toHaveCount(3);
  await seriesUpcoming.getByRole('button', { name: 'Show more dates' }).click();
  await expect(seriesUpcoming.getByRole('listitem')).toHaveCount(5);
  await expect(seriesUpcoming.locator('a[href="/meetups/7"]')).toBeVisible();
  await page.goto(origin + '/meetups');
  await history.getByRole('link').click();
  const past = page.getByRole('region', { name: 'Past Dates' });
  await expect(past.getByRole('link')).toHaveCount(2);
  await expect(past.getByRole('link').first()).toHaveAttribute('href', '/meetups/2');
  await past.getByRole('link').first().click();
  const historicDates = page.getByRole('link', { name: 'View series dates' });
  await expect(historicDates).toHaveAttribute('href', '/meetups?series=10&history=1');
  await historicDates.click();
  await expect(past.getByRole('link')).toHaveCount(2);

  showNext = true;
  await page.goto(origin + '/meetups');
  const added = page.locator('#meetup-row-13');
  await expect(added.getByText('Recurs Weekly')).toBeVisible();
  await expect(added.getByRole('link')).toHaveAttribute('href', '/meetups/13');
});

app('Meetups says when no meetup needs a reply', async ({ app, page }) => {
  await page.clock.setFixedTime(new Date('2026-12-05T07:30:00Z'));
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const { id: viewerId } = await (await page.request.get(origin + '/api/me')).json();
  await page.route('**/api/meetups', route => route.fulfill({ json: ['yes', 'maybe', 'no'].map((rsvp, index) => ({
    id: index + 1, title: `Answered ${rsvp}`, organizerId: viewerId + 1, organizerName: 'Jordan',
    meetupType: 'inPerson', startDate: '2026-12-04', endDate: '2026-12-04', planningTimeZone: pacificZone,
    confirmedStart: null, proposedStart: '2026-12-05T07:45:00Z', proposalVersion: 1, rsvp,
    proposalFitsSchedule: null, durationMinutes: 60, meetingSpot: null, meetingAddress: null,
  })) }));
  await page.goto(origin + '/meetups');
  await expect(page.getByRole('region', { name: 'This Week', exact: true }).getByRole('link')).toHaveCount(3);
  await page.getByRole('button', { name: 'Reply Needed 0' }).click();
  await expect(page.getByText('No meetups need your reply.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'This Week', exact: true })).toHaveCount(0);
});

app('a series date that starts while its list is open drops its reply buttons', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const { id: viewerId } = await (await page.request.get(origin + '/api/me')).json();
  const start = new Date('2026-12-05T20:00:00Z');
  await page.clock.install({ time: start.getTime() - 60_000 });
  await page.clock.pauseAt(start.getTime() - 10_000);
  await page.route(/\/api\/meetups\?series=10$/, route => route.fulfill({ json: [] }));
  await page.route(/\/api\/meetups\/series\/10\/dates$/, route => route.fulfill({ json: [{
    id: null, seriesId: 10, seriesOrdinal: 3, seriesFrequency: 'daily', title: 'Projected coffee',
    organizerId: viewerId + 1, organizerName: 'Jordan', meetupType: 'inPerson',
    startDate: '2026-12-05', endDate: '2026-12-05', planningTimeZone: pacificZone,
    confirmedStart: null, proposedStart: start.toISOString(), proposalVersion: 1, rsvp: null,
    proposalFitsSchedule: true, durationMinutes: 60, meetingSpot: null, meetingAddress: null,
  }] }));
  await page.goto(origin + '/meetups?series=10');
  const replies = page.getByRole('group', { name: 'Reply to Projected coffee' });
  await expect(replies).toBeVisible();
  await page.clock.runFor(10_001);
  await expect(replies).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Upcoming Dates' }).locator('.meetup-chip')).toHaveText('Proposal time passed');
});

app('a meetup that starts while the list is open stops asking for a reply', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const { id: viewerId } = await (await page.request.get(origin + '/api/me')).json();
  const start = new Date('2026-12-05T20:00:00Z');
  await page.clock.install({ time: start.getTime() - 60_000 });
  await page.route('**/api/meetups', route => route.fulfill({ json: [{
    id: 1, title: 'Starting soon', organizerId: viewerId + 1, organizerName: 'Jordan', meetupType: 'inPerson',
    startDate: '2026-12-05', endDate: '2026-12-05', planningTimeZone: pacificZone,
    confirmedStart: start.toISOString(), proposedStart: null, proposalVersion: 1, rsvp: null,
    proposalFitsSchedule: true, durationMinutes: 60, meetingSpot: null, meetingAddress: null,
  }] }));
  await page.goto(origin + '/meetups');
  await page.getByRole('button', { name: 'Reply Needed 1' }).click();
  const replies = page.getByRole('group', { name: 'Reply to Starting soon' });
  await expect(replies).toBeVisible();
  await page.clock.fastForward(61_000);
  await expect(replies).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Reply Needed 0' })).toBeVisible();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(page.locator('#meetup-row-1 .meetup-chip')).toHaveText('Happening now');
});

app('the main Chat badge follows unread activity on Meetups and clears after reading', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await using viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  await createViewer(page, viewer, origin, 'landing-viewer', 'Landing Viewer');
  const ready = viewer.waitForResponse('**/api/chat/conversations', { timeout: 5000 });
  await viewer.goto(origin + '/meetups');
  const chat = viewer.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Chat', exact: true });
  await expect(chat).toBeVisible();
  await ready;
  await expect(await page.request.post(origin + '/api/chat/crew/messages', {
    data: { body: 'Hello from another member', clientId: 'landing-unread' },
  })).toBeOK();
  await expect(chat).toHaveAccessibleDescription('1 unread message');
  await expect(viewer.getByRole('region', { name: 'No Upcoming Meetups' })).toBeVisible();
  await chat.click();
  await expect(viewer.getByRole('log').getByText('Hello from another member', { exact: true })).toBeInViewport();
  await expect(chat).not.toHaveAccessibleDescription('1 unread message');
  await viewer.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Meetups', exact: true }).click();
  await expect(viewer.getByRole('region', { name: 'Crew Chat', exact: true })).toHaveCount(0);
});

app('chat shows unread counts on both layouts and resumes a long direct conversation', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const viewer: { id: number } = await (await context.request.get(`${origin}/api/me`)).json();
  await using peer = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'chat-summary-peer', 'Casey Rivera');
  const { id: peerId }: { id: number } = await (await peer.request.get(`${origin}/api/me`)).json();
  for (let index = 1; index <= 52; index++) {
    const read = await peer.request.post(`${origin}/api/chat/dm/${viewer.id}/messages`, {
      data: { body: `Read message ${index}`, clientId: `read-${index}` },
    });
    await expect(read).toBeOK();
    if (index === 52) {
      const { id: messageId } = await read.json();
      await expect(await context.request.put(`${origin}/api/chat/dm/${peerId}/read`, { data: { messageId } })).toBeOK();
    }
  }
  for (let index = 1; index <= 55; index++) {
    await expect(await peer.request.post(`${origin}/api/chat/dm/${viewer.id}/messages`, {
      data: { body: `Unread message ${index}`, clientId: `unread-${index}` },
    })).toBeOK();
  }

  const threadLink = (tab: Page) => tab.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Casey Rivera', exact: true });
  await using mobile = await appBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 }, storageState: await context.storageState() });
  const phone = await mobile.newPage();
  await phone.goto(`${origin}/chat`);
  await expect(threadLink(phone)).toHaveAccessibleDescription('55 unread messages');
  await expect(threadLink(phone).getByText('Unread message 55')).toBeHidden();
  await expect(phone.getByRole('button', { name: 'New Message' })).toBeVisible();

  await page.goto(`${origin}/chat`);
  await page.bringToFront();
  await expect(threadLink(page)).toHaveAccessibleDescription('55 unread messages');
  await expect(threadLink(page).getByText('Unread message 55', { exact: true })).toBeVisible();
  await expect(threadLink(page).locator('time')).toBeVisible();
  const open = page.getByRole('button', { name: 'New Message' });
  await open.click();
  const search = page.getByRole('dialog', { name: 'New Message' }).getByRole('searchbox');
  await expect(search).toBeFocused();
  await search.fill('Casey');
  await page.getByRole('dialog').getByRole('link', { name: 'Casey Rivera' }).click();
  const history = page.getByRole('log');
  const divider = history.getByRole('separator', { name: 'New Messages' });
  const afterDivider = divider.locator('+ li');
  const earlierMessages = history.getByText(/^Read message \d+$/);
  await expect(earlierMessages).toHaveCount(50);
  await expect(earlierMessages.first()).toHaveText('Read message 3');
  await expect(earlierMessages.last()).toHaveText('Read message 52');
  await expect(divider).toBeInViewport();
  await expect(afterDivider.getByText('Unread message 1', { exact: true })).toBeInViewport();
  await expect(history.getByText('Unread message 55', { exact: true })).not.toBeInViewport();
  await expect.poll(async () => {
    const { direct } = await (await context.request.get(`${origin}/api/chat/conversations`)).json();
    return direct[0].unreadCount;
  }).toBeLessThan(55);
  const jump = page.getByRole('button', { name: 'Jump to bottom' });
  await expect(jump).toContainText(/\d+ new/);
  await expect(jump).toHaveCSS('position', 'absolute');
  const historyBounds = await boundingBox(history);
  const jumpBounds = await boundingBox(jump);
  expect(jumpBounds.y + jumpBounds.height).toBeLessThanOrEqual(historyBounds.y + historyBounds.height);
  await history.evaluate(node => { node.scrollTop = node.scrollHeight; });
  const lastReadMessage = history.getByText('Unread message 55', { exact: true });
  await expect(lastReadMessage).toBeInViewport();
  await expect(threadLink(page)).toHaveAccessibleDescription('');

  const messageTop = (await boundingBox(lastReadMessage)).y;
  await page.evaluate(() => {
    // Chromium's headless focus emulation keeps every Playwright page focused.
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
    window.dispatchEvent(new Event('blur'));
  });
  for (let index = 1; index <= 10; index++) {
    await expect(await peer.request.post(`${origin}/api/chat/dm/${viewer.id}/messages`, {
      data: { body: `While away ${index}`, clientId: `away-${index}` },
    })).toBeOK();
    if (index === 1) {
      await expect(afterDivider).toContainText('While away 1');
      // The scroll anchor uses rounded row offsets under CSS zoom.
      expect(Math.abs((await boundingBox(lastReadMessage)).y - messageTop)).toBeLessThanOrEqual(1);
    }
  }
  const final = history.getByText('While away 10', { exact: true });
  await expect(final).toBeAttached();
  await expect(threadLink(page)).toHaveAccessibleDescription('10 unread messages');
  expect(Math.abs((await boundingBox(lastReadMessage)).y - messageTop)).toBeLessThanOrEqual(1);
  await expect(final).not.toBeInViewport();
  await expect(afterDivider).toContainText('While away 1');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hasFocus');
    window.dispatchEvent(new Event('focus'));
  });
  await expect(jump).toContainText('10 new');
  await jump.click();
  await expect(final).toBeInViewport();
  await expect(threadLink(page)).toHaveAccessibleDescription('');
  await history.getByRole('button', { name: 'Load older messages' }).click();
  await expect(earlierMessages).toHaveCount(52);
  await expect(earlierMessages.first()).toHaveText('Read message 1');
  await expect(history.getByRole('button', { name: 'Load older messages' })).toHaveCount(0);
});

app('daily roundup links empty groups to creation forms and keeps older history reachable', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const today = { kind: 'daily-roundup', id: 51, createdAt: Date.parse('2027-03-14T15:00:00Z'),
    date: '2027-03-14', today: true, timed: [], idea: null, refreshAt: null };
  const hidden = Array.from({ length: 50 }, (_, index) => ({ ...today, id: index + 2, today: false }));
  let showToday = true;
  let showPlans = false;
  await page.route(url => url.pathname === '/api/chat/crew/messages', route => {
    expect(route.request().headers()['x-chat-daily-roundups']).toBe('1');
    expect(route.request().headers()['x-chat-afternoon-roundups']).toBe('1');
    expect(route.request().headers()['x-chat-roundup-proposals']).toBe('1');
    const { searchParams } = new URL(route.request().url());
    if (searchParams.get('before') === '2') {
      return route.fulfill({ json: [{ id: 1, kind: 'member-joined', createdAt: today.createdAt, displayName: 'Earlier member' }] });
    }
    if (searchParams.has('after')) return route.fulfill({ json: [] });
    const timed = showPlans ? [
      { kind: 'proposed-meetup', id: 91, title: 'Evening video call', start: Date.parse('2027-03-15T01:00:00Z'), location: 'Video call', organizer: 'Alex' },
      { kind: 'meetup', id: 92, title: 'Confirmed dinner', start: Date.parse('2027-03-15T02:00:00Z'), location: 'Cafe', organizer: 'Morgan' },
    ] : [];
    const afternoon = { ...today, id: 52, edition: 'afternoon', createdAt: Date.parse('2027-03-14T23:00:00Z'), timed };
    return route.fulfill({ json: showToday
      ? [{ ...hidden[0], id: 2 }, { ...today, timed }, ...(showPlans ? [afternoon] : [])] : hidden });
  });
  await page.goto(`${origin}/chat`);
  const card = page.getByRole('article', { name: 'Crew roundup for Sunday, March 14' });
  const plan = card.getByRole('link', { name: 'Plan a Meetup' });
  const suggest = card.getByRole('link', { name: 'Suggest an activity' });
  await expect(card).toBeVisible();
  await expect(card).toHaveCount(1);
  await expect(card.getByRole('region', { name: 'Happening Today' })
    .getByText('No upcoming plans. Get the crew together.', { exact: true })).toBeVisible();
  const ideas = card.getByRole('region', { name: 'Activity Ideas' });
  await expect(ideas.getByRole('link', { name: 'Suggest an activity' })).toBeVisible();
  await expect(ideas.getByRole('heading')).toHaveCount(0);
  for (const link of [plan, suggest]) {
    expect((await controlSize(link)).height).toBeGreaterThanOrEqual(44);
  }
  await plan.click();
  await expect(page).toHaveURL(`${origin}/meetups/new`);
  await page.goto(`${origin}/chat`);
  await suggest.click();
  await expect(page).toHaveURL(`${origin}/meetups/ideas/new`);
  showPlans = true;
  await page.goto(`${origin}/chat`);
  const proposed = card.getByRole('link', { name: /Evening video call/ });
  await expect(proposed).toContainText('Proposed meetup');
  await expect(proposed).toContainText('6:00 PM');
  await expect(proposed).toContainText('Video call · Alex');
  await expect(proposed).toHaveAttribute('href', '/meetups/91');
  const confirmed = card.getByRole('link', { name: /Confirmed dinner/ });
  await expect(confirmed).toContainText('Confirmed meetup');
  await expect(confirmed).toHaveAttribute('href', '/meetups/92');
  const afternoon = page.getByRole('article', { name: 'Evening roundup for Sunday, March 14' });
  await expect(afternoon.getByText('Evening roundup · 4:00 PM Pacific')).toBeVisible();
  await expect(afternoon.getByRole('link', { name: /Confirmed dinner/ })).toBeVisible();
  showToday = false;
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log');
  await expect(history.getByRole('article')).toHaveCount(0);
  await expect(history.getByRole('separator')).toHaveCount(0);
  await history.getByRole('button', { name: 'Load older messages' }).click();
  await expect(history.getByText('Earlier member joined the crew.')).toBeVisible();
});

app('daily roundup shows compact upcoming meetups only on today cards and softens empty-today copy', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const upcoming = [
    { kind: 'quick-invite', id: 201, title: 'Morning walk', start: Date.parse('2027-03-15T16:30:00Z'), location: 'Park', organizer: 'Alex' },
    { kind: 'proposed-meetup', id: 202, title: 'Midday check-in', start: Date.parse('2027-03-16T18:00:00Z'), location: 'Video call', organizer: 'Morgan' },
    { kind: 'meetup', id: 203, title: 'Midweek dinner', start: Date.parse('2027-03-18T02:00:00Z'), location: null, organizer: 'Jordan' },
  ];
  const pastSnapshot = {
    kind: 'daily-roundup', id: 10, createdAt: Date.parse('2027-03-13T15:00:00Z'),
    date: '2027-03-13', today: false, timed: [], upcoming, idea: null, refreshAt: null, snapshot: true,
  };
  let scenario: 'empty-today-with-upcoming' | 'timed-and-upcoming' | 'empty-today-no-upcoming' = 'empty-today-with-upcoming';
  await page.route(url => url.pathname === '/api/chat/crew/messages', route => {
    const { searchParams } = new URL(route.request().url());
    if (searchParams.has('after') || searchParams.has('before')) return route.fulfill({ json: [] });
    const todayCard = {
      kind: 'daily-roundup', id: 11, createdAt: Date.parse('2027-03-14T15:00:00Z'),
      date: '2027-03-14', today: true,
      timed: scenario === 'timed-and-upcoming'
        ? [{ kind: 'meetup', id: 199, title: 'Today coffee', start: Date.parse('2027-03-14T17:00:00Z'), location: 'Cafe', organizer: 'Casey' }]
        : [],
      upcoming: scenario === 'empty-today-no-upcoming' ? [] : upcoming,
      idea: { id: 301, title: 'Weekend hike', interestCount: 4, needsOrganizer: true },
      refreshAt: null, snapshot: true,
    };
    return route.fulfill({ json: [pastSnapshot, todayCard] });
  });

  await page.goto(`${origin}/chat`);

  const pastCard = page.getByRole('article', { name: 'Crew roundup for Saturday, March 13' });
  await expect(pastCard).toBeVisible();
  await expect(pastCard.getByRole('region', { name: 'Plans That Day' })
    .getByText('No plans in this roundup.', { exact: true })).toBeVisible();
  await expect(pastCard.getByRole('region', { name: 'Upcoming Meetups' })).toHaveCount(0);

  const todayCard = page.getByRole('article', { name: 'Crew roundup for Sunday, March 14' });
  await expect(todayCard).toBeVisible();
  const happeningToday = todayCard.getByRole('region', { name: 'Happening Today' });
  const upcomingRegion = todayCard.getByRole('region', { name: 'Upcoming Meetups' });
  const ideasRegion = todayCard.getByRole('region', { name: 'Activity Ideas' });

  await expect(happeningToday.getByText('Nothing planned for today.', { exact: true })).toBeVisible();
  await expect(happeningToday.getByText('Times in Pacific')).toHaveCount(0);
  await expect(upcomingRegion).toBeVisible();
  await expect(upcomingRegion.getByText('Times in Pacific', { exact: true })).toBeVisible();

  const sectionOrder = await todayCard.locator('section').evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('aria-label')));
  expect(sectionOrder).toEqual(['Happening Today', 'Upcoming Meetups', 'Activity Ideas']);

  const quickRow = upcomingRegion.getByRole('link', { name: /Morning walk/ });
  await expect(quickRow).toHaveAttribute('href', '/meetups/anyone-free/201');
  await expect(quickRow).toContainText('Tomorrow');
  await expect(quickRow).toContainText('Mar 15');
  await expect(quickRow).toContainText('Quick invite');
  await expect(quickRow).toContainText('9:30 AM · Park');
  await expect(quickRow).not.toContainText('Alex');

  const proposedRow = upcomingRegion.getByRole('link', { name: /Midday check-in/ });
  await expect(proposedRow).toHaveAttribute('href', '/meetups/202');
  await expect(proposedRow).toContainText('Tue');
  await expect(proposedRow).toContainText('Mar 16');
  await expect(proposedRow).toContainText('Proposed meetup');
  await expect(proposedRow).toContainText('11:00 AM · Video call');
  await expect(proposedRow).not.toContainText('Morgan');

  const confirmedRow = upcomingRegion.getByRole('link', { name: /Midweek dinner/ });
  await expect(confirmedRow).toHaveAttribute('href', '/meetups/203');
  await expect(confirmedRow).toContainText('Wed');
  await expect(confirmedRow).toContainText('Mar 17');
  await expect(confirmedRow).toContainText('Confirmed meetup');
  await expect(confirmedRow.locator('.chat-roundup-meta')).toHaveText('7:00 PM');
  await expect(confirmedRow).not.toContainText('·');
  await expect(confirmedRow).not.toContainText('Jordan');

  for (const row of [quickRow, proposedRow, confirmedRow]) {
    expect((await controlSize(row)).height).toBeGreaterThanOrEqual(44);
  }

  await page.setViewportSize({ width: 320, height: 700 });
  const overflow = await todayCard.evaluate(node => node.scrollWidth > node.clientWidth);
  expect(overflow).toBe(false);
  for (const row of [quickRow, proposedRow, confirmedRow]) {
    expect((await controlSize(row)).height).toBeGreaterThanOrEqual(44);
  }

  await quickRow.click();
  await expect(page).toHaveURL(`${origin}/meetups/anyone-free/201`);

  await page.goto(`${origin}/chat`);
  await todayCard.getByRole('link', { name: /Midday check-in/ }).click();
  await expect(page).toHaveURL(`${origin}/meetups/202`);

  scenario = 'timed-and-upcoming';
  await page.goto(`${origin}/chat`);
  await expect(happeningToday.getByText('Times in Pacific', { exact: true })).toBeVisible();
  await expect(upcomingRegion).toBeVisible();
  await expect(upcomingRegion.getByText('Times in Pacific')).toHaveCount(0);

  scenario = 'empty-today-no-upcoming';
  await page.goto(`${origin}/chat`);
  await expect(happeningToday.getByText('No plans in this roundup.', { exact: true })).toBeVisible();
  await expect(upcomingRegion).toHaveCount(0);
  await expect(ideasRegion).toBeVisible();
});

app('mobile chat keeps only New Message pinned beside scrolling conversations', async ({ app, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  for (const firstName of ['Alex', 'Morgan', 'Jordan', 'Casey']) {
    await expect(await context.request.post(`${origin}/api/admin/members`, { data: {
      username: `mobile-dm-${firstName.toLowerCase()}`, password,
      displayName: `${firstName} Long Display Name For Mobile Conversations`,
    } })).toBeOK();
  }
  const crew: { id: number; displayName: string }[] = await (await context.request.get(`${origin}/api/crew`)).json();
  const longerNames = crew.filter(member => member.displayName.endsWith('For Mobile Conversations'));
  expect(longerNames).toHaveLength(4);
  for (const person of longerNames.filter(member => !member.displayName.startsWith('Casey'))) {
    await expect(await context.request.post(`${origin}/api/chat/dm/${person.id}/messages`, { data: {
      body: 'Existing conversation', clientId: `mobile-long-${person.id}`,
    } })).toBeOK();
  }
  await using phone = await appBrowser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 },
    storageState: await context.storageState() });
  await phone.goto(`${origin}/chat`);
  const conversations = phone.getByRole('navigation', { name: 'Conversations' });
  const open = phone.getByRole('button', { name: 'New Message', exact: true });
  await expect(conversations.getByRole('link')).toHaveCount(5);
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute('title', 'New Message');
  const toolbarButtons = phone.locator('.chat-conversation-strip').getByRole('button');
  await expect(toolbarButtons).toHaveCount(1);
  await expect(phone.getByRole('button', { name: 'Chat settings', exact: true })).toHaveCount(0);
  await expect(phone.getByRole('button', { name: 'Conversation options' })).toHaveCount(0);

  for (const width of [390, 320]) {
    await phone.setViewportSize({ width, height: 700 });
    const nav = await boundingBox(conversations);
    const button = await boundingBox(open);
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.x).toBeGreaterThanOrEqual(nav.x + nav.width - 1);
    expect(button.x + button.width).toBeLessThanOrEqual(width);
    expect(await conversations.evaluate(node => {
      node.scrollLeft = node.scrollWidth;
      return node.scrollLeft;
    })).toBeGreaterThan(0);
    expect(await boundingBox(open)).toEqual(button);
  }

  const recipient = longerNames.find(person => person.displayName.startsWith('Casey'))!;
  await expect(conversations.getByRole('link', { name: recipient.displayName })).toHaveCount(0);
  await open.tap();
  const dialog = phone.getByRole('dialog', { name: 'New Message' });
  const search = dialog.getByRole('searchbox');
  await expect(search).toBeFocused();
  await phone.evaluate(() => {
    const viewport = window.visualViewport!;
    Object.defineProperty(viewport, 'height', { configurable: true, value: 340 });
    Object.defineProperty(viewport, 'offsetTop', { configurable: true, value: 80 });
    viewport.dispatchEvent(new Event('resize'));
  });
  const members = dialog.getByRole('list');
  const close = dialog.getByRole('button', { name: 'Close', exact: true });
  await expect(close).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toHaveCount(0);
  await expect(members.getByRole('link')).toHaveCount(4);
  const dialogBox = await boundingBox(dialog);
  const headingBox = await boundingBox(dialog.getByRole('heading', { name: 'New Message' }));
  const closeBox = await boundingBox(close);
  const listBox = await boundingBox(members);
  expect(closeBox.width).toBeGreaterThanOrEqual(44);
  expect(closeBox.height).toBeGreaterThanOrEqual(44);
  expect(closeBox.x).toBeGreaterThan(headingBox.x + headingBox.width);
  expect(Math.abs((closeBox.y + closeBox.height / 2) - (headingBox.y + headingBox.height / 2))).toBeLessThan(1);
  expect(closeBox.x + closeBox.width).toBeCloseTo(listBox.x + listBox.width);
  expect(closeBox.y).toBeGreaterThanOrEqual(80);
  expect(closeBox.y + closeBox.height).toBeLessThan(listBox.y);
  expect(listBox.y + listBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height);
  expect(dialogBox.y + dialogBox.height).toBeLessThanOrEqual(420);
  expect(await members.evaluate(node => {
    node.scrollTop = node.scrollHeight;
    return node.scrollTop;
  })).toBeGreaterThan(0);
  const last = await boundingBox(members.getByRole('link').last());
  expect(last.y).toBeGreaterThanOrEqual(listBox.y - 1);
  expect(last.y + last.height).toBeLessThanOrEqual(listBox.y + listBox.height + 1);
  await close.tap();
  await expect(dialog).toBeHidden();
  await expect(open).toBeFocused();

  await open.tap();
  await expect(search).toBeFocused();
  await search.fill('Casey');
  await dialog.getByRole('link', { name: recipient.displayName }).tap();
  await expect(phone).toHaveURL(`${origin}/chat/dm/${recipient.id}`);
  await expect(toolbarButtons).toHaveCount(1);
  await expect(phone.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await expect(dialog).toBeHidden();
});

app('meetup welcome shares arrival directions and arranges a private greeting on mobile', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await context.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using attendee = await appBrowser.newPage({ viewport: { width: 390, height: 750 }, isMobile: true, hasTouch: true });
  await createViewer(context, attendee, origin, 'welcome-attendee', 'Riley Guest');
  await expect(await attendee.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
  const { id: buddyId } = await (await context.request.get(`${api}/me`)).json() as { id: number };
  const { id: attendeeId } = await (await attendee.request.get(`${api}/me`)).json() as { id: number };
  const start = new Date((Math.floor(Date.now() / 86_400_000) + 1) * 86_400_000 + 43_200_000).toISOString();
  const date = start.slice(0, 10);
  const title = 'Coffee and a hello';
  const created = await context.request.post(`${api}/meetups`, {
    data: { title, startDate: date, endDate: date, durationMinutes: 30, start,
      planningTimeZone: 'UTC', acknowledgeAvailability: true },
  });
  await expect(created).toBeOK();
  const { id } = await created.json() as { id: number };
  const meetup = `${origin}/meetups/${id}`;
  const endpoint = `${api}/meetups/${id}`;
  await expect(await context.request.post(`${endpoint}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  const noteHeading = 'What to expect / how to find us';
  const directions = 'Look for the blue mug by the patio door.';
  await page.goto(meetup);
  await openMeetupMenu(page);
  await page.getByRole('button', { name: 'Edit meetup' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Meetup' });
  await expect(edit.getByLabel(noteHeading)).toBeVisible();
  await edit.getByLabel(noteHeading).fill(directions);
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.locator('.save-toast')).toContainText('Meetup saved.');
  await attendee.clock.install();
  await attendee.goto(meetup);
  await expect(attendee.getByRole('heading', { name: noteHeading })).toBeVisible();
  await expect(attendee.getByText(directions)).toBeVisible();
  await openMeetupMenu(attendee);
  const calendar = await attendee.getByRole('link', { name: 'Download for Apple Calendar' }).getAttribute('href');
  await attendee.keyboard.press('Escape');
  expect(decodeURIComponent(calendar ?? '')).not.toContain(directions);
  await expect(attendee.getByText('Reply Yes to ask for a greeting or volunteer.')).toBeVisible();
  await page.getByRole('button', { name: 'Volunteer for this meetup' }).click();
  await expect(attendee.getByRole('button', { name: 'Ask', exact: false }).filter({ hasText: 'to greet me' })).toHaveCount(0);
  await expect(await attendee.request.post(`${endpoint}/rsvp`, { data: { proposalVersion: 1, answer: 'yes' } })).toBeOK();
  await attendee.getByRole('radio', { name: /select .* as your welcome buddy/i }).check();
  const ask = attendee.getByRole('button', { name: /Ask .* to greet me/ });
  const before = await controlSize(ask);
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  await attendee.route(`${endpoint}/welcome/requests`, async route => {
    await held;
    await route.continue();
  });
  await ask.focus();
  await attendee.keyboard.press('Enter');
  try {
    await expect(ask).toHaveAttribute('aria-busy', 'true');
    await expect(ask).toBeDisabled();
    expect(await controlSize(ask)).toEqual(before);
  } finally {
    release();
  }
  await expect(attendee.getByText('Your request is sent. A greeting is arranged only after your buddy accepts.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Who’s Coming' })).not.toContainText('Riley Guest');
  await expect(page.getByRole('button', { name: 'Riley Guest' })).toBeVisible();
  await page.getByRole('button', { name: 'Accept greeting' }).click();
  const attendeeDm = attendee.getByRole('link', { name: /Message / });
  await expect(attendeeDm).toHaveAttribute('href', `/chat/dm/${buddyId}`);
  for (const width of [768, 1024]) {
    await attendee.setViewportSize({ width, height: 900 });
    await expectFingerTarget(attendee.getByRole('heading', { name: /will greet you$/ }).getByRole('button'));
  }
  await attendee.setViewportSize({ width: 390, height: 750 });
  const buddyDm = page.getByRole('link', { name: 'Message Riley Guest' });
  await expect(buddyDm).toHaveAttribute('href', `/chat/dm/${attendeeId}`);
  await buddyDm.click();
  await expect(page).toHaveURL(`${origin}/chat/dm/${attendeeId}`);
  await page.goBack();
  await attendeeDm.click();
  await expect(attendee).toHaveURL(`${origin}/chat/dm/${buddyId}`);
  await attendee.goBack();
  await expect(attendeeDm).toBeVisible();
  const startRefresh = attendee.waitForResponse(`${endpoint}/welcome`);
  await attendee.clock.setSystemTime(Date.parse(start) - 1000);
  await attendee.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await attendee.clock.runFor(1000);
  await startRefresh;
  await expect(attendeeDm).toBeVisible();
  await page.getByRole('button', { name: 'Cancel greeting' }).click();
  await expect(attendee.getByText('Your greeting is no longer arranged.')).toBeVisible();
  await expect(attendee.getByRole('button', { name: 'Volunteer for this meetup' })).toHaveCount(0);
  await expect(attendeeDm).toHaveCount(0);
  await expect(page.getByText('No one is available to greet you right now.')).toBeVisible();
  await attendee.clock.setSystemTime(Date.parse(start) + 30 * 60_000 - 1000);
  await attendee.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await attendee.clock.runFor(1000);
  await expect(attendee.getByRole('heading', { name: 'Want a familiar face?' })).toHaveCount(0);
  await openMeetupMenu(page);
  await page.getByRole('link', { name: 'Duplicate meetup' }).click();
  await expect(page.getByRole('heading', { name: 'Duplicate Meetup' })).toBeVisible();
  await openMoreDetails(page);
  await expect(page.getByRole('textbox', { name: noteHeading })).toHaveValue('');
});

app('copies the canonical meetup link and reports clipboard rejection', async ({ app, page, context }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await context.request.post(`${origin}/api/meetups`, {
    data: { title: 'Saturday Coffee', startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id }: { id: number } = await created.json();
  const meetupUrl = `${origin}/meetups/${id}`;
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.goto(`${meetupUrl}?from=chat#details`);
  await openMeetupMenu(page);
  const copy = page.getByRole('button', { name: 'Copy Link', exact: true });
  await expect(copy).toBeVisible();
  await expect(page.getByRole('group', { name: 'Calendar', exact: true })).toHaveCount(0);
  const size = await controlSize(copy);
  const color = await copy.evaluate(element => getComputedStyle(element).color);
  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = async text => {
      await new Promise<void>(resolve => document.addEventListener('finish-copy', () => resolve(), { once: true }));
      await write(text);
    };
  });
  await copy.click();
  try {
    await expect(copy).toBeDisabled();
    await expect(copy.locator('.pending-spinner')).toBeVisible();
    await expect(copy).toHaveCSS('color', color);
    expect(await controlSize(copy)).toEqual(size);
  } finally {
    await page.evaluate(() => document.dispatchEvent(new Event('finish-copy')));
  }
  const toast = page.locator('.save-toast');
  await expect(toast).toContainText('Meetup link copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(meetupUrl);
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(toast).toHaveCount(0);

  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
  });
  await openMeetupMenu(page);
  await copy.click();
  await expect(page.getByRole('status').filter({ hasText: 'Copy the URL from your browser’s address bar.' })).toBeVisible();
  await expect(page.getByText('Meetup link copied.')).toHaveCount(0);
});

app('chat gives the composer desktop focus when opening, switching, and sending', async ({ app, page }) => {
  const origin = await app.configureRoot();
  await signInOperator(page, origin);
  await page.goto(`${origin}/`);
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Chat', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(editor).toBeFocused();

  const conversations = page.getByRole('navigation', { name: 'Conversations' });
  await conversations.getByRole('link', { name: 'Announcements', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/chat/announcements`);
  await expect(editor).toBeFocused();
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await page.keyboard.insertText('Composer focus after send');
  await send.click();
  await expect(page.getByRole('log').getByText('Composer focus after send')).toBeVisible();
  await expect(editor).toBeFocused();

  const finishSend = Promise.withResolvers<void>();
  const announcementMessages = `${origin}/api/chat/announcements/messages`;
  await page.route(announcementMessages, async route => {
    if (route.request().method() === 'POST') await finishSend.promise;
    await route.continue();
  });
  try {
    await page.keyboard.insertText('Keep the selected control focused');
    await send.click();
    await expect(editor).toHaveAttribute('aria-readonly', 'true');
    const history = page.getByRole('log');
    await history.focus();
    finishSend.resolve();
    await expect(history.getByText('Keep the selected control focused')).toBeVisible();
    await expect(history).toBeFocused();
  } finally {
    finishSend.resolve();
  }

  const release = Promise.withResolvers<void>();
  await page.route(url => url.pathname === '/api/chat/crew/messages', async route => {
    await release.promise;
    await route.continue();
  });
  try {
    await conversations.getByRole('link', { name: 'Crew Chat', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole('button', { name: 'New Message', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'New Message' });
    const search = dialog.getByRole('searchbox');
    await expect(search).toBeFocused();
    release.resolve();
    await expect(page.getByRole('log')).toBeAttached();
    await expect(search).toBeFocused();
  } finally {
    release.resolve();
  }
});

for (const touch of [false, true]) {
  app(`chat aligns the composer controls and expands the editor on ${touch ? 'mobile' : 'desktop'}`, async ({ app, context, appBrowser, page }) => {
    const { origin } = app;
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    const chat = touch ? await appBrowser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 },
      storageState: await context.storageState() }) : page;
    await chat.goto(`${origin}/chat`);
    const actions = chat.getByRole('button', { name: 'Chat actions', exact: true });
    const editor = chat.getByRole('textbox', { name: 'Message', exact: true });
    const send = chat.getByRole('button', { name: 'Send', exact: true });
    await expect(editor).toBeVisible();
    if (touch) await expect(editor).not.toBeFocused();
    const [actionBox, rest, sendBox] = await Promise.all([actions, editor, send].map(boundingBox));
    expect(actionBox.height).toBeCloseTo(rest.height);
    expect(sendBox.height).toBeCloseTo(rest.height);

    await editor.fill('First line');
    expect((await boundingBox(editor)).height).toBeCloseTo(rest.height);
    await editor.press('End');
    await editor.press(touch ? 'Enter' : 'Shift+Enter');
    await chat.keyboard.insertText('Second line');
    const [actionAfter, expanded, sendAfter] = await Promise.all([actions, editor, send].map(boundingBox));
    expect(expanded.height).toBeGreaterThan(rest.height);
    expect(actionAfter.height).toBeCloseTo(actionBox.height);
    expect(sendAfter.height).toBeCloseTo(sendBox.height);
    expect(actionAfter.y + actionAfter.height).toBeCloseTo(expanded.y + expanded.height);
    expect(sendAfter.y + sendAfter.height).toBeCloseTo(expanded.y + expanded.height);
    if (touch) {
      await send.click();
      await expect(chat.getByRole('log').getByText('First line Second line')).toBeVisible();
      await expect(editor).not.toBeFocused();
      await chat.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Announcements', exact: true }).click();
      await expect(chat).toHaveURL(`${origin}/chat/announcements`);
      await expect(editor).toHaveCount(0);
      await chat.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Crew Chat', exact: true }).click();
      await expect(chat).toHaveURL(`${origin}/chat`);
      await expect(editor).toBeVisible();
      await expect(editor).not.toBeFocused();
    }
  });
}

app('chat renders Markdown after sending and preserves the source when editing', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'markdown-chat-peer', 'Jordan Kim');
  const { id: peerId } = await (await peer.request.get(`${origin}/api/me`)).json();
  await page.goto(`${origin}/chat`);
  const composer = page.getByRole('textbox', { name: 'Message', exact: true });
  const longBold = 'Long formatted preview '.repeat(9).trim();
  const body = [
    '👋 \\* &amp; **@jordan-kim** and *emphasis*', 'Next line', '', '- First', '- Second', '',
    '> A quote with `@jordan-kim`', '', '```ts', 'const name = "@jordan-kim";', '```', '',
    '[@jordan-kim](https://example.test/) [Unsafe](javascript:alert(1))',
    '![Remote](https://example.test/remote.png) <img src="/raw.png">',
    '', `**${longBold}**`,
  ].join('\n');
  await composer.focus();
  await composer.evaluate((node, text) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', text);
    node.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  }, body);
  await expect(composer).toContainText('**@jordan-kim**');
  const posted = page.waitForResponse(response => response.url().endsWith('/api/chat/crew/messages') && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const response = await posted;
  expect(response.status()).toBe(201);
  const message: { id: number; body: string } = await response.json();
  expect(message.body).toBe(body);

  const row = page.getByRole('log').locator(`[data-message-id="${message.id}"]`);
  const mention = row.locator('strong').getByRole('button', { name: '@jordan-kim', exact: true });
  await mention.click();
  const profile = page.getByRole('dialog', { name: 'Jordan Kim', exact: true });
  await expect(profile.getByRole('link', { name: 'View Full Profile' })).toHaveAttribute('href', `/crew/${peerId}`);
  await profile.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(mention).toBeFocused();
  await expect(row.locator('em')).toHaveText('emphasis');
  await expect(row.locator('p br')).toHaveCount(2);
  await expect(row.locator('ul li')).toHaveText(['First', 'Second']);
  await expect(row.locator('blockquote code')).toHaveText('@jordan-kim');
  await expect(row.locator('pre code')).toHaveText('const name = "@jordan-kim";');
  await expect(row.getByRole('link', { name: '@jordan-kim', exact: true })).toHaveAttribute('href', 'https://example.test/');
  await expect(row).toContainText('Unsafe');
  await expect(row.getByRole('link', { name: 'Unsafe' })).toHaveCount(0);
  await expect(row.locator('img')).toHaveCount(0);

  const conversation = page.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Crew Chat' });
  const preview = conversation.locator('span.chat-conversation-preview');
  await expect(preview.locator('strong')).toHaveText(['@jordan-kim', longBold]);
  await expect(preview.locator('em')).toHaveText('emphasis');
  await expect(preview).toContainText('emphasis Next line First Second A quote with @jordan-kim const name =');
  await expect(preview).toContainText('@jordan-kim Unsafe');
  await expect(preview.locator('a, img, p, ul, blockquote, pre')).toHaveCount(0);
  expect(await preview.evaluate(node => {
    const style = getComputedStyle(node);
    return node.scrollWidth > node.clientWidth && style.whiteSpace === 'nowrap' && style.textOverflow === 'ellipsis';
  })).toBe(true);

  await chooseMessageAction(page, row, 'Edit');
  const editor = row.getByRole('textbox', { name: 'Edit message' });
  await expect(editor).toHaveValue(body);
  await editor.fill('**Updated**');
  await row.getByRole('button', { name: 'Save' }).click();
  await expect(row.locator('.chat-markdown strong')).toHaveText('Updated');
  await expect(preview.locator('strong')).toHaveText('Updated');
  const indented = '    @all\n    echo hi';
  await composer.fill(indented);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const codeRow = page.locator('.chat-message').filter({ hasText: 'echo hi' });
  await expect(codeRow.locator('pre code')).toHaveText('@all\necho hi');
  await chooseMessageAction(page, codeRow, 'Edit');
  await expect(codeRow.getByRole('textbox', { name: 'Edit message' })).toHaveValue(indented);
  await codeRow.getByRole('textbox', { name: 'Edit message' }).fill(indented + '\n    done');
  await codeRow.getByRole('button', { name: 'Save' }).click();
  await expect(codeRow.locator('pre code')).toHaveText('@all\necho hi\ndone');
});

app('announcement links use the app router for Virtue Crew and open external sites in a new tab', async ({ app, page, context }) => {
  const origin = await app.configureRoot();
  await signInOperator(context, origin);
  const github = 'https://github.com/octadecimal/virtue-crew';
  const body = [
    '[Profile Privacy](https://www.virtue-crew.com:443/profile?from=announcement#privacy "Privacy settings")',
    '[Bare domain](http://virtue-crew.com:80/crew)',
    `[Current origin](${origin}/crew)`,
    '[Root relative](/profile#privacy)',
    `[GitHub](${github})`,
    '[Spoof](https://www.virtue-crew.com.example.test/profile)',
    '[Nondefault port](https://virtue-crew.com:444/profile)',
    '[Credentials](https://user:pass@virtue-crew.com/profile)',
    '[Scheme relative](//example.test/profile)',
    '[Ambiguous path](https://virtue-crew.com//example.test/profile)',
    '[Unsafe](javascript:alert(1))',
  ].join('\n');
  await expect(await context.request.post(`${origin}/api/chat/announcements/messages`, {
    data: { body, clientId: 'announcement-links' },
  })).toBeOK();
  const announcements = `${origin}/chat/announcements`;
  await page.goto(announcements);
  const history = page.getByRole('log');
  const link = (name: string) => history.getByRole('link', { name, exact: true });
  const privacy = link('Profile Privacy');
  await expect(privacy).toHaveAttribute('href', '/profile?from=announcement#privacy');
  await expect(privacy).toHaveAttribute('title', 'Privacy settings');
  for (const [label, path] of [['Bare domain', '/crew'], ['Current origin', '/crew'], ['Root relative', '/profile#privacy']]) {
    await expect(link(label)).toHaveAttribute('href', path);
    await expect(link(label)).not.toHaveAttribute('target', '_blank');
  }
  for (const [label, href] of [['GitHub', github], ['Spoof', 'https://www.virtue-crew.com.example.test/profile'], ['Nondefault port', 'https://virtue-crew.com:444/profile']]) {
    await expect(link(label)).toHaveAttribute('href', href);
    await expect(link(label)).toHaveAttribute('target', '_blank');
    await expect(link(label)).toHaveAttribute('rel', 'noopener noreferrer');
  }
  for (const label of ['Credentials', 'Scheme relative', 'Ambiguous path', 'Unsafe']) {
    await expect(history).toContainText(label);
    await expect(link(label)).toHaveCount(0);
  }

  await context.route(github, route => route.fulfill({ body: 'GitHub destination' }));
  const popup = page.waitForEvent('popup');
  await link('GitHub').click();
  const external = await popup;
  await expect(external).toHaveURL(github);
  await expect(page).toHaveURL(announcements);
  await external.close();

  await page.evaluate(() => { document.documentElement.dataset.linkTest = 'same document'; });
  await privacy.click();
  await expect(page).toHaveURL(`${origin}/profile?from=announcement#privacy`);
  await expect(page.getByRole('heading', { level: 1, name: 'Sharing and Privacy' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-link-test', 'same document');
  expect(context.pages()).toEqual([page]);
});

app('chat links URLs alongside mentions and keeps shared meetup cards current', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'meetup-card-peer', 'Jordan Kim');
  const { id: peerId }: { id: number } = await (await peer.request.get(`${origin}/api/me`)).json();
  const linkMessage = await context.request.post(`${origin}/api/chat/crew/messages`, {
    data: { body: 'Hi @jordan-kim, see (https://example.test/a?q=2). https://example.test/(@jordan-kim) javascript:alert(1)', clientId: 'with-link' },
  });
  await expect(linkMessage).toBeOK();
  const created = await context.request.post(`${origin}/api/meetups`, {
    data: { title: 'Saturday Coffee', meetingSpot: 'North Cafe', meetingAddress: '10 Park Avenue',
      startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id }: { id: number } = await created.json();
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log');
  await expect(history.getByText('Today', { exact: true })).toBeVisible();
  const mentions = history.getByRole('button', { name: '@jordan-kim', exact: true });
  await expect(mentions).toHaveCount(1);
  await mentions.click();
  const popup = page.getByRole('dialog', { name: 'Jordan Kim', exact: true });
  await expect(popup.getByRole('link', { name: 'View Full Profile' })).toHaveAttribute('href', `/crew/${peerId}`);
  await popup.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(history.getByRole('link', { name: 'https://example.test/(@jordan-kim)', exact: true })).toHaveAttribute('href', 'https://example.test/(@jordan-kim)');
  const external = history.getByRole('link', { name: 'https://example.test/a?q=2', exact: true });
  await expect(external).toHaveAttribute('href', 'https://example.test/a?q=2');
  await expect(external).toHaveAttribute('rel', /noopener/);
  await expect(history.getByRole('link', { name: /javascript/ })).toHaveCount(0);

  const source = await context.newPage();
  const shareButton = (tab: Page) => tab.getByRole('button', { name: 'Share to Chat', exact: true });
  const shareDialog = (tab: Page) => tab.getByRole('dialog', { name: 'Share to Chat' });
  const destination = (tab: Page) => shareDialog(tab).getByRole('combobox', { name: 'Conversation' });
  const meetupUrl = `${origin}/meetups/${id}`;
  await source.goto(meetupUrl);
  await expect(shareButton(source)).toBeVisible();
  await shareButton(source).click();
  await expect(destination(source)).toBeFocused();
  await expect(destination(source)).toHaveValue('crew');
  await expect(destination(source).getByRole('option', { name: username, exact: true })).toHaveCount(0);
  await shareDialog(source).getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(shareDialog(source)).toBeHidden();
  await expect(shareButton(source)).toBeFocused();
  const crewHistory = async () => (await (await context.request.get(`${origin}/api/chat/crew/messages`)).json()) as { meetupId?: number }[];
  expect((await crewHistory()).filter(message => message.meetupId === id)).toHaveLength(0);

  const shareToCrew = async () => {
    await shareButton(source).click();
    await shareDialog(source).getByRole('button', { name: 'Share', exact: true }).click();
    await expect(source).toHaveURL(`${origin}/chat`);
  };
  await shareToCrew();
  await expect(page.getByRole('button', { name: 'Share Meetup' })).toHaveCount(0);
  const card = history.getByRole('link', { name: 'Saturday Coffee', exact: true });
  await expect(card).toHaveAttribute('href', `/meetups/${id}`);
  await expect(card).toContainText('Finding a Time');
  await expect(history.getByText('North Cafe', { exact: true })).toBeVisible();
  await expect(card.getByText('10 Park Avenue', { exact: true })).toBeVisible();
  const shared = history.getByRole('listitem').filter({ has: page.getByRole('link', { name: 'Saturday Coffee', exact: true }) });
  await expect(shared).toBeVisible();
  await shared.hover();
  await shared.getByRole('button', { name: 'Reply to message', exact: true }).click();
  await expect(page.locator('.chat-reply-draft')).toContainText('Shared a meetup');
  await page.getByRole('button', { name: 'Cancel reply', exact: true }).click();
  await expect(await context.request.patch(`${origin}/api/meetups/${id}`, { data: { title: 'Sunday Coffee', meetingSpot: 'South Cafe' } })).toBeOK();
  const updatedCard = history.getByRole('link', { name: 'Sunday Coffee', exact: true });
  await expect(updatedCard).toBeVisible();
  await expect(history.getByText('South Cafe', { exact: true })).toBeVisible();
  const addressOnly = '12 ' + 'VeryLongStreetName'.repeat(8);
  await expect(await context.request.patch(`${origin}/api/meetups/${id}`, {
    data: { meetingSpot: null, meetingAddress: addressOnly },
  })).toBeOK();
  await expect(updatedCard.getByText(addressOnly, { exact: true })).toBeVisible();
  await expect(updatedCard.getByText('South Cafe', { exact: true })).toHaveCount(0);
  await source.goto(meetupUrl);
  const meetupAddress = source.getByRole('link', { name: addressOnly, exact: true });
  await expect(meetupAddress).toHaveAttribute('href', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressOnly)}`);
  const proposed = '2099-01-03T18:00:00.000Z';
  await expect(await context.request.put(`${origin}/api/me/availability`, { data: {
    windows: [{ start: proposed, end: '2099-01-03T19:00:00.000Z' }], weekly: [],
  } })).toBeOK();
  await expect(await context.request.post(`${origin}/api/meetups/${id}/proposal`, { data: {
    start: proposed, proposalVersion: 0,
  } })).toBeOK();
  const date = updatedCard.locator('time');
  const proposedStatus = updatedCard.getByText('Proposed', { exact: true });
  await expect(date).toHaveText('Sat, Jan 3, 2099 · 10:00 AM');
  await expect(date).toHaveAttribute('datetime', proposed);
  await expect(proposedStatus).toBeVisible();
  await expect(updatedCard).not.toContainText('View Meetup');
  const [dateBox, statusBox] = await Promise.all([date, proposedStatus].map(boundingBox));
  expect(statusBox.y).toBeCloseTo(dateBox.y, 0);
  expect(statusBox.x).toBeGreaterThanOrEqual(dateBox.x + dateBox.width);
  const fontSize = (element: Element) => parseFloat(getComputedStyle(element).fontSize);
  const messageFontSize = await date.evaluate(node => parseFloat(getComputedStyle(node.closest('.chat-message')!).fontSize));
  expect(await date.evaluate(fontSize)).toBeCloseTo(messageFontSize * 0.875, 2);
  expect(await proposedStatus.evaluate(fontSize)).toBeCloseTo(messageFontSize * 0.875, 2);
  await source.goto(meetupUrl);
  await shareToCrew();
  await expect(updatedCard).toHaveCount(2);
  await expect(updatedCard.last().getByText('Proposed', { exact: true })).toBeVisible();
  await expect(updatedCard.last()).toHaveAttribute('href', `/meetups/${id}`);
  await expect(await context.request.post(`${origin}/api/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await expect(updatedCard.first().getByText('Confirmed', { exact: true })).toBeVisible();
  await expect(updatedCard.last().getByText('Confirmed', { exact: true })).toBeVisible();
  await source.goto(meetupUrl);
  await expect(meetupAddress).toHaveAttribute('href', `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressOnly)}`);
  await expect(meetupAddress).toHaveAttribute('target', '_blank');
  await expect(meetupAddress).toHaveAttribute('rel', 'noopener noreferrer');
  const admin: { id: number } = await (await context.request.get(`${origin}/api/me`)).json();
  await using phone = await appBrowser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 700 },
    storageState: await peer.storageState() });
  await phone.goto(meetupUrl);
  await openMeetupMenu(phone);
  const shareBounds = await boundingBox(shareButton(phone));
  expect(shareBounds.x).toBeGreaterThanOrEqual(0);
  expect(shareBounds.x + shareBounds.width).toBeLessThanOrEqual(320);
  const dm = `/chat/dm/${admin.id}`;
  const dmApi = `${origin}/api${dm}/messages`;
  const accepted = Promise.withResolvers<void>();
  const dropResponse = Promise.withResolvers<void>();
  const attemptIds: string[] = [];
  await phone.route(dmApi, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const { clientId, ...body } = route.request().postDataJSON();
    expect(body).toEqual({ meetupId: id });
    expect(route.request().headers()['x-chat-member-id']).toBe(String(peerId));
    attemptIds.push(clientId);
    if (attemptIds.length > 1) return route.continue();
    await expect(await route.fetch()).toBeOK();
    accepted.resolve();
    await dropResponse.promise;
    await route.abort('failed');
  });
  await shareButton(phone).tap();
  await destination(phone).selectOption({ label: username });
  const share = shareDialog(phone).getByRole('button', { name: 'Share', exact: true });
  try {
    await share.tap();
    await accepted.promise;
    await expect(destination(phone)).toBeDisabled();
    await expect(shareDialog(phone).getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await phone.keyboard.press('Escape');
    await expect(shareDialog(phone)).toBeVisible();
  } finally {
    dropResponse.resolve();
  }
  await expect(shareDialog(phone).getByRole('alert')).toBeVisible();
  await expect(destination(phone)).toHaveValue(String(admin.id));
  await share.tap();
  await expect(phone).toHaveURL(`${origin}${dm}`);
  expect(attemptIds).toHaveLength(2);
  expect(attemptIds[0]).toBeTruthy();
  expect(attemptIds[1]).toBe(attemptIds[0]);
  const privateCard = phone.getByRole('log').getByRole('link', { name: 'Sunday Coffee', exact: true });
  await expect(privateCard).toHaveCount(1);
  await expect(privateCard.getByText('Confirmed', { exact: true })).toBeVisible();
  const addressLine = privateCard.getByText(addressOnly, { exact: true });
  await expect(addressLine).toBeVisible();
  expect(await addressLine.evaluate(element => element.scrollWidth)).toBe(await addressLine.evaluate(element => element.clientWidth));
  await expect(privateCard).toHaveAttribute('href', `/meetups/${id}`);
  await expect(phone.getByRole('button', { name: 'Share Meetup' })).toHaveCount(0);
  await expect(await context.request.delete(`${origin}/api/meetups/${id}`)).toBeOK();
  await expect(history.getByText('Meetup unavailable', { exact: true })).toHaveCount(2);
  await expect(phone.getByRole('log').getByText('Meetup unavailable', { exact: true })).toHaveCount(1);
  await expect(history.getByRole('link', { name: 'Sunday Coffee', exact: true })).toHaveCount(0);
  const { createdAt }: { createdAt: number } = await linkMessage.json();
  const nextDay = await page.evaluate(timestamp => {
    const date = new Date(timestamp);
    date.setDate(date.getDate() + 1);
    return date.setHours(12, 0, 0, 0);
  }, createdAt);
  await page.clock.setFixedTime(nextDay);
  await page.reload();
  await expect(history.getByRole('separator', { name: 'Yesterday' })).toBeVisible();
});

app('chat lets members set, change, and clear RSVP on shared meetups', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  const date = '2099-01-03';
  const start = `${date}T18:00:00.000Z`;
  const title = 'Coffee in chat';
  await expect(await context.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 320, height: 700 } });
  await createViewer(context, peer, origin, 'chat-rsvp-peer');
  const created = await context.request.post(`${api}/meetups`, {
    data: { title, startDate: date, endDate: date, durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id }: { id: number } = await created.json();
  await expect(await context.request.put(`${api}/me/availability`, { data: {
    windows: [{ start, end: `${date}T19:00:00.000Z` }], weekly: [],
  } })).toBeOK();
  await expect(await context.request.post(`${api}/meetups/${id}/proposal`, {
    data: { start, proposalVersion: 0 },
  })).toBeOK();
  for (const clientId of ['coffee-first', 'coffee-second']) {
    await expect(await context.request.post(`${api}/chat/crew/messages`, { data: { meetupId: id, clientId } })).toBeOK();
  }

  await page.goto(`${origin}/chat`);
  const organizerCards = page.getByRole('log').getByRole('link', { name: title, exact: true });
  await expect(organizerCards).toHaveCount(2);
  const totals = page.getByRole('group', { name: `Reply to ${title}` });
  const expectTotals = async (yes: number, maybe: number, no: number) => {
    await expect(totals).toHaveCount(2);
    for (const group of [totals.first(), totals.last()]) {
      for (const [name, count] of [['Yes', yes], ['Maybe', maybe], ['No', no]] as const) {
        await expect(group.getByRole('button', { name, exact: true })).toHaveAccessibleDescription(`${count} RSVPs`);
      }
    }
  };
  await expectTotals(1, 0, 0);
  const ownerYes = totals.first().getByRole('button', { name: 'Yes', exact: true });
  await expect(ownerYes).toHaveAttribute('aria-pressed', 'true');
  await totals.first().getByRole('button', { name: 'Maybe', exact: true }).click();
  await expectTotals(0, 1, 0);
  await ownerYes.click();
  await expectTotals(1, 0, 0);
  const totalCells = totals.last().getByRole('button');
  const [yesTotal, maybeTotal, noTotal] = await Promise.all([0, 1, 2].map(index => boundingBox(totalCells.nth(index))));
  const organizerCardBounds = await boundingBox(organizerCards.last());
  expect(yesTotal.x).toBeCloseTo(organizerCardBounds.x, 0);
  expect(noTotal.x + noTotal.width).toBeCloseTo(organizerCardBounds.x + organizerCardBounds.width, 0);
  expect(maybeTotal.width).toBeCloseTo(yesTotal.width, 0);
  expect(noTotal.width).toBeCloseTo(yesTotal.width, 0);
  expect(maybeTotal.y).toBeCloseTo(yesTotal.y, 0);
  expect(noTotal.y).toBeCloseTo(yesTotal.y, 0);
  expect(parseFloat(await totalCells.first().evaluate(node => getComputedStyle(node).height))).toBeCloseTo(36, 1);
  await expectBalancedFooter(totals.last());

  const member = await peer.newPage();
  await member.goto(`${origin}/chat`);
  const history = member.getByRole('log');
  const cards = history.getByRole('link', { name: title, exact: true });
  const replies = history.getByRole('group', { name: `Reply to ${title}` });
  await expect(cards).toHaveCount(2);
  await expect(replies).toHaveCount(2);
  await expect(cards.first()).toHaveAttribute('href', `/meetups/${id}`);
  await expect(cards.first().getByRole('button')).toHaveCount(0);

  const choices = ['Yes', 'Maybe', 'No'];
  const option = (share: number, label: string) => replies.nth(share).getByRole('button', { name: label, exact: true });
  const cardLinkBounds = await boundingBox(cards.last());
  const buttonBounds = [];
  for (const label of choices) {
    const button = option(1, label);
    await expect(button).toHaveText(`${label} ${label === 'Yes' ? '1' : '0'}`);
    await expect(button.getByText(label, { exact: true })).toBeVisible();
    const bounds = await boundingBox(button);
    expect(bounds.y).toBeGreaterThanOrEqual(cardLinkBounds.y + cardLinkBounds.height);
    buttonBounds.push(bounds);
  }
  const [yes, maybe, no] = buttonBounds;
  expect(yes.x).toBeCloseTo(cardLinkBounds.x, 0);
  expect(no.x + no.width).toBeCloseTo(cardLinkBounds.x + cardLinkBounds.width, 0);
  expect(maybe.width).toBeCloseTo(yes.width, 0);
  expect(no.width).toBeCloseTo(yes.width, 0);
  expect(maybe.y).toBeCloseTo(yes.y, 0);
  expect(no.y).toBeCloseTo(yes.y, 0);
  expect(yes.height).toBe(36);
  // A finger gets more than the drawn button.
  expect(await option(1, 'Yes').evaluate(node => {
    const { top, bottom, height } = getComputedStyle(node, '::after');
    return { overlaps: parseFloat(top) < 0 && parseFloat(bottom) < 0, tall: parseFloat(height) >= 44 };
  })).toEqual({ overlaps: true, tall: true });
  await expectBalancedFooter(replies.last());
  const expectMemberTotals = async (yes: number, maybe: number, no: number) => {
    for (const share of [0, 1]) {
      for (const [index, count] of [yes, maybe, no].entries()) {
        await expect(option(share, choices[index])).toHaveText(`${choices[index]} ${count}`);
        await expect(option(share, choices[index])).toHaveAccessibleDescription(`${count} RSVPs`);
      }
    }
  };
  const expectReply = async (selected: string | null) => {
    for (const label of choices) {
      for (const share of [0, 1]) {
        await expect(option(share, label)).toHaveAttribute('aria-pressed', String(label === selected));
      }
    }
    await expect(member).toHaveURL(`${origin}/chat`);
  };
  await expectReply(null);
  await expectMemberTotals(1, 0, 0);
  await using otherMember = await appBrowser.newContext();
  await createViewer(context, otherMember, origin, 'chat-rsvp-other');
  for (const answer of ['no', null]) {
    await expect(await otherMember.request.post(`${api}/meetups/${id}/rsvp`, {
      data: { answer, proposalVersion: 1 },
    })).toBeOK();
    await expectMemberTotals(1, 0, answer === 'no' ? 1 : 0);
    await expectReply(null);
  }
  await option(0, 'Yes').click();
  await expectReply('Yes');
  await expectBalancedFooter(replies.first());
  await expectTotals(2, 0, 0);
  await expectMemberTotals(2, 0, 0);
  const toast = member.locator('.save-toast');
  await expect(toast.getByRole('status')).toHaveText('You’re going.');
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();

  await using details = await peer.newPage();
  await details.goto(`${origin}/meetups/${id}`);
  const detailYes = details.getByRole('button', { name: 'Yes', exact: true });
  await expect(detailYes).toHaveAttribute('aria-pressed', 'true');
  await expect(detailYes).toHaveText('Yes');
  await expect(option(0, 'Yes')).toHaveCSS('background-color', 'rgba(143, 215, 163, 0.14)');
  await expect(option(0, 'Yes')).toHaveCSS('color', 'rgb(143, 215, 163)');
  await expect(option(0, 'No')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(option(0, 'Yes')).toHaveCSS('box-shadow', 'none');

  const conflict = 'The proposed time changed. Refresh and try again.';
  const { promise: holdReply, resolve: releaseReply } = Promise.withResolvers<void>();
  await member.route(`${api}/meetups/${id}/rsvp`, async route => {
    await holdReply;
    await route.fulfill({ status: 409, json: { message: conflict } });
  }, { times: 1 });
  try {
    const pendingNo = option(1, 'No');
    await pendingNo.click();
    await expect(pendingNo.locator('.pending-spinner')).toBeVisible();
    await expect(pendingNo).toHaveText('No 0');
    const pendingBounds = await boundingBox(pendingNo);
    expect(pendingBounds.width).toBeCloseTo(no.width, 0);
    expect(pendingBounds.height).toBe(no.height);
    await expect(replies.first()).toHaveAttribute('aria-busy', 'true');
    await expect(option(0, 'Maybe')).toBeDisabled();
    const refreshed = member.waitForResponse(`${api}/meetups`, { timeout: 5000 });
    releaseReply();
    expect((await refreshed).ok()).toBe(true);
  } finally {
    releaseReply();
  }
  await expect(history.getByText(conflict, { exact: true })).toBeVisible();
  await expectReply('Yes');
  await expect(toast).toHaveCount(0);

  await option(1, 'Maybe').click();
  await expectReply('Maybe');
  await expectTotals(1, 1, 0);
  await expectMemberTotals(1, 1, 0);
  await expect(toast.getByRole('status')).toHaveText('You might go.');
  await option(0, 'No').click();
  await expectReply('No');
  await expectTotals(1, 0, 1);
  await expectMemberTotals(1, 0, 1);
  await expect(toast.getByRole('status')).toHaveText('You’re not going.');
  await option(1, 'No').click();
  await expectReply(null);
  await expectTotals(1, 0, 0);
  await expectMemberTotals(1, 0, 0);
  await expect(toast.getByRole('status')).toHaveText('Reply cleared.');
  await expect(history.getByText('Reply cleared.', { exact: true })).toHaveCount(0);

  await expect(await context.request.post(`${api}/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await expect(cards.last()).toContainText('Confirmed');
  await expectReply(null);
  await expectTotals(1, 0, 0);
  await option(0, 'Maybe').click();
  await expectReply('Maybe');
  await expectTotals(1, 1, 0);
  await expectMemberTotals(1, 1, 0);
  await details.getByRole('button', { name: 'No', exact: true }).click();
  await expectMemberTotals(1, 0, 1);
  await expectReply('No');
  await details.getByRole('button', { name: 'Maybe', exact: true }).click();
  await expectMemberTotals(1, 1, 0);
  await expectReply('Maybe');
  await cards.last().click();
  await expect(member).toHaveURL(`${origin}/meetups/${id}`);
  const confirmedReply = member.getByRole('group', { name: 'Can you make it?' });
  const maybeReply = confirmedReply.getByRole('button', { name: 'Maybe', exact: true });
  await expect(maybeReply).toHaveAttribute('aria-pressed', 'true');
  await maybeReply.click();
  await expect(maybeReply).toHaveAttribute('aria-pressed', 'false');
  await expectTotals(1, 0, 0);

  const startTime = Date.parse(start);
  await member.clock.install({ time: new Date(startTime - 60_000) });
  await member.clock.pauseAt(new Date(startTime - 1000));
  await member.reload();
  await details.goto(`${origin}/chat`);
  const confirmedChatReply = details.getByRole('group', { name: `Reply to ${title}` });
  await expect(confirmedReply).toBeVisible();
  await expect(confirmedChatReply).toHaveCount(2);
  await member.clock.runFor(999);
  await expect(confirmedReply).toBeVisible();
  await expect(confirmedChatReply).toHaveCount(2);
  await member.clock.runFor(1);
  await expect(confirmedReply).toHaveCount(0);
  await expect(confirmedChatReply).toHaveCount(0);
  await page.clock.setFixedTime(new Date(startTime));
  await page.reload();
  const readOnlyTotals = page.getByRole('group', { name: `RSVP totals for ${title}` });
  await expect(readOnlyTotals).toHaveCount(2);
  await expect(readOnlyTotals.first().getByRole('listitem').filter({ hasText: 'Yes: 1' })).toBeVisible();
  // The "is attending" notice links to the meetup by the same name, so look inside the cards.
  const pastCard = details.getByRole('log').locator('.chat-meetup-card').getByRole('link', { name: title, exact: true }).last().locator('..');
  await expect(pastCard).toHaveCSS('padding-bottom', '12px');
  await member.clock.runFor(60 * 60_000 - 1);
  await expect(pastCard.getByText('Confirmed', { exact: true })).toBeVisible();
  await member.clock.runFor(1);
  await expect(pastCard.getByText('Completed', { exact: true })).toBeVisible();
});

withApp('chat keeps messages unread while a modal covers the timeline', async ({ app, page, context, appBrowser: browser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await browser.newContext();
  await createViewer(context, peer, origin, 'chat-modal-peer');
  await page.clock.install();
  await page.goto(`${origin}/chat`);
  await page.bringToFront();
  const prompt = page.getByRole('dialog', { name: 'Stay in touch' });
  await expect(prompt).toBeVisible();

  const body = 'Unread behind the notification prompt';
  const sent = await peer.request.post(`${origin}/api/chat/crew/messages`, {
    data: { body, clientId: 'obscured' },
  });
  await expect(sent).toBeOK();
  const { id }: { id: number } = await sent.json();
  const readState = async () => (await (await context.request.get(`${origin}/api/chat/crew/read`)).json()).firstUnreadId;
  await expect(page.locator('.chat-history').getByText(body)).toBeVisible();
  await page.clock.runFor(400);
  // A barrier acknowledges any cursor writes the prior animation frames started.
  await page.evaluate(async () => { await fetch('/api/chat/conversations'); });
  expect(await readState()).toBe(id);
  await prompt.getByRole('button', { name: 'Not now' }).click();
  await expect(prompt).toBeHidden();
  await expect.poll(readState).toBeNull();
});

app('message actions preserve a draft and reconcile older messages after reconnect', async ({ app, page, context, appBrowser: browser }) => {
  const { origin } = app;
  const member = await browser.newContext();
  try {
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(context, member, origin, 'chat-actions-member', 'Sam');
    const path = `${origin}/api/chat/crew/messages`;
    const first = await member.request.post(path, { data: { body: 'Original message', clientId: 'original' } });
    await expect(first).toBeOK();
    const { id, createdAt } = await first.json();
    for (let index = 0; index < 50; index++) {
      await expect(await context.request.post(path, {
        data: { body: `Newer message ${index}`, clientId: `newer-${index}` },
      })).toBeOK();
    }
    const memberPage = await member.newPage();
    await memberPage.goto(`${origin}/chat`);
    await page.goto(`${origin}/chat`);
    await expect(page.getByText('Original message', { exact: true })).toBeVisible();
    await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);
    const row = memberPage.locator(`[data-message-id="${id}"]`);
    const draft = memberPage.getByRole('textbox', { name: 'Message', exact: true });
    await draft.fill('Unsent draft');
    const actions = row.getByRole('button', { name: 'Message actions' });
    const startEditing = async () => {
      await expect(row).toBeVisible();
      await expectChatConnected(memberPage);
      await actions.focus({ timeout: 5000 });
      await memberPage.keyboard.press('Enter');
      await memberPage.getByRole('dialog', { name: 'Message Actions' }).getByRole('button', { name: 'Edit', exact: true }).click();
    };
    await startEditing();
    const editor = row.getByRole('textbox', { name: 'Edit message' });
    await expect(editor).toBeFocused();
    await editor.fill('Discard this edit');
    await member.setOffline(true);
    await expect(memberPage.getByText('Reconnecting to chat…')).toBeVisible();
    await expect(editor).toHaveCount(0);
    await expect(await context.request.put(`${path}/${id}/reactions/${encodeURIComponent('🎉')}`)).toBeOK();
    await member.setOffline(false);
    await expect(editor).toHaveValue('Discard this edit');
    await expect(draft).toHaveText('Unsent draft');
    await expect(row.getByRole('button', { name: 'Celebrate, 1 reaction' })).toHaveAttribute('aria-pressed', 'false');
    await row.getByRole('button', { name: 'Cancel' }).click();
    await expect(actions).toBeFocused();
    await startEditing();
    await editor.fill('Edited message');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect(row.getByRole('textbox')).toHaveCount(0);
    await expect(memberPage.getByText('Edited message', { exact: true })).toBeVisible();
    await expect(memberPage.getByText(/ · Edited$/)).toBeVisible();
    await expect(row.locator('time')).toHaveAttribute('datetime', new Date(createdAt).toISOString());
    await expect(row.locator('time')).toHaveAttribute('title', /^Sent .+\. Edited .+/);
    await expect(draft).toHaveText('Unsent draft');
    await expectMessageActions(memberPage, memberPage.getByRole('listitem').filter({ hasText: 'Newer message 49' }),
      ['Reply', 'Copy link', 'Report']);

    const moderated = page.getByRole('listitem').filter({ hasText: 'Edited message' });
    await expect(moderated.getByText(/ · Edited$/)).toBeVisible();
    await expectMessageActions(page, moderated, ['Reply', 'Copy link', 'Report', 'Delete']);
    await chooseMessageAction(page, moderated, 'Delete');
    const dialog = page.getByRole('alertdialog', { name: 'Delete message?' });
    await expect(dialog.getByText('Edited message', { exact: true })).toBeVisible();
    const reason = dialog.getByRole('combobox', { name: 'Reason' });
    await reason.selectOption('abuse');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(moderated.getByRole('button', { name: 'Message actions' })).toBeFocused();

    await startEditing();
    await editor.fill('Editing a message that will be deleted');
    await member.setOffline(true);
    await expect(memberPage.getByText('Reconnecting to chat…')).toBeVisible();
    await chooseMessageAction(page, moderated, 'Delete');
    await expect(reason).toHaveValue('other');
    await reason.selectOption('abuse');
    await dialog.getByRole('button', { name: 'Delete message' }).click();
    await member.setOffline(false);
    const removed = memberPage.getByRole('listitem').filter({ hasText: 'Message Deleted' });
    await expect(removed.locator('.chat-message-heading')).toHaveText('Sam');
    await expect(removed.getByText(/ · Deleted by .+$/)).toBeVisible();
    await expect(editor).toHaveCount(0);
    await expect(removed.getByRole('button')).toHaveCount(0);
    const history = memberPage.getByRole('log');
    await expect(history.getByRole('listitem')).toHaveCount(52);
    await expect(history.getByText('Sam joined the crew.', { exact: true })).toHaveCount(1);
    await expect(draft).toHaveText('Unsent draft');
    const response = await context.request.get(`${path}?from=${id}`);
    await expect(response).toBeOK();
    expect((await response.json())[0].body).toBe('');
    await page.goto(`${origin}/admin/activity`);
    const removal = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Crew Chat message removed' }) });
    await expect(removal).toContainText('Abuse');
  } finally {
    await member.close();
  }
});

app('chat message links page through history without marking the transient viewport read', async ({ app, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const reader = await appBrowser.newContext();
  const newReader = await appBrowser.newContext();
  await createViewer(context, reader, origin, 'message-link-reader');
  await createViewer(context, newReader, origin, 'message-link-new-reader');
  const path = `${origin}/api/chat/crew/messages`;
  const post = async (body: string, clientId: string) => {
    const response = await context.request.post(path, { data: { body, clientId } });
    await expect(response).toBeOK();
    return (await response.json() as { id: number }).id;
  };
  const original = await post('Old linked message', 'linked-original');
  const adjacent = await post('Next linked message', 'linked-adjacent');
  let readThrough = adjacent;
  for (let i = 0; i < 53; i++) readThrough = await post(`History ${i}`, `linked-history-${i}`);
  const unreadId = await post('First unread', 'linked-unread');
  const newest = await post(`[Jump to the next message](${origin}/chat?message=${adjacent})`, 'linked-nav');
  const readPath = `${origin}/api/chat/crew/read`;
  await expect(await reader.request.put(readPath, { data: { messageId: readThrough } })).toBeOK();

  const fresh = await newReader.newPage();
  await fresh.goto(`${origin}/chat?message=${newest}`);
  await expect(fresh.locator(`[data-message-id="${newest}"]`)).toBeFocused();
  await fresh.close();

  const viewer = await reader.newPage();
  const { promise: releasePage, resolve: release } = Promise.withResolvers<void>();
  const { promise: olderRequested, resolve: requested } = Promise.withResolvers<void>();
  await viewer.route(`${path}?before=*`, async route => {
    if (new URL(route.request().url()).searchParams.get('before') !== String(unreadId)) {
      requested();
      await releasePage;
    }
    await route.continue();
  });
  try {
    await viewer.goto(`${origin}/chat?message=${original}`);
    await expect(viewer.getByText('Finding linked message…')).toBeVisible();
    await olderRequested;
    // Let the ordinary 100 ms viewport read debounce run while the older page is held.
    await viewer.waitForTimeout(250);
    expect((await (await reader.request.get(readPath)).json()).firstUnreadId).toBe(unreadId);
  } finally {
    release();
  }
  const oldRow = viewer.locator(`[data-message-id="${original}"]`);
  await expect(oldRow).toBeFocused();
  await expect(oldRow).toBeInViewport();
  await expect(oldRow).toHaveClass(/chat-message-highlighted/);
  const editor = viewer.getByRole('textbox', { name: 'Message', exact: true });
  await editor.fill('Draft stays here');
  await viewer.getByRole('button', { name: 'Jump to bottom' }).click();
  await viewer.getByRole('link', { name: 'Jump to the next message' }).click();
  await expect(viewer).toHaveURL(`${origin}/chat?message=${adjacent}`);
  await expect(viewer.locator(`[data-message-id="${adjacent}"]`)).toBeFocused();
  await expect(editor).toHaveText('Draft stays here');
  await editor.focus();
  const sent = await post('Another arrival', 'linked-arrival');
  await expect(viewer.locator(`[data-message-id="${sent}"]`)).toHaveCount(1);
  await expect(editor).toBeFocused();

  await viewer.goto(`${origin}/chat?message=${newest}`);
  const newestRow = viewer.locator(`[data-message-id="${newest}"]`);
  await expect(newestRow).toBeFocused();
  const { promise: releaseAbandonedPage, resolve: releaseAbandoned } = Promise.withResolvers<void>();
  const { promise: abandonedRequest, resolve: requestedAbandoned } = Promise.withResolvers<void>();
  await viewer.route(`${path}?before=*`, async route => {
    requestedAbandoned();
    await releaseAbandonedPage;
    await route.continue();
  }, { times: 1 });
  try {
    await newestRow.getByRole('link', { name: 'Jump to the next message' }).click();
    await expect(viewer.getByText('Finding linked message…')).toBeVisible();
    await abandonedRequest;
    await viewer.goBack();
    await expect(newestRow).toBeFocused();
    await expect(viewer.getByText('Finding linked message…')).toHaveCount(0);
  } finally {
    releaseAbandoned();
  }

  await expect(await context.request.delete(`${path}/${original}`)).toBeOK();
  for (const route of [
    '/chat?message=9007199254740992', '/chat?message=', '/chat?message=9007199254740991',
    `/chat?message=${original}`, `/chat/announcements?message=${adjacent}`,
  ]) {
    await viewer.goto(origin + route);
    await expect(viewer.getByText('Linked message is unavailable.')).toBeVisible();
    await expect(viewer.getByText('Finding linked message…')).toHaveCount(0);
  }
  await viewer.goto(`${origin}/chat?message=0`);
  await expect(editor).toBeEditable();
});

app('message links retry after a temporary history failure', async ({ app, page, context }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const path = `${origin}/api/chat/crew/messages`;
  const response = await context.request.post(path, {
    data: { body: 'Retry linked message', clientId: 'retry-linked-message' },
  });
  await expect(response).toBeOK();
  const { id } = await response.json() as { id: number };
  for (let i = 0; i < 51; i++) {
    await expect(await context.request.post(path, {
      data: { body: `History ${i}`, clientId: `retry-history-${i}` },
    })).toBeOK();
  }
  // Leave the socket handshake pending so only the user-triggered retry can reload history.
  await page.route('**/api/chat/socket.io/?*', () => {});
  const syncFailure = 'Temporary history failure';
  const olderFailure = 'Temporary older page failure';
  const linkFailure = 'Linked message is unavailable.';
  let failure: 'sync' | 'older' | null = null;
  await page.route(`${origin}/api/chat/crew/read`, route => failure === 'sync' && route.request().method() === 'GET'
    ? route.fulfill({ status: 503, json: { message: syncFailure } })
    : route.continue());
  await page.route(`${path}?before=*`, route => failure === 'older'
    ? route.fulfill({ status: 503, json: { message: olderFailure } })
    : route.continue());
  for (const [endpoint, buttonError] of [['sync', syncFailure], ['sync', linkFailure], ['older', linkFailure]] as const) {
    await test.step(`Retry a ${endpoint} failure from "${buttonError}"`, async () => {
      failure = endpoint;
      await page.goto(`${origin}/chat?message=${id}`);
      await expect(page.getByText(endpoint === 'sync' ? syncFailure : olderFailure)).toBeVisible();
      await expect(page.getByText(linkFailure)).toBeVisible();
      failure = null;
      const panel = page.getByRole('alert').filter({ hasText: buttonError }).locator('..');
      await panel.getByRole('button', { name: 'Try again', exact: true }).click({ timeout: 5000 });
      await expect(page.locator(`[data-message-id="${id}"]`)).toBeFocused();
      await expect(page.getByText(linkFailure)).toHaveCount(0);
    });
  }
});

app('message links restore focus after the first socket history revision', async ({ app, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const reader = await appBrowser.newContext();
  await createViewer(context, reader, origin, 'late-history-revision');
  const path = `${origin}/api/chat/crew/messages`;
  const post = async (body: string, clientId: string) => {
    const response = await context.request.post(path, { data: { body, clientId } });
    await expect(response).toBeOK();
    return (await response.json() as { id: number }).id;
  };
  const id = await post('Old message linked before socket connection', 'late-revision-target');
  let readThrough = id;
  for (let i = 0; i < 51; i++) readThrough = await post(`History ${i}`, `late-revision-${i}`);
  const unread = await post('Unread after linked message', 'late-revision-unread');
  const readPath = `${origin}/api/chat/crew/read`;
  await expect(await reader.request.put(readPath, { data: { messageId: readThrough } })).toBeOK();

  const viewer = await reader.newPage();
  const { promise: handshake, resolve: holdHandshake } = Promise.withResolvers<Route>();
  await viewer.route('**/api/chat/socket.io/?*', holdHandshake, { times: 1 });
  await viewer.goto(`${origin}/chat?message=${id}`);
  const row = viewer.locator(`[data-message-id="${id}"]`);
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();

  const { promise: olderPage, resolve: holdOlderPage } = Promise.withResolvers<Route>();
  await viewer.route(url => url.pathname === '/api/chat/crew/messages' &&
    url.searchParams.has('before') && url.searchParams.get('before') !== String(unread), holdOlderPage, { times: 1 });
  await (await handshake).continue();
  await expect(row).toHaveCount(0);
  await expect(viewer.getByText('Finding linked message…')).toBeVisible();
  await viewer.locator(`[data-message-id="${unread}"]`).scrollIntoViewIfNeeded({ timeout: 5000 });
  // Let the viewport read debounce run while the second linked lookup is pending.
  await viewer.waitForTimeout(250);
  expect((await (await reader.request.get(readPath)).json()).firstUnreadId).toBe(unread);
  await (await olderPage).continue();
  await expect(row).toBeFocused();
  await expect(row).toBeInViewport();
  await expect(viewer.getByText('Finding linked message…')).toHaveCount(0);
});

app('copied private message links open for both participants', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const peer = await appBrowser.newContext();
  const outsider = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'private-link-peer', 'Private Link Peer');
  await createViewer(context, outsider, origin, 'private-link-outsider');
  const { id: peerId } = await (await peer.request.get(`${origin}/api/me`)).json() as { id: number };
  const thread = `${origin}/chat/dm/${peerId}`;
  const sent = await context.request.post(`${origin}/api/chat/dm/${peerId}/messages`, {
    data: { body: 'Private message with a link', clientId: 'private-link' },
  });
  await expect(sent).toBeOK();
  const { id } = await sent.json() as { id: number };
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await page.goto(thread);
  const row = (tab: Page) => tab.locator(`[data-message-id="${id}"]`);
  const actions = page.getByRole('dialog', { name: 'Message Actions' });
  const openActions = async () => {
    await row(page).hover();
    await row(page).getByRole('button', { name: 'Message actions' }).click();
  };
  await openActions();
  await actions.getByRole('button', { name: 'Copy link' }).click({ timeout: 3000 });
  await expect(page.getByRole('status').filter({ hasText: 'Link copied.' })).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toBe(`${thread}?message=${id}`);
  await page.goto(link);
  await expect(row(page)).toBeFocused();
  const peerPage = await peer.newPage();
  await peer.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  await peerPage.goto(link);
  await expect(row(peerPage)).toBeFocused();
  await row(peerPage).getByRole('button', { name: 'Message actions' }).click();
  await peerPage.getByRole('button', { name: 'Copy link' }).click();
  await expect(peerPage.getByRole('status').filter({ hasText: 'Link copied.' })).toBeVisible();
  expect(await peerPage.evaluate(() => navigator.clipboard.readText())).toBe(link);
  const outsiderPage = await outsider.newPage();
  await outsiderPage.goto(link);
  await expect(outsiderPage.getByText('Linked message is unavailable.')).toBeVisible();
  await expect(row(outsiderPage)).toHaveCount(0);

  await page.bringToFront();
  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
  });
  await openActions();
  await actions.getByRole('button', { name: 'Copy link' }).click();
  await expect(actions.getByRole('alert')).toHaveText('Could not copy the message link.');
});

app('quoted replies keep their draft and follow older messages through edits and deletion', async ({ app, page, context, appBrowser: browser }) => {
  const { origin } = app;
  const peer = await browser.newContext();
  try {
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(context, peer, origin, 'chat-reply-peer', 'Sam');
    const path = `${origin}/api/chat/crew/messages`;
    const post = (body: string, clientId: string, replyToId?: number, photo?: string) =>
      context.request.post(path, { data: { body, clientId, replyToId, photo } });
    const photo = await page.evaluate(() => document.createElement('canvas').toDataURL('image/jpeg').split(',')[1]);
    const original = await post('Old original', 'old', undefined, photo);
    await expect(original).toBeOK();
    const { id } = await original.json();
    for (let index = 0; index < 50; index++) {
      await expect(await post(`Filler ${index}`, `filler-${index}`)).toBeOK();
    }
    await expect(await post('An existing reply', 'existing-reply', id)).toBeOK();
    const previous = await post('Reply to this message', 'recent');
    await expect(previous).toBeOK();
    const { id: recentId } = await previous.json();
    await expect(await peer.request.put(`${origin}/api/chat/crew/read`, { data: { messageId: recentId } })).toBeOK();

    const viewer = await peer.newPage();
    await viewer.goto(`${origin}/chat`);
    const log = viewer.getByRole('log');
    const recentRow = log.getByRole('listitem').filter({ hasText: 'Reply to this message' });
    const composer = viewer.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('A new reply');
    await recentRow.hover();
    const replyAction = recentRow.getByRole('button', { name: 'Reply to message', exact: true });
    await replyAction.click({ timeout: 3000 });
    await expect(composer).toBeFocused();
    await expect(viewer.getByText(`Replying to ${username}`, { exact: true })).toBeVisible();
    await viewer.getByRole('button', { name: 'Cancel reply' }).click();
    await expect(viewer.getByText(`Replying to ${username}`, { exact: true })).toHaveCount(0);
    await expect(composer).toHaveText('A new reply');
    await recentRow.hover();
    await replyAction.click();

    const failPost = (route: Route) => route.request().method() === 'POST'
      ? route.fulfill({ status: 503, json: { message: 'Try again shortly.' } })
      : route.continue();
    await viewer.route(path, failPost);
    await composer.press('Enter');
    await expect(viewer.getByText('Try again shortly.')).toBeVisible();
    await expect(composer).toHaveText('A new reply');
    await expect(viewer.getByText(`Replying to ${username}`, { exact: true })).toBeVisible();
    await viewer.unroute(path, failPost);
    await composer.press('Enter');
    const newRow = log.getByRole('listitem').filter({ hasText: 'A new reply' });
    await expect(composer).toHaveText('');
    await expect(viewer.getByRole('button', { name: 'Cancel reply' })).toHaveCount(0);
    const newQuote = newRow.getByRole('button', { name: `Jump to message from ${username}` });
    await expect(newQuote).toContainText('Reply to this message');
    await expect(await context.request.delete(`${path}/${recentId}`)).toBeOK();
    await expect(newRow.getByText('Message deleted', { exact: true })).toBeVisible();
    await expect(newQuote).toHaveCount(0);
    await expect(newRow).not.toContainText('Reply to this message');

    const existing = log.getByRole('listitem').filter({ hasText: 'An existing reply' });
    const oldQuote = existing.getByRole('button', { name: `Jump to message from ${username}` });
    await expect(viewer.getByText('Reconnecting to chat…')).toHaveCount(0);
    await expect(oldQuote).toContainText('Old original');
    await expect(oldQuote.locator('img')).toHaveJSProperty('naturalWidth', 300);
    const originalRow = log.getByRole('listitem').filter({ has: viewer.locator('p').filter({ hasText: /^Edited old original$/ }) });
    await expect(originalRow).toHaveCount(0);
    await expect(await context.request.patch(`${path}/${id}`, { data: { body: 'Edited old original' } })).toBeOK();
    await expect(oldQuote).toContainText('Edited old original');
    await oldQuote.click();
    await expect(originalRow).toBeFocused();
    await expect(originalRow).toBeInViewport();

    await viewer.reload();
    await expect(oldQuote).toContainText('Edited old original');
    await expect(originalRow).toHaveCount(0);
    await expect(viewer.getByText('Reconnecting to chat…')).toHaveCount(0);
    await peer.setOffline(true);
    await expect(viewer.getByText('Reconnecting to chat…')).toBeVisible();
    await expect(await context.request.delete(`${path}/${id}`)).toBeOK();
    await peer.setOffline(false);
    await expect(existing.getByText('Message deleted', { exact: true })).toBeVisible();
    await expect(existing).not.toContainText('Edited old original');
    await expect(existing.locator('img[src^="/api/chat/photos/"]')).toHaveCount(0);
  } finally {
    await peer.close();
  }
});

app('desktop chat reactions stay live and show who reacted', async ({ app, page, context, appBrowser: browser }) => {
  const { origin } = app;
  const member = await browser.newContext();
  const releaseEdit = Promise.withResolvers<void>();
  const releaseReaction = Promise.withResolvers<void>();
  const releaseFailure = Promise.withResolvers<void>();
  try {
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(context, member, origin, 'desktop-reactions', 'Sam');
    const path = `${origin}/api/chat/crew/messages`;
    const sent = await context.request.post(path, { data: { body: 'React to this', clientId: 'react' } });
    await expect(sent).toBeOK();
    const { id } = await sent.json();
    const peerPage = await member.newPage();
    await Promise.all([page.goto(`${origin}/chat`), peerPage.goto(`${origin}/chat`)]);
    const row = peerPage.getByRole('log').getByRole('listitem').filter({ hasText: 'React to this' });
    const own = page.getByRole('log').getByRole('listitem').filter({ hasText: 'React to this' });
    await expect(peerPage.getByText('Reconnecting to chat…')).toHaveCount(0);
    await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);
    const join = peerPage.getByRole('listitem').filter({ hasText: 'Sam joined the crew.' });
    await expect(join).toBeVisible();
    await expect(join.getByRole('button')).toHaveCount(0);
    await expectMessageActions(peerPage, row, ['Reply', 'Copy link', 'Report']);
    const toolbar = own.locator('.chat-message-desktop-actions');
    expect(await toolbar.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual([
      'Add reaction', 'Reply to message', 'Message actions',
    ]);

    const open = row.getByRole('button', { name: 'Add reaction' });
    await open.focus();
    await peerPage.keyboard.press('Enter');
    const picker = peerPage.getByRole('dialog', { name: 'Add reaction' });
    const options = picker.getByRole('group', { name: 'Choose a reaction' });
    const thumb = options.getByRole('button', { name: 'Thumbs up' });
    await expect(options.getByRole('button')).toHaveText(['👍', '❤️', '😂', '🎉', '😮', '🙏']);
    const [optionBox, emojiBox] = await Promise.all([boundingBox(thumb), boundingBox(thumb.locator('span'))]);
    expect(Math.abs(optionBox.x + optionBox.width / 2 - emojiBox.x - emojiBox.width / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(optionBox.y + optionBox.height / 2 - emojiBox.y - emojiBox.height / 2)).toBeLessThanOrEqual(1);
    await peerPage.route('**/reactions/*', route => route.fulfill({ status: 503, json: { message: 'Reaction unavailable.' } }), { times: 1 });
    await thumb.click();
    await expect(picker.getByRole('alert')).toHaveText('Reaction unavailable.');
    await expect(thumb).toHaveAttribute('aria-pressed', 'false');
    await thumb.click();
    await expect(picker).toHaveCount(0);
    await expect(open).toBeFocused();
    const single = { name: 'Thumbs up, 1 reaction', exact: true };
    await expect(row.getByRole('button', single)).toHaveAttribute('aria-pressed', 'true');
    await expect(own.getByRole('button', single)).toHaveAttribute('aria-pressed', 'false');
    await expect(row.getByText(/ · Edited$/)).toHaveCount(0);
    await own.getByRole('button', single).click();
    const double = { name: 'Thumbs up, 2 reactions', exact: true };
    await expect(row.getByRole('button', double)).toHaveAttribute('aria-pressed', 'true');
    await expect(row.getByRole('button', double)).toHaveAttribute('title', `${username}, Sam`);

    await open.click();
    await picker.getByRole('button', { name: 'View reactions' }).click();
    const names = peerPage.getByRole('dialog', { name: 'Reactions', exact: true });
    await expect(names.getByRole('heading', { name: 'Thumbs up' })).toBeVisible();
    await expect(names.getByRole('list').last().getByRole('listitem')).toHaveText([username, 'Sam']);
    await expect(names.getByRole('button', { name: 'Close' })).toBeFocused();
    await peerPage.keyboard.press('Escape');
    await expect(names).toHaveCount(0);
    await expect(open).toBeFocused();
    await row.getByRole('button', double).click();
    await expect(row.getByRole('button', single)).toHaveAttribute('aria-pressed', 'false');
    await expect(row.getByRole('button', single)).toHaveAttribute('title', username);
    await expect(own.getByRole('button', single)).toHaveAttribute('aria-pressed', 'true');

    const editPath = `${path}/${id}`;
    await page.route(editPath, async route => {
      const response = await route.fetch();
      await releaseEdit.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await chooseMessageAction(page, own, 'Edit');
    const editor = own.getByRole('textbox', { name: 'Edit message' });
    await editor.fill('React to this, edited');
    await own.getByRole('button', { name: 'Save' }).click();
    await expect(row.getByText('React to this, edited', { exact: true })).toBeVisible();
    await row.getByRole('button', single).click();
    await expect(own.getByRole('button', double)).toBeVisible();
    releaseEdit.resolve();
    await expect(editor).toHaveCount(0);
    await expect(own.getByRole('button', double)).toHaveAttribute('aria-pressed', 'true');

    await peerPage.route('**/reactions/*', route => route.fulfill({ status: 503, json: { message: 'Reaction unavailable.' } }), { times: 1 });
    await row.getByRole('button', double).click();
    await expect(picker.getByRole('alert')).toHaveText('Reaction unavailable.');
    await picker.getByRole('button', { name: 'Cancel' }).click();
    await expect(row.getByRole('button', double)).toBeFocused();

    const celebratePath = `${path}/${id}/reactions/${encodeURIComponent('🎉')}`;
    await expect(await context.request.put(celebratePath)).toBeOK();
    const celebrate = row.getByRole('button', { name: 'Celebrate, 1 reaction' });
    await celebrate.focus();
    await expect(await context.request.delete(celebratePath)).toBeOK();
    await expect(celebrate).toHaveCount(0);
    await expect(open).toBeFocused();

    const reactionStarted = Promise.withResolvers<void>();
    await peerPage.route('**/reactions/*', async route => {
      reactionStarted.resolve();
      await releaseReaction.promise;
      await route.continue();
    }, { times: 1 });
    await open.click();
    await picker.getByRole('button', { name: 'Celebrate', exact: true }).click();
    await reactionStarted.promise;
    await picker.getByRole('button', { name: 'Cancel' }).click();
    await open.click();
    releaseReaction.resolve();
    await expect(row.getByRole('button', { name: 'Celebrate, 1 reaction' })).toHaveAttribute('aria-pressed', 'true');
    await expect(picker).toBeVisible();
    await expect(picker.getByRole('button', { name: 'Celebrate', exact: true })).not.toHaveAttribute('aria-disabled', 'true');
    await picker.getByRole('button', { name: 'Cancel' }).click();
    const failureStarted = Promise.withResolvers<void>();
    await peerPage.route('**/reactions/*', async route => {
      failureStarted.resolve();
      await releaseFailure.promise;
      await route.fulfill({ status: 503, json: { message: 'Reaction unavailable.' } });
    }, { times: 1 });
    await row.getByRole('button', double).click();
    await failureStarted.promise;
    const composer = peerPage.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Still typing');
    releaseFailure.resolve();
    await expect(row.getByRole('alert')).toHaveText('Reaction unavailable.');
    await expect(picker).toHaveCount(0);
    await expect(composer).toBeFocused();
  } finally {
    releaseEdit.resolve();
    releaseReaction.resolve();
    releaseFailure.resolve();
    await member.close();
  }
});

app('touch swipes leave DMs alone and a long press opens the message action sheet', async ({ app, appBrowser: browser }) => {
  const phone = { viewport: { width: 320, height: 660 }, hasTouch: true, isMobile: true };
  const mobile = await browser.newContext(phone);
  const moderator = await browser.newContext(phone);
  await mobile.addInitScript(() => { Math.random = () => .6; });
  const { origin } = app;

  async function expectActionRow(sheet: Locator, labels: string[]) {
    const buttons = sheet.locator('.dialog-actions').getByRole('button');
    await expect(buttons).toHaveText(labels);
    const boxes = await Promise.all(labels.map(label => boundingBox(sheet.getByRole('button', { name: label, exact: true }))));
    const first = boxes[0];
    const last = boxes[boxes.length - 1];
    const content = await boundingBox(sheet.locator('.chat-action-sheet-header'));
    expect(first.x).toBeCloseTo(content.x, 0);
    expect(last.x + last.width).toBeCloseTo(content.x + content.width, 0);
    for (let index = 0; index < boxes.length; index++) {
      const box = boxes[index];
      expect(box.y).toBeCloseTo(first.y, 0);
      expect(box.width).toBeCloseTo(first.width, 0);
      expect(box.height).toBeGreaterThanOrEqual(76);
      expect(box.width).toBeGreaterThanOrEqual(44);
      await expect(buttons.nth(index).locator('svg[aria-hidden="true"]')).toBeVisible();
    }
  }

  async function messagePoint(body: Locator) {
    return body.evaluate(body => {
      const message = body.getBoundingClientRect();
      const viewport = body.closest('.chat-history')!.getBoundingClientRect();
      const x = (message.left + message.right) / 2;
      const y = (Math.max(viewport.top, message.top) + Math.min(viewport.bottom, message.bottom)) / 2;
      if (document.elementFromPoint(x, y) !== body) throw new Error('Touch point is outside the message body');
      return { x, y };
    });
  }

  try {
    await expect(await moderator.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(moderator, mobile, origin, 'touch-chat-actions', 'Morgan');
    await expect(await mobile.request.patch(`${origin}/api/me`, { data: { sobrietyDate: '2020-01-01' } })).toBeOK();
    const admin = await (await moderator.request.get(`${origin}/api/me`)).json();
    const member = await (await mobile.request.get(`${origin}/api/me`)).json();
    const path = `${origin}/api/chat/dm/${admin.id}/messages`;
    await expect(await mobile.request.post(path, {
      data: { body: 'A direct message\n' + 'Swipe past this line\n'.repeat(40), clientId: 'direct' },
    })).toBeOK();
    const page = await moderator.newPage();
    await page.goto(`${origin}/chat/dm/${member.id}`);
    const moderatorHistory = page.getByRole('log');
    await expect(moderatorHistory.getByText(/A direct message/)).toBeVisible();
    await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);

    const swipePage = await mobile.newPage();
    await swipePage.goto(`${origin}/chat/dm/${admin.id}`);
    await expect(swipePage.getByText('Reconnecting to chat…')).toHaveCount(0);
    const swipeLog = swipePage.getByRole('log');
    const more = swipeLog.getByRole('button', { name: 'Message actions' });
    expect((await boundingBox(more)).width).toBeLessThanOrEqual(1);
    await swipeLog.focus();
    // Your own message has no name to stop at.
    await swipePage.keyboard.press('Tab');
    await expect(more).toBeFocused();
    expect((await boundingBox(more)).width).toBeGreaterThanOrEqual(44);
    await swipeLog.press('Home');
    const scrollTop = () => swipeLog.evaluate(node => node.scrollTop);
    await expect.poll(scrollTop).toBe(0);
    const swipeSession = await mobile.newCDPSession(swipePage);
    const swipe = await messagePoint(swipeLog.getByText(/A direct message/));
    await swipeSession.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [swipe] });
    await swipeSession.send('Input.dispatchTouchEvent', {
      type: 'touchMove', touchPoints: [{ x: swipe.x, y: swipe.y - 90 }],
    });
    await expect.poll(scrollTop).toBeGreaterThan(0);
    const swipeSheet = swipePage.getByRole('dialog', { name: 'Message Actions' });
    await expect(swipeSheet.waitFor({ state: 'visible', timeout: 650 })).rejects.toThrow(/Timeout 650ms exceeded/);
    await swipeSession.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(swipeSheet).toHaveCount(0);
    await swipePage.close();

    // Use a fresh page so compositor momentum from the swipe cannot affect the hold.
    const touchPage = await mobile.newPage();
    await touchPage.goto(`${origin}/chat/dm/${admin.id}`);
    await expect(touchPage.getByRole('region', { name: 'Add a bio' })).toHaveCount(0);
    await expect(touchPage.getByText('Press and hold a message for actions.')).toBeVisible();
    await expect(touchPage.getByText('Reconnecting to chat…')).toHaveCount(0);
    const log = touchPage.getByRole('log');
    await log.press('Home');
    const initialScroll = () => log.evaluate(node => node.scrollTop);
    await expect.poll(initialScroll).toBe(0);
    const holdSession = await mobile.newCDPSession(touchPage);
    const sheet = touchPage.getByRole('dialog', { name: 'Message Actions' });
    async function holdMessage(session: typeof holdSession, body: Locator, actionSheet: Locator) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [await messagePoint(body)] });
      await expect(actionSheet).toBeVisible();
      await expect(actionSheet.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(actionSheet).toBeVisible();
    }
    const body = log.getByText(/A direct message/);
    await holdMessage(holdSession, body, sheet);
    await expect(sheet.getByText(/A direct message/)).toHaveCount(0);
    await expect(sheet).not.toHaveAttribute('aria-describedby');
    await expectActionRow(sheet, ['Reply', 'Edit', 'Copy link', 'Delete']);
    await expect(sheet.getByRole('button', { name: 'Report', exact: true })).toHaveCount(0);
    const closeSheet = sheet.getByRole('button', { name: 'Close', exact: true });
    const closeBox = await boundingBox(closeSheet);
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    await closeSheet.tap();
    await expect(sheet).toHaveCount(0);
    await expect(log.getByRole('button', { name: 'Message actions' })).toBeFocused();
    await holdMessage(holdSession, body, sheet);
    await touchPage.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(log.getByRole('button', { name: 'Message actions' })).toBeFocused();
    await holdMessage(holdSession, body, sheet);
    const sheetBox = await boundingBox(sheet);
    expect(sheetBox.y + sheetBox.height).toBeCloseTo(660, 0);
    const heart = sheet.getByRole('button', { name: 'Heart', exact: true });
    expect((await boundingBox(heart)).width).toBeGreaterThanOrEqual(44);
    await heart.tap();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Heart, 1 reaction' })).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(initialScroll).toBe(0);
    await expect(touchPage.getByRole('textbox', { name: 'Message', exact: true })).not.toBeFocused();
    const mobileMore = log.getByRole('button', { name: 'Message actions' });
    expect((await boundingBox(mobileMore)).width).toBeLessThanOrEqual(1);
    await holdMessage(holdSession, body, sheet);
    const viewReactions = sheet.getByRole('button', { name: 'View reactions' });
    const emojiRow = sheet.getByRole('group', { name: 'Choose a reaction' });
    await expect(emojiRow.getByRole('button')).toHaveCount(6);
    for (const width of [390, phone.viewport.width]) {
      await touchPage.setViewportSize({ ...phone.viewport, width });
      const row = await boundingBox(emojiRow);
      const view = await boundingBox(viewReactions);
      const options = await Promise.all((await emojiRow.getByRole('button').all()).map(boundingBox));
      const first = options[0];
      const last = options[options.length - 1];
      expect(view.x).toBeCloseTo(row.x, 0);
      expect(view.width).toBeCloseTo(row.width, 0);
      const inset = first.x - row.x;
      expect(inset).toBeGreaterThan(0);
      expect(row.x + row.width - last.x - last.width).toBeCloseTo(inset, 0);
      const gap = options[1].x - first.x - first.width;
      for (let index = 1; index < options.length; index++) {
        const previous = options[index - 1];
        expect(options[index].y).toBeCloseTo(first.y, 0);
        expect(options[index].x - previous.x - previous.width).toBeCloseTo(gap, 0);
      }
    }
    await viewReactions.tap();
    const names = touchPage.getByRole('dialog', { name: 'Reactions', exact: true });
    await expect(names.getByText('Morgan', { exact: true })).toBeVisible();
    await names.getByRole('button', { name: 'Close' }).tap();
    await expect(mobileMore).toBeFocused();
    const chip = log.getByRole('button', { name: 'Heart, 1 reaction' });
    await expect(chip).toHaveAttribute('aria-pressed', 'true');
    const chipBox = await boundingBox(chip);
    expect(chipBox.height).toBeLessThan(32);
    expect(chipBox.width).toBeGreaterThan(chipBox.height);
    await log.press('End');
    await chip.tap();
    await expect(chip).toHaveCount(0);
    await expect.poll(() => log.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(2);
    await log.press('Home');
    await expect.poll(initialScroll).toBe(0);
    await holdMessage(holdSession, body, sheet);
    await sheet.getByRole('button', { name: 'Edit', exact: true }).tap();
    const editor = log.getByRole('textbox', { name: 'Edit message' });
    await expect(editor).toBeFocused();
    const topGap = () => editor.evaluate(input =>
      Math.abs(input.closest('li')!.getBoundingClientRect().top - input.closest('[role=log]')!.getBoundingClientRect().top));
    await expect.poll(topGap).toBeLessThanOrEqual(1);
    const originalHeight = (await boundingBox(log)).height;
    await touchPage.evaluate(() => {
      Object.defineProperty(window.visualViewport, 'height', { value: 420, configurable: true });
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => (await boundingBox(log)).height).toBeLessThan(originalHeight);
    await expect.poll(topGap).toBeLessThanOrEqual(1);
    await expect(editor).toBeInViewport();
    await expect(editor).toBeFocused();
    await touchPage.evaluate(() => {
      Reflect.deleteProperty(window.visualViewport!, 'height');
      window.visualViewport!.dispatchEvent(new Event('resize'));
    });
    await expect.poll(async () => (await boundingBox(log)).height).toBe(originalHeight);
    await expect.poll(topGap).toBeLessThanOrEqual(1);
    await editor.fill('Edited in the DM');
    await log.getByRole('button', { name: 'Save' }).click();
    await expect(editor).toHaveCount(0);
    await expect.poll(() => log.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
    await expect(page.getByRole('log').getByText('Edited in the DM', { exact: true })).toBeVisible();
    const moderationSheet = page.getByRole('dialog', { name: 'Message Actions' });
    await holdMessage(await moderator.newCDPSession(page), moderatorHistory.getByText('Edited in the DM', { exact: true }), moderationSheet);
    await expectActionRow(moderationSheet, ['Reply', 'Copy link', 'Report', 'Delete']);
    await expect(moderationSheet.getByText('Edited in the DM', { exact: true })).toHaveCount(0);
    await page.touchscreen.tap(10, 10);
    await expect(moderationSheet).toHaveCount(0);
    await page.getByRole('log').getByRole('button', { name: 'Message actions' }).press('Enter');
    await moderationSheet.getByRole('button', { name: 'Delete', exact: true }).tap();
    const confirmation = page.getByRole('alertdialog', { name: 'Delete message?' });
    await expect(confirmation.getByText('Edited in the DM', { exact: true })).toBeVisible();
    await expect(confirmation).toHaveAccessibleDescription('Edited in the DM');
    await confirmation.getByRole('button', { name: 'Cancel' }).tap({ timeout: 5000 });
    await expect(confirmation).toHaveCount(0);
    await expect(page.getByRole('log').getByText('Edited in the DM', { exact: true })).toBeVisible();
    await touchPage.reload();
    await expect(touchPage.getByRole('log').getByText('Edited in the DM', { exact: true })).toBeVisible();
    await expect(touchPage.getByText('Press and hold a message for actions.')).toHaveCount(0);
    await holdMessage(holdSession, log.getByText('Edited in the DM', { exact: true }), sheet);
    await sheet.getByRole('button', { name: 'Reply', exact: true }).tap();
    await expect(sheet).toHaveCount(0);
    const composer = touchPage.getByRole('textbox', { name: 'Message', exact: true });
    await expect(composer).toBeFocused();
    await expect(touchPage.getByText('Replying to Morgan', { exact: true })).toBeVisible();
    await composer.fill('My mobile reply');
    await touchPage.getByRole('button', { name: 'Send', exact: true }).tap();
    const reply = touchPage.getByRole('listitem').filter({ hasText: 'My mobile reply' });
    await expect(reply.getByRole('button', { name: 'Jump to message from Morgan' })).toContainText('Edited in the DM');
  } finally {
    await Promise.all([mobile.close(), moderator.close()]);
  }
});

app('chat waits one second before showing the loading status on each switch', async ({ app, page, context, appBrowser: browser }) => {
  const { origin } = app;
  const peerContext = await browser.newContext();
  const releasePrivate = Promise.withResolvers<void>();
  const releaseCrew = Promise.withResolvers<void>();
  try {
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(context, peerContext, origin, 'chat-loading-peer');
    const { id, displayName } = await (await peerContext.request.get(`${origin}/api/me`)).json();
    const privateMessages = `${origin}/api/chat/dm/${id}/messages`;
    const crewMessages = `${origin}/api/chat/crew/messages`;
    await expect(await context.request.post(privateMessages, {
      data: { body: 'A private message', clientId: 'private-message' },
    })).toBeOK();

    await page.goto(`${origin}/chat`);
    const conversations = page.getByRole('navigation', { name: 'Conversations' });
    const privateChat = conversations.getByRole('link', { name: displayName, exact: true });
    const crewChat = conversations.getByRole('link', { name: 'Crew Chat', exact: true });
    await expect(privateChat).toBeVisible();
    await expect(page.getByText(`${displayName} joined the crew.`, { exact: true })).toBeVisible();
    await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);

    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await page.route(privateMessages, async route => {
      await releasePrivate.promise;
      await route.continue();
    }, { times: 1 });
    await page.route(crewMessages, async route => {
      await releaseCrew.promise;
      await route.continue();
    }, { times: 1 });

    const loading = page.locator('.chat-history').getByRole('status');
    await Promise.all([page.waitForRequest(privateMessages), privateChat.evaluate(link => (link as HTMLElement).click())]);
    await page.clock.runFor(999);
    await expect(loading).toHaveCount(0);
    await page.clock.runFor(1);
    await expect(loading).toHaveText('Loading…');
    releasePrivate.resolve();
    await expect(page.getByText('A private message', { exact: true })).toBeVisible();
    await expect(loading).toHaveCount(0);

    await Promise.all([page.waitForRequest(crewMessages), crewChat.evaluate(link => (link as HTMLElement).click())]);
    await expect(loading).toHaveCount(0);
    releaseCrew.resolve();
    await expect(page.getByText(`${displayName} joined the crew.`, { exact: true })).toBeVisible();
    await page.clock.runFor(1000);
    await expect(loading).toHaveCount(0);
  } finally {
    releasePrivate.resolve();
    releaseCrew.resolve();
    await peerContext.close();
  }
});

app('chat bubbles fit their text within their limits, and cards keep theirs', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using writer = await appBrowser.newContext();
  await createViewer(context, writer, origin, 'chat-width-writer', 'Casey');
  const created = await context.request.post(`${origin}/api/meetups`, {
    data: { title: 'Width Coffee', startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const messages = `${origin}/api/chat/crew/messages`;
  const short = 'See you soon.';
  const long = 'A message that is long enough to fill the widest bubble. '.repeat(6).trim();
  const link = `https://example.com/${'path'.repeat(60)}`;
  const code = `\`\`\`\n${'code '.repeat(60)}\n\`\`\``;
  for (const [index, data] of [{ body: short }, { body: long }, { body: link }, { body: code }, { meetupId: (await created.json()).id }].entries()) {
    for (const [name, client] of [['own', context], ['other', writer]] as const) {
      await expect(await client.request.post(messages, { data: { ...data, clientId: `${name}-${index}` } })).toBeOK();
    }
  }
  await page.route(url => url.pathname === '/api/chat/crew/messages' && !url.searchParams.has('after'), async route => {
    const response = await route.fetch();
    const rows: { id: number; createdAt: number }[] = await response.json();
    const { id, createdAt } = rows[rows.length - 1];
    await route.fulfill({ response, json: [...rows,
      { kind: 'daily-tip', id: id + 1, createdAt, tipDate: '2026-12-24' },
      { kind: 'daily-roundup', id: id + 2, createdAt, date: '2026-12-24', today: true, timed: [], idea: null, refreshAt: null },
    ] });
  });
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log');
  await expect(history.getByRole('link', { name: 'Width Coffee', exact: true })).toHaveCount(2);
  await page.waitForLoadState('networkidle');
  for (const root of [16, 32]) {
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, root);
    for (const width of [320, 390, 768, 1023, 1024, 1440, 2000]) {
      await page.setViewportSize({ width, height: 800 });
      const layout = await history.evaluate(log => {
        const wide = (node: Element) => node.getBoundingClientRect().width;
        return {
          sideways: Math.max(log.scrollWidth - log.clientWidth, document.documentElement.scrollWidth - innerWidth),
          bubbles: [...log.querySelectorAll('.chat-bubble')].map(node => ({ width: wide(node), column: wide(node.parentElement!), text: node.textContent! })),
          clipped: [...log.querySelectorAll('.chat-bubble p')].filter(node => node.scrollWidth > node.clientWidth).length,
          cards: [...log.querySelectorAll('.chat-meetup-card')].map(node => ({ width: wide(node), column: wide(node.closest('.chat-message-content')!) })),
          system: [...log.querySelectorAll('.chat-daily-tip, .chat-roundup')].map(node => ({ width: wide(node), column: wide(node.parentElement!) })),
        };
      });
      const at = `${width}px wide, ${root}px text`;
      expect(layout.sideways, at).toBeLessThanOrEqual(0);
      expect(layout.clipped, at).toBe(0);
      expect(layout.bubbles, at).toHaveLength(8);
      for (const bubble of layout.bubbles) {
        const limit = width < 1024 ? bubble.column * 0.88 : Math.min(34 * root, bubble.column * 0.86);
        // Everything but the short message fills its bubble, so it shows the limit itself.
        if (!bubble.text.startsWith(short)) expect(bubble.width, at).toBeCloseTo(limit, 0);
        else if (root === 16) expect(bubble.width, at).toBeLessThan(150);
      }
      expect(layout.cards, at).toHaveLength(2);
      for (const card of layout.cards) expect(card.width, at).toBeCloseTo(Math.min(26 * root, card.column), 0);
      // The server can add its own tip or roundup for the day.
      expect(layout.system.length, at).toBeGreaterThanOrEqual(2);
      for (const card of layout.system) expect(card.width, at).toBeLessThanOrEqual(Math.min(30 * root, card.column) + 1);
    }
  }
});

app('a message that joins a group takes the photo and time, and the text being read does not move', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using writer = await appBrowser.newContext();
  await createViewer(context, writer, origin, 'chat-join-writer', 'Casey');
  const me = await (await context.request.get(`${origin}/api/me`)).json();
  const casey = await (await writer.request.get(`${origin}/api/me`)).json();
  let sent = 0;
  const post = async (thread: string, body: string) => {
    const response = await writer.request.post(`${origin}/api/chat/${thread}/messages`, { data: { body, clientId: `join-${sent++}` } });
    await expect(response).toBeOK();
    return (await response.json()).id as number;
  };
  let lastId = 0;
  for (let index = 0; index < 30; index++) lastId = await post('crew', `Joining message ${index}`);
  await expect(await context.request.put(`${origin}/api/chat/crew/read`, { data: { messageId: lastId } })).toBeOK();
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log', { name: 'Message history' });
  const row = (body: string) => history.getByRole('listitem').filter({ has: page.getByText(body, { exact: true }) });
  await expect(row('Joining message 29').locator('.chat-message-photo')).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  // Read a little above the end, with the last message still in view.
  await history.evaluate(node => { node.scrollTop = node.scrollHeight - node.clientHeight - 60; });
  await expect(page.getByRole('button', { name: 'Jump to bottom' })).toBeVisible();
  const top = (body: string) => row(body).locator('.chat-markdown').evaluate(node => node.getBoundingClientRect().y);
  const reading = await top('Joining message 26');
  await post('crew', 'Joining message 30');
  // The New Messages line starts a group, and the next message joins it.
  await expect(row('Joining message 30').getByRole('button', { name: 'Casey', exact: true })).toHaveCount(1);
  await expect(row('Joining message 30').locator('.chat-message-photo')).toHaveCount(1);
  expect(Math.abs(await top('Joining message 26') - reading)).toBeLessThanOrEqual(1);
  await post('crew', 'Joining message 31');
  await expect(row('Joining message 31').locator('.chat-message-photo')).toHaveCount(1);
  await expect(row('Joining message 30').locator('.chat-message-photo')).toHaveCount(0);
  await expect(history.locator('.chat-message-photo')).toHaveCount(2);
  expect(Math.abs(await top('Joining message 26') - reading)).toBeLessThanOrEqual(1);

  // In a direct message the photo is the button to the profile.
  const thread = `dm/${me.id}`;
  await post(thread, 'Private one');
  await page.goto(`${origin}/chat/dm/${casey.id}`);
  const profile = history.getByRole('button', { name: 'View Casey’s profile', exact: true });
  await expect(row('Private one').getByRole('button', { name: 'View Casey’s profile' })).toBeVisible();
  await expect(row('Private one').getByText('Casey', { exact: true })).toHaveClass('sr-only');
  await expect(row('Private one').locator('time [aria-hidden]')).toHaveText(/^\d{1,2}:\d{2} [AP]M$/);
  await page.waitForLoadState('networkidle');
  await profile.focus();
  await post(thread, 'Private two');
  await expect(row('Private two').getByRole('button', { name: 'View Casey’s profile' })).toBeVisible();
  await expect(profile).toHaveCount(1);
  await expect(row('Private one')).toBeFocused();
  await expect(row('Private two').locator('time [aria-hidden]')).toHaveCount(0);
  await profile.focus();
  await page.keyboard.press('Enter');
  const popup = page.getByRole('dialog', { name: 'Casey', exact: true });
  await expect(popup).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(popup).toHaveCount(0);
  await expect(profile).toBeFocused();
});

app('Chat reactions and photos give fingers room without covering a message, and mentions have an edge', async ({ app, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using phone = await appBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  await createViewer(context, phone, origin, 'chat-touch-reader', 'Riley');
  const admin = await (await context.request.get(`${origin}/api/me`)).json();
  const riley = await (await phone.request.get(`${origin}/api/me`)).json();
  const crew: { id: number; mentionHandle: string }[] = await (await context.request.get(`${origin}/api/crew`)).json();
  const { mentionHandle } = crew.find(member => member.id === riley.id)!;
  const post = async (thread: string, body: string, clientId: string, client: BrowserContext = context) => {
    const response = await client.request.post(`${origin}/api/chat/${thread}/messages`, { data: { body, clientId } });
    await expect(response).toBeOK();
    return (await response.json()).id as number;
  };
  const plain = await post('crew', 'Nobody in particular', 'plain');
  await post('crew', 'Right below the reaction', 'below');
  const everyone = await post('crew', 'Hello @all', 'everyone');
  const named = await post('crew', `Hello @${mentionHandle}`, 'named');
  const own = await post('crew', `Talking about @${mentionHandle}`, 'own', phone);
  for (const id of [plain, named]) {
    await expect(await context.request.put(`${origin}/api/chat/crew/messages/${id}/reactions/${encodeURIComponent('👍')}`)).toBeOK();
  }
  const page = await phone.newPage();
  await page.goto(`${origin}/chat`);
  const bubble = (id: number) => page.locator(`[data-message-id="${id}"] .chat-bubble`);
  await expect(bubble(own)).toBeVisible();
  await page.waitForLoadState('networkidle');
  for (const id of [everyone, named]) await expect(bubble(id)).toHaveCSS('box-shadow', 'rgb(233, 164, 95) 3px 0px 0px 0px inset');
  await expect(bubble(plain)).toHaveCSS('box-shadow', 'none');
  await expect(bubble(own)).not.toHaveCSS('box-shadow', /3px 0px/);

  // The chip is small. Its target runs down from it, past no text and no other message.
  for (const id of [plain, named]) {
    const target = await page.locator(`[data-message-id="${id}"]`).evaluate(node => {
      const chip = node.querySelector('.chat-reaction-chips button')!;
      const box = chip.getBoundingClientRect();
      const x = box.left + box.width / 2;
      let height = 0;
      while (chip.contains(document.elementFromPoint(x, box.top + height + 0.5))) height++;
      const text = node.querySelector('.chat-markdown')!.getBoundingClientRect();
      const next = node.nextElementSibling!.getBoundingClientRect();
      return { drawn: box.height, width: box.width, height,
        clearOfText: box.top >= text.bottom - 0.5, clearOfNext: box.top + height <= next.top + 0.5 };
    });
    expect(target.drawn).toBeLessThan(32);
    expect(target.width).toBeGreaterThanOrEqual(44);
    expect(target.height).toBeGreaterThanOrEqual(44);
    expect(target.clearOfText).toBe(true);
    expect(target.clearOfNext).toBe(true);
  }

  await post(`dm/${riley.id}`, 'Just between us', 'private');
  await page.goto(`${origin}/chat/dm/${admin.id}`);
  const profile = page.getByRole('button', { name: `View ${username}’s profile`, exact: true });
  await expect(profile).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(await profile.evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    const reach = (dx: number, dy: number) => {
      let steps = 0;
      while (node.contains(document.elementFromPoint(x + width / 2 + dx * (steps + 0.5), y + height / 2 + dy * (steps + 0.5)))) steps++;
      return steps;
    };
    return { wide: reach(-1, 0) + reach(1, 0) >= 44, tall: reach(0, -1) + reach(0, 1) >= 44 };
  })).toEqual({ wide: true, tall: true });
  await profile.tap();
  await expect(page.getByRole('dialog', { name: username, exact: true })).toBeVisible();
});

app('names and meetup replies in Chat keep finger-sized targets beside reactions', async ({ app, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using phone = await appBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  await createViewer(context, phone, origin, 'chat-target-reader', 'Riley');
  await using guest = await appBrowser.newContext();
  await createViewer(context, guest, origin, 'chat-target-guest', 'Al');
  const created = await context.request.post(`${origin}/api/meetups`, {
    data: { title: 'Target Coffee', startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60, start: '2099-01-03T18:00:00.000Z', acknowledgeAvailability: true },
  });
  await expect(created).toBeOK();
  const { id: meetupId } = await created.json() as { id: number };
  const post = async (client: BrowserContext, data: object, clientId: string) => {
    const response = await client.request.post(`${origin}/api/chat/crew/messages`, { data: { ...data, clientId } });
    await expect(response).toBeOK();
    return (await response.json()).id as number;
  };
  const react = async (id: number, emojis: string[]) => {
    for (const emoji of emojis) {
      await expect(await context.request.put(`${origin}/api/chat/crew/messages/${id}/reactions/${encodeURIComponent(emoji)}`)).toBeOK();
    }
  };
  const first = await post(context, { body: 'First in the conversation' }, 'first');
  const afterBubble = await post(guest, { body: 'After a message' }, 'after-bubble');
  await post(phone, { body: 'A message of mine' }, 'mine');
  const afterOwn = await post(context, { body: 'After your own message' }, 'after-own');
  const otherCard = await post(guest, { meetupId }, 'other-card');
  const ownCard = await post(phone, { meetupId }, 'own-card');
  const reacted = await post(context, { body: 'With a reaction' }, 'reacted');
  await react(reacted, ['👍']);
  const afterReaction = await post(guest, { body: 'After a reaction' }, 'after-reaction');
  await post(context, { body: 'Before the edited message' }, 'before-edited');
  const edited = await post(context, { body: 'Changed later' }, 'edited');
  await expect(await context.request.patch(`${origin}/api/chat/crew/messages/${edited}`, { data: { body: 'Changed' } })).toBeOK();
  const afterEdited = await post(guest, { body: 'After an edited message' }, 'after-edited');
  const ownFive = await post(phone, { body: 'Mine with five reactions' }, 'own-five');
  await react(ownFive, ['👍', '❤️', '😂', '🎉', '😮']);
  const afterOwnFive = await post(context, { body: 'After five reactions' }, 'after-own-five');
  const linked = await post(guest, { body: 'Go https://example.com/a' }, 'linked');
  const page = await phone.newPage();
  await page.goto(`${origin}/chat`);
  const row = (id: number) => page.locator(`[data-message-id="${id}"]`);
  await expect(row(linked)).toBeVisible();
  await expect(page.getByRole('log').getByRole('link', { name: 'Target Coffee', exact: true })).toHaveCount(2);
  await expect(row(otherCard).getByRole('button', { name: /^Yes/ })).toBeVisible();
  await page.waitForLoadState('networkidle');

  // How far a control's target reaches through its center, and whether anything next to it lost a press.
  const reach = (target: Locator) => target.evaluate(node => {
    node.scrollIntoView({ block: 'center' });
    const box = node.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const walk = (dx: number, dy: number) => {
      let steps = 0;
      while (node.contains(document.elementFromPoint(x + dx * (steps + 1) / 4, y + dy * (steps + 1) / 4))) steps++;
      return steps / 4;
    };
    const item = node.closest('li')!;
    const covers = (element: Element | null | undefined) => {
      const range = document.createRange();
      if (!element) return false;
      range.selectNodeContents(element);
      return [...range.getClientRects()].some(({ left, right, top, bottom }) => {
        for (let at = left + 1; at < right; at += 4) {
          if ([top + 1, bottom - 1].some(line => node.contains(document.elementFromPoint(at, line)))) return true;
        }
        return false;
      });
    };
    return {
      width: walk(-1, 0) + walk(1, 0), height: walk(0, -1) + walk(0, 1),
      covers: [item, item.previousElementSibling].flatMap(element =>
        [...element?.querySelectorAll('.chat-markdown, .chat-message-heading:not(.sr-only) time, .chat-message-stamped time') ?? []]).some(covers),
    };
  });
  for (const [id, name] of [[first, username], [afterBubble, 'Al'], [afterOwn, username], [otherCard, 'Al'], [reacted, username]] as const) {
    const target = await reach(row(id).getByRole('button', { name, exact: true }));
    expect(target.width, name).toBeGreaterThanOrEqual(44);
    expect(target.height, `name on ${id}`).toBeGreaterThanOrEqual(44);
    expect(target.covers, `name on ${id}`).toBe(false);
  }
  // "Edited" or a reaction right above a name keeps its place, and the name takes the room that is left.
  await expect(row(edited).locator('.chat-message-stamped')).toContainText('Edited');
  const belowEdited = await reach(row(afterEdited).getByRole('button', { name: 'Al', exact: true }));
  expect(belowEdited.height).toBeGreaterThanOrEqual(41);
  expect(belowEdited.covers).toBe(false);
  const chip = await reach(row(reacted).getByRole('button', { name: 'Thumbs up, 1 reaction', exact: true }));
  expect(chip.width).toBeGreaterThanOrEqual(44);
  expect(chip.height).toBeGreaterThanOrEqual(44);
  const squeezed = await reach(row(afterReaction).getByRole('button', { name: 'Al', exact: true }));
  expect(squeezed.height).toBeGreaterThanOrEqual(31);
  expect(squeezed.covers).toBe(false);
  // Five of them reach the left side of your own message, right above the next name.
  const reactions = row(ownFive).locator('.chat-reaction-chips button');
  await expect(reactions).toHaveCount(5);
  expect((await reach(reactions.first())).height).toBeGreaterThanOrEqual(44);
  const belowOwn = row(afterOwnFive).getByRole('button', { name: username, exact: true });
  const [chipBox, nameBox] = await Promise.all([boundingBox(reactions.first()), boundingBox(belowOwn)]);
  expect(chipBox.x).toBeLessThan(nameBox.x + nameBox.width);
  const underOwn = await reach(belowOwn);
  expect(underOwn.height).toBeGreaterThanOrEqual(39);
  expect(underOwn.covers).toBe(false);

  for (const emojis of [['👍'], ['❤️', '🎉', '🙏']]) {
    for (const id of [otherCard, ownCard]) {
      await react(id, emojis);
      await expect(row(id).locator('.chat-reaction-chips button')).toHaveCount(emojis.length === 1 ? 1 : 4);
      for (const answer of ['Yes', 'Maybe', 'No']) {
        const target = await reach(row(id).getByRole('button', { name: new RegExp(`^${answer}`) }));
        expect(target.height, `${answer} with ${emojis.length}`).toBeGreaterThanOrEqual(44);
        expect(target.width, `${answer} with ${emojis.length}`).toBeGreaterThanOrEqual(44);
      }
    }
  }

  // Chromium gives a wide finger's press to a button nearby, such as the name above or the reaction below.
  const actions = page.getByRole('dialog', { name: 'Message Actions' });
  const session = await phone.newCDPSession(page);
  const finger = (type: 'touchStart' | 'touchMove', x: number, y: number) =>
    session.send('Input.dispatchTouchEvent', { type, touchPoints: [{ x, y, radiusX: 20, radiusY: 20 }] });
  const lift = () => session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const pointOn = async (target: Locator, share: number) => {
    // A scroll ends a press and hold, and the page hears of one a frame later.
    await target.evaluate(node => {
      node.scrollIntoView({ block: 'center' });
      return new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    });
    const box = await boundingBox(target);
    return { x: box.x + 10, y: box.y + box.height * share };
  };
  const reactionCalls: string[] = [];
  page.on('request', request => { if (request.url().includes('/reactions/')) reactionCalls.push(request.url()); });
  // Lower down, a link in the text is nearer than the name, and it opens as links do.
  for (const [id, body, shares] of [[afterBubble, 'After a message', [0.1, 0.5, 0.9]], [reacted, 'With a reaction', [0.1, 0.5, 0.9]], [linked, 'Go', [0.1]]] as const) {
    const text = row(id).getByText(body);
    for (const share of shares) {
      const { x, y } = await pointOn(text, share);
      for (const moved of [0, 15]) {
        const clicked = page.evaluate(() => new Promise<void>(done => {
          window.addEventListener('click', () => setTimeout(done), { capture: true, once: true });
          setTimeout(done, 1000);
        }));
        await finger('touchStart', x, y);
        if (moved) await finger('touchMove', x + moved, y);
        await lift();
        await clicked;
        await expect(page.getByRole('dialog'), `${body} at ${share}, moved ${moved}px`).toHaveCount(0);
      }
      await finger('touchStart', x, y);
      await expect(actions).toBeVisible();
      await expect(actions.getByRole('button', { name: 'Close', exact: true })).toBeFocused();
      await lift();
      await expect(actions).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(actions).toHaveCount(0);
    }
  }
  expect(reactionCalls).toEqual([]);

  // The name still opens the profile right after an ignored tap: by keyboard, mouse, a screen reader's click, and touch.
  const sender = row(afterBubble).getByRole('button', { name: 'Al', exact: true });
  const profile = page.getByRole('dialog', { name: 'Al', exact: true });
  for (const open of [() => sender.press('Enter'), () => sender.click(), () => sender.evaluate((node: HTMLElement) => node.click())]) {
    const { x, y } = await pointOn(row(afterBubble).getByText('After a message', { exact: true }), 0.1);
    await finger('touchStart', x, y);
    await lift();
    await expect(profile).toHaveCount(0);
    await open();
    await expect(profile).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(profile).toHaveCount(0);
  }
  const above = await pointOn(sender, 0);
  await finger('touchStart', above.x, above.y - 11);
  await lift();
  await expect(profile).toBeVisible();
});

app('Crew sections link to the directory, help, and information pages', async ({ app, page }) => {
  const { origin } = app;
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto(`${origin}/crew`);
  await signIn(page, username);
  const sections = page.getByRole('navigation', { name: 'Crew sections' });
  const directory = sections.getByRole('link', { name: 'The Crew', exact: true });
  const avatar = page.getByRole('banner').getByRole('link', { name: 'Your Profile' });
  const crewTab = page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Crew', exact: true });
  const openAbout = async () => {
    await avatar.click();
    await page.getByRole('link', { name: 'About and the Crew Code', exact: true }).click();
  };
  const code = page.getByRole('navigation', { name: 'About topics' }).getByRole('link', { name: 'The Crew Code' });
  const openSource = page.getByRole('navigation', { name: 'About topics' }).getByRole('link', { name: 'Our Commitment' });
  const member = page.getByRole('main').getByRole('link', { name: username, exact: true });
  await expect(sections.getByRole('link')).toHaveText([
    'The Crew', 'My Reminders',
  ]);
  await expect(directory).toHaveAttribute('aria-current', 'page');
  await expect(member).toBeVisible();

  await openAbout();
  await expect(page).toHaveURL(`${origin}/crew/about`);
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await expect(sections).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'About Virtue Crew' })).toBeVisible();
  expect((await boundingBox(code)).height).toBeGreaterThanOrEqual(44);
  const features = page.getByRole('heading', { name: 'What you can do with Virtue Crew' });
  await expect(features).toBeVisible();
  await expect(features.locator('svg')).toHaveCount(0);
  await expect(member).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await code.click();
  await expect(page).toHaveURL(`${origin}/crew/about#crew-code`);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'The Crew Code' })).toBeVisible();
  const codeInfo = page.getByRole('region', { name: 'The Crew Code', exact: true });
  await expect(codeInfo.getByRole('heading', { name: 'Keep it in the crew.' })).toBeVisible();
  await expect.soft(codeInfo.locator('section.panel > h3 > svg[aria-hidden="true"]')).toHaveCount(6);
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'The Crew Code', exact: true })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  await openSource.click();
  await expect(page).toHaveURL(`${origin}/crew/about#our-commitment`);
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Our Commitment', exact: true })).toBeFocused();
  const openSourceInfo = page.getByRole('region', { name: 'Our Commitment', exact: true });
  await expect.soft(openSourceInfo.locator('section.panel > h3 > svg[aria-hidden="true"]')).toHaveCount(6);
  await expect(openSourceInfo.getByText('Virtue Crew is here to help us support one another in our recovery.', { exact: false })).toBeVisible();
  await expect(openSourceInfo.getByRole('paragraph').filter({
    hasText: /^(Supporting one another in recovery takes trust|We don’t sell members’ personal data|You also have the freedom to leave at any time|We’re committed to respecting your boundaries|Open source means our software is public)/,
  })).toHaveCount(5);
  await expect(openSourceInfo.getByRole('heading', { level: 3 })).toHaveText([
    'Free by principle', 'Built in a spirit of service', 'A community built on trust', 'Open for everyone to improve', 'Privacy is part of the commitment',
    'Shared expectations',
  ]);
  await expect(openSourceInfo.getByText('MIT License', { exact: false })).toBeVisible();
  await expect(openSourceInfo.getByText('Recent activity log entries remain until their 90-day retention period ends, and earlier backups may still contain copies.', { exact: false })).toBeVisible();
  const deletion = openSourceInfo.getByRole('paragraph').filter({ hasText: 'You also have the freedom to leave at any time.' });
  await expect(deletion.getByRole('link', { name: 'Privacy Policy', exact: true })).toHaveAttribute('href', '/privacy');
  await expect(openSourceInfo.getByText('Open source means our software is public. Our community and members’ personal experiences are not.', { exact: true })).toBeVisible();
  await expect(openSourceInfo.getByRole('link', { name: 'View the project on GitHub' })).toHaveAttribute('href', 'https://github.com/octadecimal/virtue-crew');
  const privacy = openSourceInfo.getByRole('link', { name: 'Read our Privacy Policy' });
  await expect(privacy).toHaveAttribute('href', '/privacy');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await privacy.click();
  await expect(page).toHaveURL(`${origin}/privacy`);
  await page.goBack();
  await expect(avatar).toHaveAttribute('aria-current', 'page');

  await page.setViewportSize({ width: 1280, height: 800 });
  for (const name of ['Our Commitment', 'The Crew Code', 'About Virtue Crew']) {
    const information = page.getByRole('region', { name, exact: true });
    const sectionWidth = (await boundingBox(information)).width;
    for (const paragraph of await information.locator('p.subtitle').all()) {
      expect((await boundingBox(paragraph)).width).toBeCloseTo(sectionWidth);
    }
  }

  await crewTab.click();
  await member.click();
  await expect(page.getByRole('heading', { name: username, exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Crew' }).click();
  await expect(page).toHaveURL(`${origin}/crew`);
  await expect(directory).toHaveAttribute('aria-current', 'page');
  await expect(member).toBeVisible();

  await expect(await page.request.post(`${origin}/api/auth/logout`)).toBeOK();
  await page.goto(`${origin}/crew/about`);
  await signIn(page, username);
  await expect(page).toHaveURL(`${origin}/crew/about`);
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await page.goto(`${origin}/crew/code`);
  await expect(page).toHaveURL(`${origin}/crew/about#crew-code`);
  await expect(page.getByRole('heading', { name: 'The Crew Code', exact: true })).toBeFocused();
  await page.goto(`${origin}/crew/open-source`);
  await expect(page).toHaveURL(`${origin}/crew/about#our-commitment`);
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await expect(openSourceInfo).toBeVisible();

  const crewApi = `${origin}/api/crew`;
  const failure = 'The crew directory is temporarily unavailable.';
  await page.route(crewApi, route => route.fulfill({ status: 503, json: { message: failure } }));
  await crewTab.click();
  await expect(page.getByText(failure)).toBeVisible();
  await openAbout();
  await expect(page.getByText(failure)).toHaveCount(0);
  await page.unroute(crewApi);
  await crewTab.click();
  await expect(member).toBeVisible();
});

app('Crew Chat updates attendance notices in already loaded older history', async ({ app, page, context, appBrowser }) => {
  test.setTimeout(55_000);
  const { origin } = app;
  const api = `${origin}/api`;
  const title = 'Coffee on the patio';
  const day = '2099-01-03';
  await expect(await context.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using attendee = await appBrowser.newContext();
  await createViewer(context, attendee, origin, 'attendance-notice-peer', 'Dylan');
  const result = await context.request.post(`${api}/meetups`, { data: {
    title, startDate: day, endDate: day, durationMinutes: 60, start: `${day}T18:00:00.000Z`, acknowledgeAvailability: true,
  } });
  await expect(result).toBeOK();
  const { id }: { id: number } = await result.json();
  const rsvp = async (answer: string) => expect(await attendee.request.post(`${api}/meetups/${id}/rsvp`, {
    data: { answer, proposalVersion: 1 },
  })).toBeOK();
  const chat = page.getByRole('log');
  const notice = chat.locator('.chat-join-notice').filter({ hasText: 'is attending' });
  const dylan = notice.getByRole('button', { name: 'Dylan', exact: true });
  const popup = page.getByRole('dialog', { name: 'Dylan', exact: true });
  await page.goto(`${origin}/chat`);
  await expect(chat).toBeVisible();
  await rsvp('yes');
  await expect(notice).toHaveCount(0);
  await expect(notice).toHaveText(`Dylan is attending ${title}!`, { timeout: 15_000 });
  await expect(await context.request.patch(`${api}/meetups/${id}`, {
    data: { meetingSpot: 'The patio', meetingAddress: '10 Park Avenue' },
  })).toBeOK();
  await expect(notice).toHaveText(`Dylan is attending ${title}!`);
  await page.reload();
  await expect(notice).toHaveText(`Dylan is attending ${title}!`);
  await expect(notice.getByRole('link', { name: title })).toHaveAttribute('href', `/meetups/${id}`);

  for (let i = 0; i < 51; i++) {
    await expect(await context.request.post(`${api}/chat/crew/messages`, {
      data: { clientId: `after-attendance-${i}`, body: `Crew message ${i}` },
    })).toBeOK();
  }
  await page.reload();
  await expect(chat.getByText('Crew message 50', { exact: true })).toBeVisible();
  await expect(notice).toHaveCount(0);
  const olderPage = Promise.withResolvers<void>();
  const releaseOlder = Promise.withResolvers<void>();
  await page.route(url => url.pathname === '/api/chat/crew/messages' && url.searchParams.has('before'), async route => {
    const response = await route.fetch();
    olderPage.resolve();
    await releaseOlder.promise;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await chat.getByRole('button', { name: 'Load older messages' }).click();
    await olderPage.promise;
    const refresh = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/chat/crew/messages' && url.searchParams.has('from');
    });
    await expect(await attendee.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
    expect((await refresh).status()).toBe(200);
  } finally {
    releaseOlder.resolve();
  }
  await expect(notice).toHaveText(`Crew member is attending ${title}!`);
  await expect(notice.getByRole('button')).toHaveCount(0);
  await expect(chat.getByText('Crew message 0', { exact: true })).toHaveCount(1);
  await expect(await attendee.request.patch(`${api}/me`, { data: { showMeetupAttendance: true } })).toBeOK();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Keep this draft');
  await dylan.click();
  await expect(popup).toBeVisible();
  await expect(page).toHaveURL(`${origin}/chat`);

  await expect(await attendee.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
  await expect(popup).toHaveCount(0);
  await expect(notice).toHaveText(`Crew member is attending ${title}!`);
  await expect(notice.getByRole('button')).toHaveCount(0);
  await expect(chat.getByText('Crew message 0', { exact: true })).toBeAttached();
  await expect(draft).toHaveText('Keep this draft');
  await expect(await attendee.request.patch(`${api}/me`, { data: { showMeetupAttendance: true, displayName: 'Dylan B' } })).toBeOK();
  await expect(notice.getByRole('button', { name: 'Dylan B', exact: true })).toBeVisible();
  await rsvp('maybe');
  await expect(notice).toHaveCount(0);
  await expect(chat.getByText('Crew message 0', { exact: true })).toBeAttached();
  await expect(draft).toHaveText('Keep this draft');
});

app('Crew Chat restores a hidden attendance notice before the oldest visible message', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  const title = 'Coffee before chat';
  const day = '2099-01-03';
  await expect(await context.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await using attendee = await appBrowser.newContext();
  await expect(await context.request.post(`${api}/admin/members`, {
    data: { username: 'returning-attendee', password, displayName: 'Dylan' },
  })).toBeOK();
  await expect(await attendee.request.post(`${api}/auth/login`, {
    data: { username: 'returning-attendee', password },
  })).toBeOK();
  await acceptTerms(attendee, origin);
  const profile = await attendee.request.get(`${api}/me`);
  await expect(profile).toBeOK();
  const { id: memberId }: { id: number } = await profile.json();
  const meetup = await context.request.post(`${api}/meetups`, { data: {
    title, startDate: day, endDate: day, durationMinutes: 60, start: `${day}T18:00:00.000Z`, acknowledgeAvailability: true,
  } });
  await expect(meetup).toBeOK();
  const { id }: { id: number } = await meetup.json();
  await expect(await attendee.request.post(`${api}/meetups/${id}/rsvp`, {
    data: { answer: 'yes', proposalVersion: 1 },
  })).toBeOK();
  await expect.poll(async () => {
    const history = await context.request.get(`${api}/chat/crew/messages`, { headers: { 'X-Chat-Attendance': '1' } });
    await expect(history).toBeOK();
    const rows: { kind?: string }[] = await history.json();
    return rows.filter(row => row.kind === 'meetup-attendance').length;
  }, { timeout: 15_000 }).toBe(1);
  const setActive = async (active: boolean) => expect(await context.request.patch(`${api}/admin/members/${memberId}`, {
    data: { active, reason: 'other' },
  })).toBeOK();
  const chat = page.getByRole('log');
  const later = chat.getByText('Later Crew message', { exact: true });
  const notice = chat.locator('.chat-join-notice').filter({ hasText: 'is attending' });
  await setActive(false);
  await page.goto(`${origin}/chat`);
  await expect(chat.getByText('No messages yet.', { exact: true })).toBeVisible();
  await setActive(true);
  await expect(notice).toHaveText(`Dylan is attending ${title}!`);

  await expect(await context.request.post(`${api}/chat/crew/messages`, {
    data: { clientId: 'after-hidden-notice', body: 'Later Crew message' },
  })).toBeOK();
  await setActive(false);
  await page.reload();
  await expect(later).toBeVisible();
  await expect(notice).toHaveCount(0);
  await expect(chat.getByRole('button', { name: 'Load older messages' })).toHaveCount(0);
  await setActive(true);
  await expect(notice).toHaveText(`Dylan is attending ${title}!`);
  await expect(later).toHaveCount(1);
  await expect(chat.locator('.chat-messages > li').filter({ hasText: /is attending|Later Crew message/ }))
    .toHaveText([`Dylan is attending ${title}!`, /Later Crew message/]);
});

app('chat authors open crew profiles in place and can start a private message', async ({ app, page, context, appBrowser: browser }) => {
  const origin = app.origin;
  const peer = await browser.newContext();
  try {
    await page.setViewportSize({ width: 320, height: 700 });
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(context, peer, origin, 'profile-popup-peer', 'Jamie Crew');
    const edited = await peer.request.patch(`${origin}/api/me`, {
      data: {
        aboutMe: 'See you at the meetup!',
        phone: '415-555-0106', phoneAudience: 'onlyMe',
        email: 'jamie@example.com', emailAudience: 'everyone',
      },
    });
    await expect(edited).toBeOK();
    const { id } = await edited.json();
    await expect(await peer.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body: 'Hello from Jamie', clientId: 'jamie-crew' },
    })).toBeOK();
    const crew: { displayName: string; mentionHandle: string }[] = await (await context.request.get(`${origin}/api/crew`)).json();
    const handle = `@${crew.find(member => member.displayName === username)!.mentionHandle}`;
    await expect(await peer.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body: `Glad you are here ${handle}`, clientId: 'jamie-mention' },
    })).toBeOK();
    await expect(await context.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body: 'Hello from me\n' + 'More chat history\n'.repeat(35), clientId: 'my-crew' },
    })).toBeOK();

    await page.goto(`${origin}/chat`);
    const history = page.getByRole('log');
    const editor = page.getByRole('textbox', { name: 'Message', exact: true });
    const trigger = history.getByRole('button', { name: 'Jamie Crew', exact: true });
    const privateTrigger = history.getByRole('button', { name: 'View Jamie Crew’s profile', exact: true });
    const popup = page.getByRole('dialog', { name: 'Jamie Crew', exact: true });
    const close = popup.getByRole('button', { name: 'Close', exact: true });
    const message = popup.getByRole('link', { name: /Private Message$/ });
    const fullProfile = popup.getByRole('link', { name: 'View Full Profile' });
    await expect(history.getByText('Hello from Jamie')).toBeVisible();
    await editor.fill('Keep my crew draft');
    await history.press('Home');
    const scrollTop = () => history.evaluate(log => log.scrollTop);
    const readingPosition = await scrollTop();
    await expect(trigger).toBeVisible();
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(popup).toBeVisible();
    await expect(close).toBeFocused();
    await expect(page).toHaveURL(`${origin}/chat`);
    await expect(popup.getByRole('heading', { name: 'About Me' })).toBeVisible();
    await expect(popup.getByText('See you at the meetup!')).toBeVisible();
    await expect(popup.getByRole('heading', { name: 'Contact' })).toBeVisible();
    await expect(popup.getByRole('link', { name: 'jamie@example.com' })).toHaveAttribute('href', 'mailto:jamie@example.com');
    await expect(popup.getByText('415-555-0106')).toHaveCount(0);
    await expect(fullProfile).toHaveAttribute('href', `/crew/${id}`);
    await expectFullWidth(message);
    await expect(message).toHaveAccessibleName('Send Private Message');
    const block = popup.getByRole('button', { name: 'Block', exact: true });
    const [dialogBox, closeBox, profileBox, blockBox] = await Promise.all([popup, close, fullProfile, block].map(boundingBox));
    const insets = [closeBox.y - dialogBox.y, profileBox.x - dialogBox.x,
      dialogBox.x + dialogBox.width - profileBox.x - profileBox.width,
      dialogBox.y + dialogBox.height - blockBox.y - blockBox.height];
    expect.soft(Math.max(...insets) - Math.min(...insets), 'Profile popup insets differ by at most one pixel').toBeLessThanOrEqual(1);
    expect.soft({ width: closeBox.width, height: closeBox.height }).toEqual({ width: 44, height: 44 });
    await expect.soft(close).toHaveText('');
    await expect.soft(close.locator('svg[aria-hidden="true"]')).toBeVisible();
    await expect.soft(close).toHaveCSS('background-color', await block.evaluate(node => getComputedStyle(node).color));
    await checkPopupBlockConfirmation(page, popup);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(editor).toHaveText('Keep my crew draft');
    expect(await scrollTop()).toBe(readingPosition);

    // The photo is beside the last message of the group and does what the name does, but only for a pointer.
    const photo = history.locator('.chat-message-photo');
    await expect(photo).toHaveCount(1);
    await expect(history.getByRole('button', { name: /profile$/ })).toHaveCount(0);
    await expect(history.getByRole('listitem').filter({ hasText: 'Glad you are here' }).locator('.chat-message-photo')).toHaveCount(1);
    await photo.click();
    await expect(popup).toBeVisible();
    await page.mouse.click(2, 2);
    await expect(popup).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Your own messages show no name. A mention of you still opens your profile.
    await expect(history.getByRole('button', { name: username, exact: true })).toHaveCount(0);
    const own = history.getByRole('button', { name: handle, exact: true });
    await own.click();
    const ownPopup = page.getByRole('dialog', { name: username, exact: true });
    await expect(ownPopup).toBeVisible();
    await expect(ownPopup.getByRole('link', { name: 'View Full Profile' })).toBeVisible();
    await expect(ownPopup.getByRole('link', { name: 'Send Private Message', exact: true })).toHaveCount(0);
    await ownPopup.getByRole('button', { name: 'Close' }).click();
    await expect(own).toBeFocused();

    await trigger.getByText('Jamie Crew', { exact: true }).click();
    await expect(message).toBeVisible();
    await message.click();
    await expect(page).toHaveURL(`${origin}/chat/dm/${id}`);
    await expect(popup).toHaveCount(0);
    const { id: adminId } = await (await context.request.get(`${origin}/api/me`)).json();
    await expect(await peer.request.post(`${origin}/api/chat/dm/${adminId}/messages`, {
      data: { body: 'Hello in private', clientId: 'jamie-dm' },
    })).toBeOK();
    await expect(history.getByText('Hello in private')).toBeVisible();
    await editor.fill('Keep my private draft');
    await expect(trigger).toHaveCount(0);
    await privateTrigger.click();
    await message.click();
    await expect(popup).toHaveCount(0);
    await expect(page).toHaveURL(`${origin}/chat/dm/${id}`);
    await expect(editor).toHaveText('Keep my private draft');
    await expect(privateTrigger).toBeFocused();

    await privateTrigger.click();
    await fullProfile.click();
    await expect(page).toHaveURL(`${origin}/crew/${id}`);
    await expect(page.getByRole('heading', { name: 'Jamie Crew', level: 1 })).toBeVisible();
    await expect(popup).toHaveCount(0);

    await expect(await context.request.patch(`${origin}/api/admin/members/${id}`, { data: { active: false } })).toBeOK();
    await page.goto(`${origin}/chat`);
    await trigger.click();
    await expect(popup.getByRole('alert')).toHaveText('This crew profile is unavailable.');
    await expect(message).toHaveCount(0);
    await expect(fullProfile).toHaveCount(0);
  } finally {
    await peer.close();
  }
});

app('crew profile controls share my selected contact details from the page and chat popup', async ({ app, page, appBrowser: browser }) => {
  const peer = await browser.newPage();
  try {
    const { origin } = app;
    const phone = '415-555-0106';
    const email = 'member@example.com';
    const update = (data: { phone?: string; email?: string; phoneAudience?: 'selected'; emailAudience?: 'onlyMe' | 'selected' }) =>
      page.request.patch(`${origin}/api/me`, { data });
    await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(page, peer, origin, 'share-toggle-peer', 'Jamie Crew');
    const { id } = await (await peer.request.get(`${origin}/api/me`)).json();
    await expect(await update({ phone, email, phoneAudience: 'selected', emailAudience: 'onlyMe' })).toBeOK();

    await page.goto(`${origin}/crew/${id}`);
    const phoneToggle = page.getByRole('switch', { name: 'Share my phone number with Jamie Crew' });
    const emailToggle = page.getByRole('switch', { name: 'Share my email address with Jamie Crew' });
    await expect(phoneToggle).toBeVisible();
    await expect(phoneToggle).not.toBeChecked();
    await expect(emailToggle).toHaveCount(0);
    // The switch ignores clicks while the profile refreshes, which it does once more when live updates connect.
    await page.waitForLoadState('networkidle');
    await phoneToggle.click();
    await expect(phoneToggle).toBeChecked();
    await expect(phoneToggle).toBeFocused();
    await peer.goto(`${origin}/crew/1`);
    await expect(peer.getByRole('link', { name: phone })).toBeVisible();
    await expect(peer.getByRole('link', { name: email })).toHaveCount(0);

    await page.getByRole('link', { name: 'Your Profile' }).click();
    await openProfileSection(page, 'Sharing and Privacy');
    await expect(page.getByText('Sharing preview: Visible to Jamie Crew.', { exact: true })).toBeVisible();
    const phoneAudience = page.getByRole('combobox', { name: 'Who can see my phone number?', exact: true });
    const save = page.getByRole('button', { name: 'Save changes' });
    const saved = page.getByText('Profile saved.', { exact: true });
    for (const [audience, preview] of [
      ['onlyMe', 'Only you can see this.'],
      ['everyone', 'Visible to everyone in Crew, including members who join later.'],
      ['selected', 'Visible to Jamie Crew.'],
    ]) {
      await phoneAudience.selectOption(audience);
      if (audience === 'selected') await page.getByRole('button', { name: 'Done', exact: true }).click();
      await expect(phoneAudience).toHaveAccessibleDescription('Sharing preview: ' + preview);
      await save.click();
      await expect(saved).toBeVisible();
      await expect(phoneAudience).toHaveValue(audience);
      await peer.reload();
      await expect(peer.getByRole('heading', { name: username })).toBeVisible();
      await expect(peer.getByRole('link', { name: phone })).toHaveCount(audience === 'onlyMe' ? 0 : 1);
    }

    await expect(await update({ emailAudience: 'selected' })).toBeOK();
    await expect(await peer.request.patch(`${origin}/api/me`, {
      data: { aboutMe: 'Looking forward to the next meetup.\n'.repeat(24).trim() },
    })).toBeOK();
    await expect(await peer.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body: 'Hello from Jamie', clientId: 'jamie-sharing' },
    })).toBeOK();
    await page.setViewportSize({ width: 390, height: 664 });
    await page.goto(`${origin}/chat`);
    await page.getByRole('log').getByRole('button', { name: 'Jamie Crew', exact: true }).click();
    const popup = page.getByRole('dialog', { name: 'Jamie Crew' });
    await expect(popup.locator(phoneToggle)).toBeChecked();
    await popup.locator(phoneToggle).click();
    await expect(popup.locator(phoneToggle)).not.toBeChecked();
    await expect(popup.locator(emailToggle)).toBeVisible();
    await popup.locator(emailToggle).click();
    await expect(popup.locator(emailToggle)).toBeChecked();
    const toast = popup.locator('.save-toast');
    await expect(toast.getByRole('status')).toHaveText('Contact sharing saved.');
    await popup.evaluate(node => { node.scrollTop = 0; });
    const dismiss = toast.getByRole('button', { name: 'Dismiss notification' });
    const beforeScroll = await boundingBox(dismiss);
    expect(await popup.evaluate(node => {
      node.scrollTop = node.scrollHeight;
      return node.scrollTop;
    })).toBeGreaterThan(0);
    expect((await boundingBox(dismiss)).y).toBeCloseTo(beforeScroll.y, 0);
    await dismiss.click();
    await expect(toast).toHaveCount(0);

    await peer.reload();
    await expect(peer.getByRole('link', { name: email })).toBeVisible();
    await expect(peer.getByRole('link', { name: phone })).toHaveCount(0);
    await page.goto(`${origin}/crew/${id}`);
    await expect(phoneToggle).toBeVisible();
    await expect(phoneToggle).not.toBeChecked();
    await expect(emailToggle).toBeChecked();
    await page.goto(`${origin}/crew/1`);
    await expect(page.getByRole('heading', { name: username })).toBeVisible();
    await expect(page.getByRole('switch', { name: /^Share my/ })).toHaveCount(0);
  } finally {
    await peer.close();
  }
});

app('chat composer shares a meetup in the current conversation and preserves drafts', async ({ app, page, context, appBrowser }) => {
  const origin = await app.configureRoot();
  await signInOperator(context, origin);
  await using peer = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'meetup-picker-peer', 'Meetup Picker Peer');
  const { id: peerId } = await (await peer.request.get(`${origin}/api/me`)).json();
  const { id: senderId } = await (await context.request.get(`${origin}/api/me`)).json();
  const path = `/chat/dm/${peerId}`;
  const messages = `${origin}/api${path}/messages`;
  const meetups = `${origin}/api/meetups`;
  await expect(await peer.request.post(`${origin}/api/chat/dm/${senderId}/messages`, {
    data: { body: 'Where are we going?', clientId: 'picker-reply' },
  })).toBeOK();
  await page.goto(origin + path);
  const history = page.getByRole('log');
  await history.getByText('Where are we going?', { exact: true }).hover();
  await history.getByRole('button', { name: 'Reply to message' }).click();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('A separate reply draft');
  const photo = await page.evaluate(() => document.createElement('canvas').toDataURL('image/png').split(',')[1]);
  await page.locator('input[type=file]').setInputFiles({ name: 'draft.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  const draftsRemain = async () => {
    await expect(draft).toHaveText('A separate reply draft');
    await expect(page.getByAltText('Photo to send')).toBeVisible();
    await expect(page.locator('.chat-reply-draft')).toContainText('Where are we going?');
  };
  await draftsRemain();

  const actions = page.getByRole('button', { name: 'Chat actions' });
  const dialog = page.getByRole('dialog', { name: 'Share a Meetup or Invite' });
  const search = dialog.getByRole('searchbox', { name: 'Search Meetups and Invites' });
  const submit = dialog.getByRole('button', { name: 'Share to Chat' });
  const cancel = dialog.getByRole('button', { name: 'Cancel' });
  const open = async () => {
    await actions.click();
    const share = page.getByRole('button', { name: 'Share a Meetup or Invite', exact: true });
    await expect(share).toBeVisible();
    await share.click();
    await expect(search).toBeFocused();
  };
  await page.route(meetups, route => route.fulfill({ status: 503, json: { message: 'Could not load meetups' } }), { times: 1 });
  await open();
  await expect(dialog.getByRole('alert')).toHaveText('Could not load meetups');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByText('No upcoming meetups or quick invites.')).toBeVisible();
  await expect(submit).toBeDisabled();
  await cancel.click();
  await expect(dialog).toBeHidden();
  await expect(actions).toBeFocused();
  await draftsRemain();

  for (const [title, meetingSpot, date] of [['Saturday Coffee', 'North Cafe', '2099-01-03'],
    ['Sunday Walk', 'West Park', '2099-01-04'], ['Past Coffee', 'Old Cafe', '2000-01-01']]) {
    await expect(await context.request.post(meetups, {
      data: { title, meetingSpot, meetingAddress: title === 'Saturday Coffee' ? '10 Park Avenue' : null,
        startDate: date, endDate: date, durationMinutes: 60 },
    })).toBeOK();
  }
  await open();
  await expect(dialog.getByRole('radio')).toHaveCount(2);
  await search.fill('no match');
  await expect(dialog.getByText('No meetups or quick invites found.')).toBeVisible();
  await search.fill('park avenue');
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  const coffee = dialog.getByRole('radio', { name: /Saturday Coffee.*Finding a Time.*North Cafe.*10 Park Avenue/ });
  await coffee.check();
  await search.fill('Sunday');
  await expect(submit).toBeDisabled();
  await search.fill('North Cafe');
  await expect(coffee).toBeChecked();
  const note = dialog.getByRole('textbox', { name: 'Message (optional)' });
  await note.fill('Want to join me?');
  await page.route(messages, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await expect(await route.fetch()).toBeOK();
    await expect(cancel).toBeDisabled();
    await expect(note).toHaveAttribute('readonly', '');
    await search.press('Escape');
    await expect(dialog).toBeVisible();
    await route.fulfill({ status: 503, json: { message: 'Could not share meetup' } });
  }, { times: 1 });
  const posted = () => page.waitForRequest(request => request.url() === messages && request.method() === 'POST');
  const first = posted();
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText('Could not share meetup');
  await expect(coffee).toBeChecked();
  await expect(note).toHaveValue('Want to join me?');
  const retry = posted();
  await submit.click();
  expect((await retry).postDataJSON()).toEqual((await first).postDataJSON());
  await expect(dialog).toBeHidden();
  await expect(actions).toBeFocused();
  await expect(page).toHaveURL(origin + path);
  await draftsRemain();
  await expect(history.getByRole('link', { name: 'Saturday Coffee' })).toHaveCount(1);
  await expect(history.getByText('Want to join me?', { exact: true })).toBeVisible();
  const crew = await context.request.get(`${origin}/api/chat/crew/messages`);
  await expect(crew).toBeOK();
  expect((await crew.json()).filter((message: { meetupId?: number }) => message.meetupId !== undefined)).toEqual([]);

  for (const destination of ['/chat', '/chat/announcements']) {
    await page.goto(origin + destination);
    await open();
    await dialog.getByRole('radio', { name: /Sunday Walk/ }).check();
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(page).toHaveURL(origin + destination);
    await expect(history.getByRole('link', { name: 'Sunday Walk' })).toBeVisible();
  }
});

app('chat polls preserve the draft, update privately on each device, and show final totals', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using voter = await appBrowser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await createViewer(page, voter, origin, 'poll-ui-voter', 'Poll Voter');
  await Promise.all([page.goto(`${origin}/chat`), voter.goto(`${origin}/chat`)]);
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  const actions = page.getByRole('button', { name: 'Chat actions' });
  const dialog = page.getByRole('dialog', { name: 'Create Poll' });
  const openPoll = async () => {
    await actions.click();
    await page.getByRole('button', { name: 'Create Poll', exact: true }).click();
    await expect(dialog.getByRole('textbox', { name: 'Question' })).toBeFocused();
  };
  await draft.fill('A separate draft');
  await actions.press('Enter');
  const pollAction = page.getByRole('button', { name: 'Create Poll', exact: true });
  const shareMeetup = page.getByRole('button', { name: 'Share a Meetup or Invite', exact: true });
  const upload = page.getByRole('button', { name: 'Upload Image' });
  await expect(pollAction).toBeFocused();
  expect((await boundingBox(pollAction)).y).toBeLessThan((await boundingBox(shareMeetup)).y);
  expect((await boundingBox(shareMeetup)).y).toBeLessThan((await boundingBox(upload)).y);
  expect((await boundingBox(upload)).y).toBeLessThan((await boundingBox(actions)).y);
  await pollAction.press('Tab');
  await expect(shareMeetup).toBeFocused();
  await shareMeetup.press('Tab');
  await expect(upload).toBeFocused();
  await upload.press('Escape');
  await expect(upload).toBeHidden();
  await expect(actions).toBeFocused();
  await actions.click();
  await draft.click();
  await expect(upload).toBeHidden();

  await openPoll();
  await expect(dialog.getByRole('textbox', { name: 'Option 1' })).toHaveValue('Yes');
  await expect(dialog.getByRole('textbox', { name: 'Option 2' })).toHaveValue('No');
  const liveResults = dialog.getByRole('checkbox', { name: 'Show results while voting is open' });
  await expect(liveResults).not.toBeChecked();
  await expect(dialog.getByText('Individual votes aren’t shown to other members.')).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Question' }).fill('Meet on Saturday?');
  await dialog.getByRole('button', { name: 'Create Poll', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(actions).toBeFocused();
  await expect(draft).toHaveText('A separate draft');
  const saturday = (client: Page) => client.getByRole('log').getByRole('listitem').filter({ hasText: 'Meet on Saturday?' });
  await expect(saturday(voter).getByText('Results appear when the poll closes.')).toBeVisible();
  await saturday(voter).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(saturday(voter).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(saturday(page).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'false');
  for (const client of [page, voter]) {
    await expect(saturday(client).getByText('1 vote', { exact: true })).toBeVisible();
    await expect(saturday(client).locator('.chat-poll-bar, .chat-poll-count')).toHaveCount(0);
  }
  const confirmation = page.getByRole('alertdialog', { name: 'Close Poll?' });
  await saturday(page).getByRole('button', { name: 'Close Poll' }).click();
  await confirmation.getByRole('button', { name: 'Close Poll' }).click();
  await expect(saturday(voter).getByRole('button', { name: 'Yes, 1 vote' })).toBeDisabled();
  await expect(saturday(voter).getByRole('button', { name: 'No, 0 votes' })).toBeDisabled();
  await expect(saturday(voter).getByText('Results appear when the poll closes.')).toHaveCount(0);

  await openPoll();
  await dialog.getByRole('textbox', { name: 'Question' }).fill('Pick a venue');
  await dialog.getByRole('textbox', { name: 'Option 1' }).fill('Park');
  const second = dialog.getByRole('textbox', { name: 'Option 2' });
  await second.fill('  PARK ');
  const create = dialog.getByRole('button', { name: 'Create Poll', exact: true });
  await expect(create).toBeDisabled();
  await second.fill('Beach');
  await dialog.getByRole('button', { name: 'Add Option' }).click();
  const third = dialog.getByRole('textbox', { name: 'Option 3' });
  await expect(third).toBeFocused();
  await expect(create).toBeDisabled();
  await dialog.getByRole('button', { name: 'Remove option 3' }).click();
  await expect(third).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Add Option' }).click();
  await third.fill('Trail');
  await liveResults.check();

  await page.route('**/api/chat/crew/messages', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await expect(await route.fetch()).toBeOK();
    await route.fulfill({ status: 503, json: { message: 'Try posting again' } });
  });
  await create.click();
  await expect(dialog.getByText('Try posting again')).toBeVisible();
  await page.unroute('**/api/chat/crew/messages');
  await create.click();
  await expect(dialog).toBeHidden();
  await expect(draft).toHaveText('A separate draft');
  const venue = (client: Page) => client.getByRole('log').getByRole('listitem').filter({ hasText: 'Pick a venue' });
  await expect(venue(page)).toHaveCount(1);
  await expectMessageActions(page, venue(page), ['Reply', 'Copy link', 'Delete']);
  await expect(venue(voter).getByRole('button', { name: 'Close Poll' })).toHaveCount(0);
  await venue(voter).getByRole('button', { name: 'Trail, 0 votes' }).click();
  await expect(venue(voter).getByRole('button', { name: 'Trail, 1 vote' })).toHaveAttribute('aria-pressed', 'true');
  await expect(venue(page).getByRole('button', { name: 'Trail, 1 vote' })).toHaveAttribute('aria-pressed', 'false');
  await venue(voter).getByRole('button', { name: 'Park, 0 votes' }).click();
  await expect(venue(page).getByRole('button', { name: 'Park, 1 vote' })).toBeVisible();
  await venue(voter).getByRole('button', { name: 'Withdraw Vote' }).click();
  await expect(venue(page).getByRole('button', { name: 'Park, 0 votes' })).toBeVisible();
  await venue(voter).getByRole('button', { name: 'Beach, 0 votes' }).click();
  await expect(venue(page).getByRole('button', { name: 'Beach, 1 vote' })).toBeVisible();
  await voter.reload();
  await expect(venue(voter).getByRole('button', { name: 'Beach, 1 vote' })).toHaveAttribute('aria-pressed', 'true');

  await venue(page).getByRole('button', { name: 'Close Poll' }).click();
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(venue(page).getByRole('button', { name: 'Close Poll' })).toBeVisible();
  await venue(page).getByRole('button', { name: 'Close Poll' }).click();
  await confirmation.getByRole('button', { name: 'Close Poll' }).click();
  await expect(venue(voter).getByText('Poll Closed · 1 vote')).toBeVisible();
  await expect(venue(voter).getByRole('button', { name: 'Beach, 1 vote' })).toBeDisabled();
  await expect(venue(voter).getByRole('button', { name: 'Withdraw Vote' })).toHaveCount(0);
});

app('chat keeps a pending photo selection through session verification', async ({ app, page, context }) => {
  await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/chat`);
  const openUpload = async () => {
    await page.getByRole('button', { name: 'Chat actions' }).click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload Image' }).click()]);
    return chooser;
  };
  const chooser = await openUpload();

  const verifying = Promise.withResolvers<void>();
  const allowVerification = Promise.withResolvers<void>();
  await page.route('**/api/me', async route => {
    verifying.resolve();
    await allowVerification.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await verifying.promise;
    await expect(page.getByRole('log', { name: 'Message history' })).toHaveCount(0);
    expect(await chooser.element().evaluate(input => input.isConnected)).toBe(true);
    await chooser.setFiles({
      name: 'starburst.png', mimeType: 'image/png',
      buffer: await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png')),
    });
    await expect(page.getByAltText('Photo to send')).toHaveCount(0);
  } finally {
    allowVerification.resolve();
  }
  await expect(page.getByAltText('Photo to send')).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByRole('button', { name: 'View photo' })).toBeVisible();

  const peerResponse = await context.request.post(`${app.origin}/api/admin/members`, { data: {
    username: 'picker-peer', password, displayName: 'Picker Peer',
  } });
  await expect(peerResponse).toBeOK();
  const previousInput = (await openUpload()).element();
  await page.getByRole('button', { name: 'New Message' }).click();
  await page.getByRole('dialog', { name: 'New Message' }).getByRole('searchbox').fill('Picker Peer');
  await page.getByRole('dialog', { name: 'New Message' }).getByRole('link', { name: 'Picker Peer' }).click();
  await expect(page).toHaveURL(/\/chat\/dm\/[1-9]\d*$/);
  await expect.poll(() => previousInput.evaluate(input => input.isConnected)).toBe(false);
  await expect(page.getByAltText('Photo to send')).toHaveCount(0);

  const expiredInput = (await openUpload()).element();
  await page.route('**/api/me', route => route.fulfill({ status: 401, json: { message: 'Sign in required.' } }), { times: 1 });
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect.poll(() => expiredInput.evaluate(input => input.isConnected)).toBe(false);
  await expect(page.getByAltText('Photo to send')).toHaveCount(0);
});

for (const pngFallback of [false, true]) app(`chat uploads preserve transparency${pngFallback ? ' without WebP encoding' : ''}`, async ({ app, page, context }) => {
  await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/chat`);
  if (pngFallback) await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = function (type, quality) {
      return encode.call(this, type === 'image/webp' ? 'image/png' : type, quality);
    };
  });
  for (const [index, transparent] of [true, false].entries()) {
    const data = await page.evaluate(alpha => {
      const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 20;
      const context = canvas.getContext('2d')!;
      context.fillStyle = 'red'; context.fillRect(40, 0, 20, 20);
      context.fillStyle = alpha ? 'rgba(255, 0, 0, 0.5)' : 'red'; context.fillRect(20, 0, 20, 20);
      if (!alpha) context.fillRect(0, 0, 20, 20);
      return canvas.toDataURL('image/png').split(',')[1];
    }, transparent);
    await page.locator('input[type=file]').setInputFiles({ name: 'alpha.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
    const draft = page.getByAltText('Photo to send');
    await expect(draft).toBeVisible();
    if (pngFallback) await expect(draft).toHaveAttribute('src', new RegExp(`^data:image/${transparent ? 'png' : 'jpeg'};base64,`));
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(draft).toHaveCount(0);
    const photos = page.getByRole('button', { name: 'View photo' });
    await expect(photos).toHaveCount(index + 1);
    const stored = photos.last().locator('img');
    await expect(stored).toBeVisible();
    const alphas = await stored.evaluate(async element => {
      const image = element as HTMLImageElement;
      await image.decode();
      const canvas = document.createElement('canvas'); canvas.width = 60; canvas.height = 20;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return [10, 30, 50].map(x => context.getImageData(x, 10, 1, 1).data[3]);
    });
    expect(alphas).toEqual(transparent ? [0, 128, 255] : [255, 255, 255]);
  }
});

app('chat photo touch gestures open the viewer, add a heart, or open message actions', async ({ app, appBrowser }) => {
  await using mobile = await appBrowser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const { origin } = app;
  await expect(await mobile.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const photo = await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png'));
  await expect(await mobile.request.post(`${origin}/api/chat/crew/messages`, {
    data: { body: 'Photo with actions', clientId: randomUUID(), photo: photo.toString('base64') },
  })).toBeOK();

  const page = await mobile.newPage();
  await page.goto(`${origin}/chat`);
  const photoButton = page.getByRole('button', { name: 'View photo' });
  const image = photoButton.getByAltText('Chat attachment');
  await image.scrollIntoViewIfNeeded();
  const session = await mobile.newCDPSession(page);
  const sheet = page.getByRole('dialog', { name: 'Message Actions' });
  const viewer = page.getByRole('dialog', { name: 'Photo viewer', includeHidden: true });
  async function startPhotoTouch() {
    const box = await boundingBox(image);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    return point;
  }
  const endPhotoTouch = () => session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  async function tapPhoto() {
    await startPhotoTouch();
    await endPhotoTouch();
  }

  const heart = page.getByRole('button', { name: 'Heart, 1 reaction' });
  await tapPhoto();
  const swipe = await startPhotoTouch();
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: swipe.x + 30, y: swipe.y }] });
  await endPhotoTouch();
  await expect(viewer.waitFor({ state: 'visible', timeout: 400 })).rejects.toThrow(/Timeout 400ms exceeded/);
  await expect(heart).toHaveCount(0);

  await tapPhoto();
  await tapPhoto();
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  await expect(viewer).toHaveCount(0);
  await tapPhoto();
  await tapPhoto();
  await expect(viewer.waitFor({ state: 'visible', timeout: 400 })).rejects.toThrow(/Timeout 400ms exceeded/);
  await expect(heart).toHaveAttribute('aria-pressed', 'true');

  await tapPhoto();
  await startPhotoTouch();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Reply', exact: true })).toBeVisible();
  await endPhotoTouch();
  await expect(sheet).toBeVisible();
  await expect(viewer).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
  await expect(sheet).toHaveCount(0);
  await expect(photoButton).toBeFocused();
  await photoButton.tap();
  await expect(viewer).toBeVisible();
  await page.getByRole('button', { name: 'Close photo' }).tap();
  await expect(viewer).toHaveCount(0);
  await expect(photoButton).toBeFocused();
  await photoButton.press('Enter');
  await expect(viewer).toBeVisible();
  await page.getByRole('button', { name: 'Close photo' }).tap();
  await expect(viewer).toHaveCount(0);
  await startPhotoTouch();
  await expect(sheet).toBeVisible();
  await endPhotoTouch();
  await sheet.getByRole('button', { name: 'Edit', exact: true }).tap();
  await expect(page.getByRole('textbox', { name: 'Edit message' })).toBeVisible();
  await photoButton.tap();
  await expect(viewer).toBeVisible();
});

app('chat photos can be removed and viewed without overflow', async ({ app, page, context }) => {
  await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.setViewportSize({ width: 390, height: 700 });
  await page.goto(`${app.origin}/chat`);
  const attach = page.getByRole('button', { name: 'Chat actions' });
  await expect(attach).toHaveAttribute('title', 'Chat actions');
  await expect(attach).toHaveText('');
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await expect(send).toHaveAttribute('title', 'Send');
  await expect(send).toHaveText('');
  await expect(send.locator('svg')).toBeVisible();
  for (const size of [{ width: 1440, height: 900 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(size);
    const editor = (await page.getByRole('textbox', { name: 'Message' }).boundingBox())!;
    expect((await attach.boundingBox())!.x).toBeLessThan(editor.x);
    expect((await page.getByRole('button', { name: 'Send', exact: true }).boundingBox())!.x).toBeGreaterThan(editor.x + editor.width);
  }
  for (const [index, [width, height]] of [[400, 1600], [1600, 400]].entries()) {
    const data = await page.evaluate(([w, h]) => {
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
      canvas.getContext('2d')!.fillRect(0, 0, w, h);
      return canvas.toDataURL('image/png').split(',')[1];
    }, [width, height]);
    await attach.click();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload Image' }).click()]);
    await chooser.setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
    await expect(page.getByAltText('Photo to send')).toBeVisible();
    await page.getByRole('button', { name: 'Remove photo' }).click();
    await expect(page.getByAltText('Photo to send')).toHaveCount(0);
    await page.locator('input[type=file]').setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') });
    if (index === 0) {
      await page.route('**/api/chat/crew/messages', route => route.request().method() === 'POST'
        ? route.fulfill({ status: 503, json: { message: 'Upload failed' } }) : route.fallback());
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(page.getByRole('alert')).toContainText('Upload failed');
      await expect(page.getByAltText('Photo to send')).toBeVisible();
      await page.unroute('**/api/chat/crew/messages');
    }
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('button', { name: 'View photo' })).toHaveCount(index + 1);
    const trigger = page.getByRole('button', { name: 'View photo' }).last();
    await expect(trigger).toBeVisible();
    await trigger.click();
    const viewer = page.getByRole('dialog', { name: 'Photo viewer' });
    const enlarged = viewer.getByAltText('Chat attachment enlarged');
    await expect(enlarged).toBeVisible();
    expect(await page.evaluate(() => document.body.style.overflow)).toBe('hidden');
    for (const size of [{ width: 1440, height: 900 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(size);
      const dimensions = await enlarged.evaluate(element => {
        const rect = element.getBoundingClientRect();
        const dialog = element.closest('dialog')!;
        return { width: rect.width, height: rect.height, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, scroll: dialog.scrollWidth > dialog.clientWidth || dialog.scrollHeight > dialog.clientHeight };
      });
      expect.soft(dimensions.left).toBeGreaterThanOrEqual(size.width * .05 - 1);
      expect.soft(dimensions.top).toBeGreaterThanOrEqual(size.height * .05 - 1);
      expect.soft(dimensions.right).toBeLessThanOrEqual(size.width * .95 + 1);
      expect.soft(dimensions.bottom).toBeLessThanOrEqual(size.height * .95 + 1);
      expect.soft((dimensions.left + dimensions.right) / 2).toBeCloseTo(size.width / 2, 0);
      expect.soft((dimensions.top + dimensions.bottom) / 2).toBeCloseTo(size.height / 2, 0);
      expect(dimensions.width).toBeLessThanOrEqual(size.width * .9 + 1);
      expect(dimensions.height).toBeLessThanOrEqual(size.height * .9 + 1);
      expect(dimensions.width / dimensions.height).toBeCloseTo(width / height, 2);
      expect(dimensions.scroll).toBe(false);
    }
    await enlarged.click();
    await expect(viewer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await trigger.click();
    await viewer.click({ position: { x: 2, y: 2 } });
    await expect(viewer).toHaveCount(0);
    await trigger.click();
    await page.getByRole('button', { name: 'Close photo' }).click();
    await expect(viewer).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  const row = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'View photo' }) }).last();
  const photo = row.getByRole('button', { name: 'View photo' });
  await row.hover();
  await row.getByRole('button', { name: 'Add reaction' }).click();
  await page.getByRole('dialog', { name: 'Add reaction' }).getByRole('button', { name: 'Celebrate' }).click();
  const reaction = row.getByRole('button', { name: 'Celebrate, 1 reaction' });
  await expect(reaction).toHaveAttribute('aria-pressed', 'true');
  await expect(photo).toBeVisible();
  await chooseMessageAction(page, row, 'Edit');
  await row.getByRole('textbox', { name: 'Edit message' }).fill('Photo caption @all');
  await row.getByRole('button', { name: 'Save' }).click();
  const edited = page.getByRole('listitem').filter({ hasText: 'Photo caption @all' });
  await expect(edited.getByText('@all', { exact: true })).toHaveJSProperty('tagName', 'STRONG');
  await expect(edited.getByRole('button', { name: 'View photo' })).toBeVisible();
  await expect(edited.getByRole('button', { name: 'Celebrate, 1 reaction' })).toHaveAttribute('aria-pressed', 'true');
  await chooseMessageAction(page, edited, 'Delete');
  await page.getByRole('alertdialog', { name: 'Delete message?' }).getByRole('button', { name: 'Delete message' }).click();
  const removed = page.getByRole('listitem').filter({ hasText: 'Message Deleted' });
  await expect(removed).toBeVisible();
  await expect(removed.getByRole('button', { name: 'View photo' })).toHaveCount(0);
  await expect(removed.getByRole('group', { name: 'Reactions' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'View photo' })).toHaveCount(1);
});

const desktopPhotoChat = app.extend({ viewport: { width: 1280, height: 720 } });
const mobilePhotoChat = app.extend({ viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true });

for (const [device, conversation, photoChat] of [
  ['desktop', 'crew', desktopPhotoChat],
  ['desktop', 'direct', desktopPhotoChat],
  ['mobile', 'crew', mobilePhotoChat],
  ['mobile', 'direct', mobilePhotoChat],
] as const) {
  photoChat(`${device} ${conversation} chat follows late photos until the reader scrolls up`, async ({ app, page, context, appBrowser }) => {
    const { origin } = app;
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    let thread = 'crew';
    if (conversation === 'direct') {
      const peer = await appBrowser.newContext();
      try {
        await createViewer(context, peer, origin, 'late-photo-peer');
        const { id } = await (await peer.request.get(`${origin}/api/me`)).json();
        thread = `dm/${id}`;
      } finally {
        await peer.close();
      }
    }

    const photo = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 240;
      canvas.height = 480;
      canvas.getContext('2d')!.fillRect(0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    const send = (body: string, attachment?: string) => context.request.post(`${origin}/api/chat/${thread}/messages`, {
      data: { body, clientId: randomUUID(), photo: attachment },
    });
    for (let index = 1; index <= 14; index++) {
      await expect(await send(`Earlier message ${index}`)).toBeOK();
    }

    const releases = [];
    for (const body of ['First photo', 'Latest photo']) {
      const sent = await send(body, photo);
      await expect(sent).toBeOK();
      const { photoUrl } = await sent.json();
      const release = Promise.withResolvers<void>();
      releases.push(release);
      await page.route(`${origin}${photoUrl}`, async route => {
        await release.promise;
        await route.continue();
      });
    }

    try {
      await page.goto(`${origin}/chat${conversation === 'direct' ? `/${thread}` : ''}`, { waitUntil: 'domcontentloaded' });
      const history = page.getByRole('log', { name: 'Message history' });
      const images = history.getByRole('button', { name: 'View photo' }).locator('img');
      await expect(history.getByText('Latest photo', { exact: true })).toBeInViewport();
      const distanceFromBottom = () => history.evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop);
      await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2);
      releases[0].resolve();
      await expect(images.first()).toHaveJSProperty('naturalHeight', 480);
      await expect.poll(distanceFromBottom).toBeLessThanOrEqual(2);

      await history.evaluate(log => { log.scrollTop = 0; });
      await expect(page.getByRole('button', { name: 'Jump to bottom' })).toBeVisible();
      releases[1].resolve();
      await expect(images.last()).toHaveJSProperty('naturalHeight', 480);
      await expect(history.getByText('Earlier message 1', { exact: true })).toBeInViewport();
      expect(await distanceFromBottom()).toBeGreaterThan(2);
    } finally {
      for (const release of releases) release.resolve();
    }
  });
}

app('the touch chat composer adds a line with Enter and sends only when Send is tapped', async ({ app, appBrowser }) => {
  const page = await appBrowser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await page.goto(`${app.origin}/chat`);
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    const attach = page.getByRole('button', { name: 'Chat actions', exact: true });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    const [attachmentBox, draftBox, sendBox] = await Promise.all([attach, draft, send].map(boundingBox));
    expect(attachmentBox.x + attachmentBox.width).toBeLessThan(draftBox.x);
    expect(draftBox.x + draftBox.width).toBeLessThan(sendBox.x);
    await expect(send.locator('svg')).toBeVisible();
    await expect(send).toHaveText('');

    await draft.fill('First line');
    await draft.press('End');
    await draft.press('Enter');
    await page.keyboard.insertText('Second line');
    await expect.poll(() => draft.innerText()).toBe('First line\nSecond line');
    expect(await draft.evaluate(editor => editor.dispatchEvent(new InputEvent('beforeinput', {
      inputType: 'insertParagraph', cancelable: true, bubbles: true,
    })))).toBe(true);
    await expect(draft).toHaveAttribute('enterkeyhint', 'enter');
    await expect(page.getByText('No messages yet.', { exact: true })).toBeVisible();

    await send.tap();
    await expect(draft).toBeEmpty();
    const messages = page.getByRole('log').locator('li p');
    await expect(messages).toHaveCount(1);
    await expect.poll(() => messages.first().textContent()).toBe('First line\nSecond line');
  } finally {
    await page.close();
  }
});

for (const touch of [false, true]) {
  app(`the ${touch ? 'touch' : 'desktop'} chat composer grows, scrolls at its limit, and shrinks after sending`, async ({ app, appBrowser }) => {
    const page = await appBrowser.newPage({ viewport: { width: touch ? 390 : 900, height: 844 }, isMobile: touch, hasTouch: touch });
    try {
      await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await page.goto(`${app.origin}/chat`);
      const draft = page.getByRole('textbox', { name: 'Message', exact: true });
      await expect(draft).toBeVisible();
      const emptyHeight = (await boundingBox(draft)).height;
      expect(parseFloat(await draft.evaluate(editor => getComputedStyle(editor).height))).toBeCloseTo(45, 1);
      await draft.fill('word '.repeat(touch ? 24 : 42).trim());
      expect((await boundingBox(draft)).height).toBeGreaterThan(emptyHeight);
      await draft.fill('First line\nSecond line\nThird line');
      expect((await boundingBox(draft)).height).toBeGreaterThan(emptyHeight);

      await draft.fill('word '.repeat(370).trim());
      expect(await draft.evaluate(editor => getComputedStyle(editor).height)).toBe('160px');
      expect(await draft.evaluate(editor => editor.scrollHeight - editor.clientHeight)).toBeGreaterThan(0);

      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(draft).toBeEmpty();
      expect((await boundingBox(draft)).height).toBe(emptyHeight);
    } finally {
      await page.close();
    }
  });
}

app('the chat composer keeps plain-text edits through a retry and sends a message once', async ({ app, page, context }) => {
  await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/chat`);
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await draft.fill('   ');
  await expect(send).toBeDisabled();
  await draft.press('Enter');
  await expect(page.getByText('No messages yet.', { exact: true })).toBeVisible();

  await draft.fill('HeadTail');
  await draft.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(draft).toHaveText('HeadTail');
  await draft.evaluate(editor => {
    getSelection()!.collapse(editor.firstChild, 4);
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', `${'x'.repeat(1991)}\r\nToo long`);
    clipboardData.setData('text/html', '<strong>Rich text must be ignored</strong>');
    editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
  });
  const body = `Head${'x'.repeat(1991)}\nTail`;
  await expect.poll(() => draft.innerText()).toBe(body);
  await draft.press('z');
  await expect.poll(() => draft.innerText()).toBe(body);

  const path = `${app.origin}/api/chat/crew/messages`;
  await page.route(path, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await expect(await route.fetch()).toBeOK();
    await route.fulfill({ status: 503, json: { message: 'Could not confirm the send.' } });
  });
  await draft.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Could not confirm the send.');
  await expect.poll(() => draft.innerText()).toBe(body);
  await page.unroute(path);
  await send.click();
  await expect(draft).toBeEmpty();
  const messages: { body: string }[] = await (await context.request.get(path)).json();
  expect(messages.map(message => message.body)).toEqual([body]);
  const history = page.getByRole('log');
  await expect.poll(() => history.evaluate(log => log.scrollWidth - log.clientWidth)).toBeLessThanOrEqual(1);
});

app('Crew Chat mention completion preserves nearby spaces and punctuation', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/chat`);
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  const everyone = page.getByRole('option', { name: /Everyone.*@all/ });
  const history = page.getByRole('log');
  async function complete(text: string, offset: number) {
    await draft.fill(text);
    await draft.evaluate((editor, caret) => getSelection()!.collapse(editor.firstChild, caret), offset);
    await expect(everyone).toBeVisible();
    await draft.press('Tab');
  }

  await complete('@al, crew', 3);
  await expect.poll(() => draft.innerText()).toBe('@all, crew');
  await page.keyboard.insertText('!');
  await expect.poll(() => draft.innerText()).toBe('@all!, crew');
  await complete('@al crew', 3);
  await expect.poll(() => draft.innerText()).toBe('@all crew');
  await page.keyboard.insertText('!');
  await expect.poll(() => draft.innerText()).toBe('@all !crew');

  await draft.fill('@al');
  await draft.press('Shift+Enter');
  await page.keyboard.insertText('crew');
  await draft.evaluate(editor => getSelection()!.collapse(editor.firstChild, 3));
  await expect(everyone).toBeVisible();
  await draft.press('Tab');
  await expect.poll(() => draft.innerText()).toBe('@all\ncrew');

  const tail = `.${'x'.repeat(1993)}!`;
  await complete(`@al,${tail}`, 3);
  await expect.poll(() => draft.innerText()).toBe(`@all,${tail}`);
  await expect(everyone).toHaveCount(0);
  await draft.fill('@');
  await expect(everyone).toBeVisible();
  await draft.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await expect(draft).toHaveText('@');
  await draft.press('Enter');
  await expect(draft).toHaveText('@all');
  await expect(everyone).toHaveCount(0);
  await expect(history.getByText('No messages yet.', { exact: true })).toBeVisible();
  await draft.press('Enter');
  await expect(draft).toBeEmpty();
  await expect(history.getByText('@all', { exact: true })).toBeVisible();

  await draft.fill('@nobody');
  await expect(everyone).toHaveCount(0);
  await draft.press('Enter');
  await expect(history.getByText('@nobody', { exact: true })).toBeVisible();
  await draft.fill('@al');
  await expect(everyone).toBeVisible();
  await draft.press('Escape');
  await draft.press('Enter');
  await expect(history.getByText('@al', { exact: true })).toBeVisible();

  await draft.fill('Mobile @al, crew');
  await draft.evaluate(editor => getSelection()!.collapse(editor.firstChild, 'Mobile @al'.length));
  await expect(everyone).toBeVisible();
  const virtualEnter = (isComposing = false) => draft.evaluate((editor, composing) => editor.dispatchEvent(new InputEvent('beforeinput', {
    inputType: 'insertParagraph', bubbles: true, cancelable: true, isComposing: composing,
  })), isComposing);
  await virtualEnter(true);
  await expect(draft).toHaveText('Mobile @al, crew');
  await virtualEnter();
  await expect.poll(() => draft.innerText()).toBe('Mobile @all, crew');
  await expect(everyone).toHaveCount(0);
  await expect(history.getByText(/Mobile/)).toHaveCount(0);
  await virtualEnter();
  await expect(history.getByText(/Mobile/)).toContainText('Mobile @all, crew');
});

app('Crew Chat keeps the mention list inside a short mobile chat panel', async ({ app, appBrowser: browser }) => {
  const { origin } = app;
  const phone = await browser.newPage({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } });
  try {
    await phone.addInitScript(() => {
      Math.random = () => 0;
      Object.defineProperty(Notification, 'permission', { value: 'denied' });
    });
    await expect(await phone.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    const names = ['Aly', 'Bryn', 'Cal', 'Dee', 'Eli'];
    for (const displayName of names) {
      await expect(await phone.request.post(`${origin}/api/admin/members`, {
        data: { username: `short-viewport-${displayName.toLowerCase()}`, displayName, password },
      })).toBeOK();
    }
    await phone.goto(`${origin}/chat`);
    const draft = phone.getByRole('textbox', { name: 'Message', exact: true });
    const reminder = phone.getByRole('complementary', { name: 'Chat notifications' });
    await expect(draft).toBeVisible();
    await expect(reminder).toBeVisible();
    await phone.locator('#root').evaluate(shell => shell.style.setProperty('--chat-viewport-height', '300px'));
    await draft.fill('@');
    const list = phone.getByRole('listbox');
    await expect.poll(() => list.getByRole('option').count()).toBeGreaterThanOrEqual(names.length + 1);
    await expect(list.getByRole('option', { name: /Aly/ })).toBeVisible();
    await expect(reminder).toBeHidden();
    await expect.poll(() => list.evaluate(node => node.clientHeight)).toBeGreaterThanOrEqual(44);
    await expect.poll(() => list.evaluate(node => {
      const panel = node.closest('.chat-surface')!.getBoundingClientRect();
      return Math.floor(node.getBoundingClientRect().top - panel.top);
    })).toBeGreaterThanOrEqual(0);
    await draft.press('ArrowUp');
    const last = list.getByRole('option').last();
    await expect(last).toHaveAttribute('aria-selected', 'true');
    await expect.poll(() => last.evaluate(option => {
      const list = option.parentElement!.getBoundingClientRect();
      return Math.ceil(option.getBoundingClientRect().bottom - list.bottom);
    })).toBeLessThanOrEqual(0);
    const selectedHandle = await last.getByText(/^@/).innerText();
    expect(await draft.evaluate(editor => editor.dispatchEvent(new InputEvent('beforeinput', {
      inputType: 'insertParagraph', cancelable: true, bubbles: true,
    })))).toBe(true);
    await draft.press('Enter');
    await phone.keyboard.insertText('Next line');
    await expect.poll(() => draft.innerText()).toBe('@\nNext line');
    await expect(phone.getByText('No messages yet.', { exact: true })).toBeVisible();

    await draft.fill('@');
    await last.tap();
    await expect(draft).toHaveText(selectedHandle);
    await phone.locator('#root').evaluate(shell => shell.style.removeProperty('--chat-viewport-height'));
    await expect(reminder).toBeVisible();

    await draft.fill('');
    await reminder.getByRole('button', { name: 'Dismiss notification tip' }).click();
    const bio = phone.getByRole('region', { name: 'Add a bio' });
    await expect(bio).toHaveCount(0);
    await phone.reload();
    await expect(bio).toBeVisible();
    await phone.locator('#root').evaluate(shell => shell.style.setProperty('--chat-viewport-height', '300px'));
    await draft.fill('@');
    await expect(bio).toBeHidden();
    await expect(list.getByRole('option', { name: /Aly/ })).toBeVisible();
    await expect.poll(() => list.evaluate(node => {
      const panel = node.closest('.chat-surface')!.getBoundingClientRect();
      return Math.floor(node.getBoundingClientRect().top - panel.top);
    })).toBeGreaterThanOrEqual(0);
    await phone.locator('#root').evaluate(shell => shell.style.removeProperty('--chat-viewport-height'));
    await expect(bio).toBeVisible();
  } finally {
    await phone.close();
  }
});

app('Crew Chat completes mentions at the caret and opens the mentioned member’s profile popup', async ({ app, page, context, appBrowser: browser }) => {
  const { origin } = app;
  const peerContext = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } });
  try {
    await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    const peerLogin = 'private-jordan-account';
    const mention = '@jordan-co';
    const directoryUrl = `${origin}/api/crew`;
    // Connecting to chat can abort the first directory request after its headers arrive.
    const initialDirectory = page.waitForEvent('requestfinished', {
      predicate: request => request.url() === directoryUrl && request.existingResponse()?.ok() === true,
      timeout: 10_000,
    });
    await page.goto(`${origin}/chat`);
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    const suggestions = page.getByRole('listbox');
    await initialDirectory;
    await expect(draft).toBeVisible();
    await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);
    await createViewer(context, peerContext, origin, peerLogin, 'Jördän & Co');
    const peer: { id: number } = await (await peerContext.request.get(`${origin}/api/me`)).json();

    let directoryRequests = 0;
    page.on('request', request => { if (request.url() === directoryUrl) directoryRequests++; });
    await draft.fill('@');
    const jordan = suggestions.getByRole('option').filter({ hasText: 'Jördän & Co' });
    await expect(jordan).toBeVisible();
    await expect(jordan.getByText(mention, { exact: true })).toBeVisible();
    await draft.press('ArrowDown');
    await expect(suggestions.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
    await draft.press('ArrowUp');
    await expect(suggestions.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await draft.pressSequentially('örd');
    await expect(suggestions.getByRole('option')).toHaveCount(1);
    await expect(jordan).toBeVisible();
    expect(directoryRequests).toBe(1);

    await draft.press('Enter');
    await expect(draft).toHaveText(mention);
    const releaseGuard = page.locator('.chat-composer[data-release-editing]');
    await expect(releaseGuard).toHaveCount(1);
    await draft.press('ControlOrMeta+a');
    await draft.press('Backspace');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
    await expect(releaseGuard).toHaveCount(0);

    await draft.fill('@all');
    await expect(suggestions.getByRole('option', { name: /Everyone.*@all/ })).toBeVisible();
    await draft.press('Escape');
    await expect(suggestions).toHaveCount(0);
    await draft.fill('hello@example');
    await expect(suggestions).toHaveCount(0);
    await draft.fill(`@${peerLogin}`);
    await expect(suggestions).toHaveCount(0);
    await draft.fill('@nobody');
    await draft.press('Tab');
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeFocused();

    await draft.fill('Hi 👋 (@ÖrdExtra later');
    await draft.evaluate(editor => getSelection()!.collapse(editor.firstChild, 'Hi 👋 (@Örd'.length));
    await expect(jordan).toHaveAttribute('aria-selected', 'true');
    await draft.press('Tab');
    await expect(draft).toBeFocused();
    await page.keyboard.insertText('friend ');
    await expect(draft).toHaveText(`Hi 👋 (${mention} friend later`);
    await draft.press('Shift+Enter');
    await page.keyboard.insertText('@all');
    await suggestions.getByRole('option', { name: /Everyone.*@all/ }).click();
    await expect(draft).toBeFocused();
    await draft.press('Enter');
    const history = page.getByRole('log');
    await expect(history.getByText(mention, { exact: true })).toBeVisible();
    await expect(history.getByText('@all', { exact: true })).toBeVisible();
    await expect(history.getByRole('button', { name: '@all', exact: true })).toHaveCount(0);
    await draft.fill(`Typed directly: ${mention}. Login text: @${peerLogin}`);
    await draft.press('Enter');
    const typed = history.getByRole('listitem').filter({ hasText: 'Typed directly:' });
    const typedMention = typed.getByText(mention, { exact: true });
    await expect(typed).toContainText(`@${peerLogin}`);
    await expect(typed.getByRole('button', { name: `@${peerLogin}`, exact: true })).toHaveCount(0);
    await typedMention.press('Enter');
    const popup = page.getByRole('dialog', { name: 'Jördän & Co', exact: true });
    const close = popup.getByRole('button', { name: 'Close', exact: true });
    const fullProfile = popup.getByRole('link', { name: 'View Full Profile' });
    await expect(popup).toBeVisible();
    await expect(page).toHaveURL(`${origin}/chat`);
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(popup).toBeHidden();
    await expect(typedMention).toBeFocused();
    await typedMention.click();
    await fullProfile.click();
    await expect(page).toHaveURL(`${origin}/crew/${peer.id}`);
    await expect(page.getByRole('heading', { name: 'Jördän & Co' })).toBeVisible();

    await page.goto(`${origin}/chat/dm/${peer.id}`);
    await draft.fill('@all');
    await expect(suggestions).toHaveCount(0);
    const peerPage = await peerContext.newPage();
    await peerPage.goto(`${origin}/chat`);
    const peerDraft = peerPage.getByRole('textbox', { name: 'Message', exact: true });
    await peerDraft.fill('@all');
    await expect(peerPage.getByRole('option', { name: /Everyone.*@all/ })).toHaveCount(0);
    await peerDraft.fill('@örd');
    await peerPage.getByRole('option').filter({ hasText: 'Jördän & Co' }).tap();
    await expect(peerDraft).toBeFocused();
    await peerPage.keyboard.insertText('here');
    await expect(peerDraft).toHaveText(`${mention} here`);

    const peerMention = peerPage.getByRole('listitem').filter({ hasText: 'Typed directly:' }).getByRole('button', { name: mention, exact: true });
    await peerMention.tap();
    const peerPopup = peerPage.getByRole('dialog', { name: 'Jördän & Co', exact: true });
    await expect(peerPopup.getByRole('link', { name: 'View Full Profile' })).toHaveAttribute('href', `/crew/${peer.id}`);
    await peerPopup.getByRole('button', { name: 'Close', exact: true }).tap();
    await expect(peerPopup).toBeHidden();
    await expect(peerMention).toBeFocused();
    await expect(peerDraft).toHaveText(`${mention} here`);
  } finally {
    await peerContext.close();
  }
});

app('a stale chat tab verifies shared account changes and clears the previous account’s conversation', async ({ app, context, appBrowser: browser }) => {
  const device = await browser.newContext();
  const page = await device.newPage();
  const login = (name: string) => device.request.post(`${app.origin}/api/auth/login`, { data: { username: name, password } });
  try {
    await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    const admin = await (await context.request.get(`${app.origin}/api/me`)).json();
    for (const [name, body] of [['first-chat-account', 'First account only'], ['second-chat-account', 'Second account only']]) {
      await createViewer(context, device, app.origin, name);
      const peer = await (await device.request.get(`${app.origin}/api/me`)).json();
      await expect(await context.request.post(`${app.origin}/api/chat/dm/${peer.id}/messages`, {
        data: { body, clientId: name },
      })).toBeOK();
    }
    await expect(await login('first-chat-account')).toBeOK();
    await page.goto(`${app.origin}/chat/dm/${admin.id}`);
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    const send = page.getByRole('button', { name: 'Send', exact: true });
    await expect(page.getByRole('log').getByText('First account only', { exact: true })).toBeVisible();
    await draft.fill('Draft for the first account');

    await expect(await login('second-chat-account')).toBeOK();
    await send.click();
    await expect(page.getByRole('log').getByText('Second account only', { exact: true })).toBeVisible();
    await expect(page.getByText('First account only', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Draft for the first account', { exact: true })).toHaveCount(0);
    await expect(draft).toBeEmpty();
    const messages: { body: string }[] = await (await device.request.get(`${app.origin}/api/chat/dm/${admin.id}/messages`)).json();
    expect(messages.map(({ body }) => body)).toEqual(['Second account only']);

    await draft.fill('Draft for the second account');
    await device.setOffline(true);
    await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible();
    await expect(page.getByRole('main').getByRole('heading')).toHaveCount(0);
    await expect(send).toBeHidden();
    await expect(await login('first-chat-account')).toBeOK();
    await device.setOffline(false);
    await expect(page.getByRole('log').getByText('First account only', { exact: true })).toBeVisible();
    await expect(page.getByText('Second account only', { exact: true })).toHaveCount(0);
    await expect(draft).toBeEmpty();

    await page.evaluate(() => window.addEventListener('online', event => event.stopImmediatePropagation(), {
      capture: true, once: true,
    }));
    await device.setOffline(true);
    await expect(await device.request.post(`${app.origin}/api/auth/logout`)).toBeOK();
    await device.setOffline(false);
    await expect(page).toHaveURL(/\/login\?next=/);
    await expect(page.getByText('First account only', { exact: true })).toHaveCount(0);

    await signIn(page, 'first-chat-account');
    await expect(page.getByRole('log').getByText('First account only', { exact: true })).toBeVisible();
    const otherTab = await device.newPage();
    await otherTab.goto(`${app.origin}/profile`);
    await otherTab.getByRole('button', { name: 'Sign Out', exact: true }).click();
    await expect(page).toHaveURL(/\/login\?next=/);
    await expect(page.getByText('First account only', { exact: true })).toHaveCount(0);
  } finally {
    await device.close();
  }
});

app('chat rechecks a revoked session while the socket transport remains unavailable', async ({ app, page }) => {
  const origin = app.origin;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await expect(await page.request.post(origin + '/api/chat/crew/messages', {
    data: { body: 'Previously authorized history', clientId: 'transport-outage' },
  })).toBeOK();
  let attempts = 0;
  await page.route('**/api/chat/socket.io/**', route => {
    attempts++;
    return route.abort('connectionfailed');
  });
  await page.goto(origin + '/chat');
  await expect.poll(() => attempts).toBeGreaterThan(1);
  await expect(page.getByRole('log').getByText('Previously authorized history')).toBeVisible();
  await expect(await page.request.post(origin + '/api/auth/logout')).toBeOK();
  await expect(page).toHaveURL(/\/login\?next=/, { timeout: 12_000 });
  await expect(page.getByText('Previously authorized history')).toHaveCount(0);
});

app('a DM becomes unavailable when its recipient is deactivated', async ({ app, page, context, appBrowser: browser }) => {
  const device = await browser.newContext();
  try {
    await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(context, device, app.origin, 'inactive-chat-peer');
    const peer = await (await device.request.get(`${app.origin}/api/me`)).json();
    const path = `${app.origin}/chat/dm/${peer.id}`;
    await expect(await context.request.post(`${app.origin}/api/chat/dm/${peer.id}/messages`, {
      data: { body: 'An existing private message', clientId: 'existing-private-message' },
    })).toBeOK();
    await page.goto(path);
    await expect(page.getByRole('log').getByText('An existing private message', { exact: true })).toBeVisible();
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    await draft.fill('Can you see this?');
    await expect(await context.request.patch(`${app.origin}/api/admin/members/${peer.id}`, {
      data: { active: false },
    })).toBeOK();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('This conversation is unavailable.');
    await expect(page.getByRole('main').getByRole('heading')).toHaveCount(0);
    await expect(page.getByText('An existing private message', { exact: true })).toHaveCount(0);
    await expect(draft).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: peer.displayName, exact: true })).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('alert')).toHaveText('This conversation is unavailable.');
    await expect(draft).toHaveCount(0);
  } finally {
    await device.close();
  }
});

app('privacy and account deletion are public even when session lookup fails', async ({ app, page }) => {
  let sessionRequests = 0;
  await page.route(`${app.origin}/api/me`, route => {
    sessionRequests++;
    return route.fulfill({ status: 503, json: { message: 'Session service unavailable.' } });
  });
  await page.goto(`${app.origin}/terms`);
  await expect(page).toHaveURL(`${app.origin}/terms`);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { name: 'Terms of Service', level: 1 })).toBeVisible();
  await expect(main.getByText('Last updated December 4, 2026')).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Peer support, not professional care' })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Privacy Policy', exact: true })).toHaveAttribute('href', '/privacy');
  await expect(main.getByRole('navigation', { name: 'Virtue Crew information' }).getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
  await page.goto(`${app.origin}/privacy`);
  await expect(page).toHaveURL(`${app.origin}/privacy`);
  await expect(main.getByRole('heading', { name: 'Privacy policy', level: 1 })).toBeVisible();
  await expect(main.getByText(/free and open source under the MIT License/i)).toBeVisible();
  await expect(main.getByRole('link', { name: 'review the source code on GitHub' })).toHaveAttribute('href', 'https://github.com/octadecimal/virtue-crew');
  await expect(main.getByRole('heading', { name: 'Community privacy', level: 2 })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Data privacy', level: 2 })).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Account activity log' })).toBeVisible();
  await expect(main.getByText(/main reason we keep this log is to help prevent abuse.*reports impersonation/i)).toBeVisible();
  await expect(main.getByText(/only crew administrators can review the last 90 days/i)).toBeVisible();
  await expect(main.getByRole('heading', { name: 'Privacy limitations', level: 2 })).toBeVisible();
  await expect(main.getByRole('link', { name: 'virtuecrewapp@gmail.com', exact: true })).toHaveAttribute('href', 'mailto:virtuecrewapp@gmail.com');
  await main.getByRole('link', { name: 'Account deletion', exact: true }).click();
  await expect(page).toHaveURL(`${app.origin}/account-deletion`);
  await expect(main.getByRole('heading', { name: 'Delete your Virtue Crew account', level: 1 })).toBeVisible();
  await expect(main.getByRole('link', { name: 'Sign in to delete your account' })).toHaveAttribute('href', '/login?next=%2Fprofile%23account');
  await expect(main.getByRole('link', { name: 'Email a deletion request' })).toHaveAttribute('href',
    'mailto:virtuecrewapp@gmail.com?subject=Virtue%20Crew%20account%20deletion');
  await expect(main.getByRole('navigation', { name: 'Virtue Crew information' }).getByRole('link', { name: 'Terms of Service' })).toHaveAttribute('href', '/terms');
  await expect(main.getByText(/do not send your password/i)).toBeVisible();
  await page.reload();
  await expect(main.getByRole('heading', { name: 'Delete your Virtue Crew account', level: 1 })).toBeVisible();
  expect(sessionRequests).toBe(0);
  await page.unroute(`${app.origin}/api/me`);
  await main.getByRole('link', { name: 'Back to Virtue Crew' }).click();
  await expect(page).toHaveURL(`${app.origin}/login?next=%2F`);
  await page.goto(`${app.origin}/account-deletion`);
  await main.getByRole('link', { name: 'Sign in to delete your account' }).click();
  await signIn(page, username);
  await expect(page).toHaveURL(`${app.origin}/profile#account`);
  await expect(main.getByRole('heading', { name: 'Account', level: 1 })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Delete my account', exact: true })).toBeVisible();
  await openProfileSection(page, 'Sharing and Privacy');
  await main.getByRole('link', { name: 'Read the privacy policy' }).click();
  await expect(page).toHaveURL(`${app.origin}/privacy`);
  await expect(main.getByRole('heading', { name: 'Privacy policy', level: 1 })).toBeVisible();
  await page.goto(`${app.origin}/crew/open-source`);
  await expect(main.getByRole('heading', { name: 'Shared expectations' })).toBeVisible();
  await main.getByRole('link', { name: 'Read our Terms of Service' }).click();
  await expect(page).toHaveURL(`${app.origin}/terms`);
  await expect(main.getByRole('heading', { name: 'Terms of Service', level: 1 })).toBeVisible();
});

app('Android cold and warm app links retain their destination through sign-in', async ({ app, page }) => {
  const website = 'https://www.virtue-crew.com';
  const sessionLookup = Promise.withResolvers<void>();
  await page.route(`${website}/api/**`, async route => {
    if (route.request().url() === `${website}/api/me`) await sessionLookup.promise;
    await route.fulfill({ status: 401, json: { message: 'Sign in to continue.' }, headers: {
      'Access-Control-Allow-Origin': app.origin, 'Access-Control-Allow-Credentials': 'true',
    } });
  });
  await page.addInitScript(launchUrl => {
    let openLink: ((event: { url: string }) => void) | undefined;
    window.addEventListener('test:android-app-link', event => openLink?.({ url: (event as CustomEvent<string>).detail }));
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [{ name: 'App', methods: [
        { name: 'getLaunchUrl', rtype: 'promise' }, { name: 'addListener' }, { name: 'removeListener', rtype: 'promise' },
      ] }],
      nativePromise: (_plugin: string, method: string) => Promise.resolve(method === 'getLaunchUrl' ? { url: launchUrl } : {}),
      nativeCallback: (_plugin: string, _method: string, options: { eventName: string }, callback: typeof openLink) => {
        if (options.eventName === 'appUrlOpen') openLink = callback;
        return 'app-listener';
      },
    } });
  }, `${website}/meetups/42`);
  try {
    await page.goto(app.origin);
    await expect(page).toHaveURL(`${app.origin}/meetups/42`);
  } finally {
    sessionLookup.resolve();
  }
  await expect(page).toHaveURL(`${app.origin}/login?next=%2Fmeetups%2F42`);
  await page.evaluate(url => window.dispatchEvent(new CustomEvent('test:android-app-link', { detail: url })), `${website}/chat/announcements`);
  await expect(page).toHaveURL(`${app.origin}/login?next=%2Fchat%2Fannouncements`);
});

app('Meetups keeps the list visible and the profile reminder can be dismissed for this tab', async ({ app, page, context }) => {
  await context.addInitScript(() => { Math.random = () => 0; });
  const reminder = page.getByRole('region', { name: 'Finish setting up your account' });
  const name = reminder.getByRole('link', { name: 'Add your display name in Profile' });
  const schedule = page.getByRole('link', { name: 'Set Up Free Time', exact: true });
  const organize = page.getByRole('region', { name: 'Meetup actions' }).getByRole('link', { name: 'Plan a Meetup', exact: true });
  const meetup = page.getByRole('link', { name: /Schedule gate meetup/ });
  const meetups = page.getByRole('navigation').getByRole('link', { name: 'Meetups', exact: true });
  async function returnToMeetups() {
    await Promise.all([
      page.waitForResponse(`${app.origin}/api/me/availability`),
      meetups.click(),
    ]);
    await expect(page.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
  }
  await page.goto(`${app.origin}/meetups`);
  await expect(reminder).toHaveCount(0);
  const blankProfile = async (route: Route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), displayName: ' ' } });
  };
  await page.route('**/api/me', blankProfile, { times: 1 });
  await signIn(page, username);
  await expect(name).toBeVisible();
  await checkMeetupReminder(reminder, reminder.getByRole('button', { name: 'Dismiss setup reminder' }));
  await expect(page.getByRole('heading', { name: 'When are you free?' })).toHaveCount(0);
  await expect(schedule).toBeVisible();
  await expect(organize).toBeVisible();
  await expect(page.getByRole('region', { name: 'No Upcoming Meetups' })).toBeVisible();
  await expect(reminder.getByRole('link')).toHaveCount(1);

  const otherTab = await context.newPage();
  try {
    await otherTab.route('**/api/me', blankProfile);
    await otherTab.goto(`${app.origin}/meetups`);
    const otherReminder = otherTab.getByRole('region', { name: 'Finish setting up your account' });
    const otherSchedule = otherTab.getByRole('link', { name: 'Set Up Free Time', exact: true });
    await otherReminder.getByRole('button', { name: 'Dismiss setup reminder' }).press('Enter');
    await expect(otherReminder).toHaveCount(0);
    await expect(otherTab.getByRole('main')).toBeFocused();
    await expect(otherTab.getByRole('heading', { name: 'When are you free?' })).toBeVisible();
    await expect(otherSchedule).toBeVisible();
    await otherTab.reload();
    await expect(otherSchedule).toBeVisible();
    await expect(otherReminder).toHaveCount(0);
  } finally {
    await otherTab.close();
  }

  await name.click();
  await expect(page).toHaveURL(`${app.origin}/profile#about`);
  await expect(reminder).toHaveCount(0);
  await page.getByLabel('Display name').fill('Crew Admin');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
  await returnToMeetups();
  await expect(page.getByRole('heading', { name: 'When are you free?' })).toBeVisible();
  await expect(schedule).toBeVisible();
  await expect(name).toHaveCount(0);

  await schedule.click();
  await expect(page).toHaveURL(`${app.origin}/free-time`);
  await expect(reminder).toHaveCount(0);
  const now = Date.now();
  const before = new Date(now - 2 * 86_400_000).toISOString().slice(0, 10);
  const later = new Date(now + 2 * 86_400_000).toISOString().slice(0, 10);
  await saveWindow(page, before, '13:00', '14:00');
  await returnToMeetups();
  await expect(schedule).toBeVisible();
  await schedule.click();
  const window = page.getByRole('group', { name: 'Window 1', exact: true });
  await window.getByLabel('Date', { exact: true }).fill(later);
  await saveFreeTime(page);
  await returnToMeetups();
  await expect(reminder).toHaveCount(0);
  await expect(organize).toBeVisible();
  await expect(schedule).toHaveCount(0);
  await organize.click();
  await expect(page.getByRole('heading', { name: 'Plan a Meetup' })).toBeVisible();
  await expect(reminder).toHaveCount(0);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Schedule gate meetup');
  await page.getByLabel('What day?', { exact: true }).fill(later);
  await pickListedTime(page);
  await planButton(page).click();
  await expect(page).toHaveURL(`${app.origin}/meetups`);
  await expect(meetup).toBeVisible();
  await page.getByRole('navigation').getByRole('link', { name: 'Free Time', exact: true }).click();
  await window.getByRole('button', { name: 'Remove window 1' }).click();
  await saveFreeTime(page);
  await returnToMeetups();
  await expect(schedule).toBeVisible();
  await expect(organize).toBeVisible();
  await expect(meetup).toBeVisible();

  await schedule.click();
  await page.getByRole('button', { name: 'Add a Weekly Time' }).click();
  const weekly = page.getByRole('group', { name: 'Weekly window 1', exact: true });
  await weekly.getByRole('checkbox', { name: 'Monday', exact: true }).check();
  await weekly.getByLabel('From', { exact: true }).fill('12:00');
  await weekly.getByLabel('Until', { exact: true }).fill('14:00');
  await saveFreeTime(page);
  await returnToMeetups();
  await expect(reminder).toHaveCount(0);
  await expect(organize).toBeVisible();
  await expect(meetup).toBeVisible();
  await expect(schedule).toHaveCount(0);
  await page.getByRole('navigation').getByRole('link', { name: 'Free Time', exact: true }).click();
  await weekly.getByRole('button', { name: 'Remove weekly window 1' }).click();
  await saveFreeTime(page);
  await returnToMeetups();
  await expect(schedule).toBeVisible();
  await expect(organize).toBeVisible();
  await expect(meetup).toBeVisible();
});

app('the Meetups free-time reminder returns after 24 hours and leaves the setup link available', async ({ app, page }) => {
  await page.addInitScript(() => { Math.random = () => 0; });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const start = Date.now();
  await page.clock.setFixedTime(start);
  await page.goto(`${app.origin}/meetups`);
  const reminder = page.getByRole('heading', { name: 'When are you free?' });
  const setupLink = page.getByRole('link', { name: 'Set Up Free Time', exact: true });
  await expect(reminder).toBeVisible();
  await checkMeetupReminder(page.getByRole('region', { name: 'When are you free?' }), page.getByRole('button', { name: 'Dismiss free time reminder' }));
  expect(await reminder.evaluate((heading) => {
    const pageHeading = document.querySelector('main h1');
    return Boolean(pageHeading && pageHeading.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING);
  })).toBe(true);
  await page.getByRole('button', { name: 'Dismiss free time reminder' }).press('Enter');
  await expect(reminder).toHaveCount(0);
  await expect(setupLink).toBeVisible();
  await expect(setupLink).toBeFocused();
  await expect(page.getByRole('region', { name: 'Meetup actions' }).getByRole('link', { name: 'Plan a Meetup' })).toBeVisible();

  await page.clock.setFixedTime(start + 24 * 60 * 60 * 1000 - 60_000);
  await page.reload();
  await expect(setupLink).toBeVisible();
  await expect(reminder).toHaveCount(0);
  await page.clock.setFixedTime(start + 24 * 60 * 60 * 1000);
  await page.reload();
  await expect(reminder).toBeVisible();
});

app('sober date reminders share a seven-day dismissal and link to the privacy editor', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${origin}/api/me`, { data: { aboutMe: 'A bio', sobrietyDate: null } })).toBeOK();
  const member = await (await page.request.get(`${origin}/api/me`)).json();
  const start = Date.now();
  await page.clock.setFixedTime(start);
  await page.addInitScript(() => { Math.random = () => .99; });
  await page.goto(`${origin}/meetups`);
  const reminder = page.getByRole('region', { name: 'Add a sober date' });
  await expect(reminder).toBeVisible();
  await checkMeetupReminder(reminder, reminder.getByRole('button', { name: 'Dismiss sober date reminder' }), reminder.locator('p'));
  await page.goto(`${origin}/chat`);
  await expect(reminder).toBeVisible();
  await reminder.getByRole('button', { name: 'Dismiss sober date reminder' }).click();
  await expect(reminder).toHaveCount(0);
  const expiry = await page.evaluate(key => Number(localStorage.getItem(key)),
    `virtue-crew:reminder:sobriety:${member.id}:${member.username}`);
  expect(expiry).toBe(start + 7 * 24 * 60 * 60 * 1000);
  await page.goto(`${origin}/meetups`);
  await expect(reminder).toHaveCount(0);
  await page.clock.setFixedTime(expiry);
  await page.reload();
  await expect(reminder).toBeVisible();
  await reminder.getByRole('link', { name: 'Add a sober date in Profile' }).click();
  await expect(page).toHaveURL(/\/profile#privacy$/);
  await page.getByLabel('Sobriety date', { exact: true }).fill('2020-01-01');
  await expect(await page.request.post(`${origin}/api/admin/members/${member.id}/reminders`, { data: { kind: 'sobriety' } })).toBeOK();
  const checked = page.waitForResponse('**/api/me/reminders');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(await (await checked).json()).toMatchObject({ reminder: { kind: 'sobriety' } });
  const popup = page.getByRole('dialog', { name: 'Add your sober date' });
  await expect(popup).toHaveCount(0);
  const saved = page.waitForResponse(response => response.url().endsWith('/api/me') && response.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  expect((await saved).ok()).toBe(true);
  await expect(popup).toHaveCount(0);
  await expect(page.locator('.save-toast').getByRole('status')).toBeVisible();
  await page.getByLabel('Sobriety date', { exact: true }).fill('');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByLabel('Sobriety date', { exact: true })).toHaveValue('');
  await expect(popup).toHaveCount(0);
  await page.getByLabel('Sobriety date', { exact: true }).fill('2020-01-01');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.locator('.save-toast').getByRole('status')).toBeVisible();
  for (const path of ['/meetups', '/chat']) {
    await page.goto(origin + path);
    await expect(reminder).toHaveCount(0);
  }
});

app('the empty-bio reminder is shared between Meetups and Chat and returns after seven days', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${origin}/api/me`, { data: { aboutMe: '', sobrietyDate: '2020-01-01' } })).toBeOK();
  const member: { id: number; username: string } = await (await page.request.get(`${origin}/api/me`)).json();
  const start = Date.now();
  await page.clock.setFixedTime(start);
  await page.addInitScript(() => { Math.random = () => Number(localStorage.getItem('bio-roll') ?? '.5'); });

  await page.goto(`${origin}/meetups`);
  const bio = page.getByRole('region', { name: 'Add a bio' });
  const freeTime = page.getByRole('heading', { name: 'When are you free?' });
  await expect(bio).toBeVisible();
  await checkMeetupReminder(bio, bio.getByRole('button', { name: 'Dismiss bio reminder' }), bio.locator('p'));
  await expect(freeTime).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Set Up Free Time', exact: true })).toBeVisible();
  await expect(bio.getByRole('link', { name: 'Add a bio in Profile' })).toHaveAttribute('href', '/profile#about');
  await bio.getByRole('link', { name: 'Add a bio in Profile' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'About You' })).toBeVisible();
  await page.goBack();
  await page.evaluate(({ key, expired }) => window.dispatchEvent(new StorageEvent('storage', { key, newValue: String(expired) })), {
    key: `virtue-crew:reminder:free-time:${member.id}:${member.username}`,
    expired: start - 1,
  });
  await expect(bio).toBeVisible();
  await expect(freeTime).toHaveCount(0);

  await page.goto(`${origin}/chat`);
  await expect(bio).toBeVisible();
  const notification = page.getByRole('button', { name: 'Dismiss notification tip' });
  await expect(notification).toHaveCount(0);
  await bio.getByRole('button', { name: 'Dismiss bio reminder' }).click();
  await expect(bio).toHaveCount(0);
  await expect(notification).toHaveCount(0);
  await page.evaluate(() => localStorage.setItem('bio-roll', '0'));
  await page.reload();
  await expect(notification).toBeVisible();
  await page.goto(`${origin}/meetups`);
  await expect(bio).toHaveCount(0);
  await expect(freeTime).toBeVisible();

  await page.clock.setFixedTime(start + 7 * 24 * 60 * 60 * 1000);
  await page.evaluate(() => localStorage.setItem('bio-roll', '.5'));
  await page.goto(`${origin}/meetups`);
  await expect(bio).toBeVisible();
  await expect(await page.request.patch(`${origin}/api/me`, { data: { aboutMe: 'Saved bio' } })).toBeOK();
  await page.evaluate(() => localStorage.setItem('bio-roll', '0'));
  await page.reload();
  await expect(bio).toHaveCount(0);
  await expect(freeTime).toBeVisible();
});

app('Meetups stays usable during a delayed or failed schedule check', async ({ app, page }) => {
  const requested = Promise.withResolvers<void>();
  const respond = Promise.withResolvers<void>();
  await page.route('**/api/me/availability', async route => {
    requested.resolve();
    await respond.promise;
    await route.fulfill({ status: 503, json: { message: 'Free time is temporarily unavailable.' } });
  }, { times: 1 });
  await page.goto(`${app.origin}/meetups`);
  await signIn(page, username);
  const schedule = page.getByRole('link', { name: 'Set Up Free Time', exact: true });
  const organize = page.getByRole('region', { name: 'Meetup actions' }).getByRole('link', { name: 'Plan a Meetup', exact: true });
  const emptyList = page.getByRole('region', { name: 'No Upcoming Meetups' });
  try {
    await requested.promise;
    await expect(page.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
    await expect(schedule).toHaveCount(0);
    await expect(organize).toBeVisible();
    await expect(emptyList).toBeVisible();
    respond.resolve();
    await expect(page.getByRole('alert')).toHaveText('Free time is temporarily unavailable.');
  } finally {
    respond.resolve();
  }
  await expect(schedule).toHaveCount(0);
  await expect(organize).toBeVisible();
  await expect(emptyList).toBeVisible();
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(schedule).toBeVisible();
});

async function expectNotificationDescriptions(page: Page, settings: Locator) {
  for (const [label, description] of [
    ['Direct messages', /someone sends you a direct message/i],
    ['Crew chat', /one alert for messages sent close together/i],
    ['Chat mentions', /mentions you or uses @all/i],
    ['Announcements', /Operator posts an announcement/i],
    ['Chat reactions', /reacts to your message in Crew Chat, Announcements, or a direct conversation/i],
    ['Meetup invitations', /new meetup or quick invite.*posted for the crew/i],
    ['Meetup times to vote on', /vote on a new or changed meetup time/i],
    ['Confirmed meetup updates', /confirmed or canceled.*time or location changes.*welcome update.*quick invite.*canceled/i],
    ['RSVPs for meetups I organize', /adds, changes, or removes an RSVP.*adds or withdraws interest.*quick invite/i],
    ['Starting-soon reminders (1 hour)', /one hour before confirmed meetups you organize.*yes.*maybe/i],
    ['Daily check-in reminders', /two reminders to check in with your crew each day/i],
    ['Personal connection reminders', /when a private reminder you set is due/i],
  ] as const) {
    await expect(settings.getByRole('switch', { name: label, exact: true })).toHaveAccessibleDescription(description);
    await expect(settings.getByText(description)).toBeVisible();
  }

  const viewport = page.viewportSize();
  assert.ok(viewport);
  const reminder = settings.getByRole('switch', { name: 'Starting-soon reminders (1 hour)', exact: true });
  const description = settings.getByText(/one hour before confirmed meetups you organize/i);
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: viewport.height });
    const [row, text, toggle] = await Promise.all([
      boundingBox(reminder.locator('..')), boundingBox(description), boundingBox(reminder),
    ]);
    const gap = toggle.x - (text.x + text.width);
    expect(text.x).toBeCloseTo(row.x, 0);
    expect(toggle.x + toggle.width).toBeCloseTo(row.x + row.width, 0);
    expect(gap).toBeGreaterThanOrEqual(16);
    expect(gap).toBeLessThanOrEqual(32);
    expect(await description.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  await page.setViewportSize(viewport);
}

app('Free Time weekdays fill one equal-width row without overlapping remove in the editor and setup', async ({ app, page }) => {
  await expect(await page.request.post(app.origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await expect(await page.request.put(app.origin + '/api/me/availability', {
    data: { windows: [], weekly: [{ days: [1, 3, 5], start: '09:00', end: '11:00', exceptions: [] }] },
  })).toBeOK();

  for (const path of ['/free-time', '/setup']) {
    if (path === '/setup') {
      await expect(await page.request.patch(app.origin + '/api/me', { data: { setupStep: 4 } })).toBeOK();
    }
    await page.goto(app.origin + path);
    const row = page.getByRole('group', { name: 'Weekly window 1', exact: true });
    const days = row.getByRole('group', { name: 'Days of week', exact: true });
    for (const width of [320, 360, 390, 480, 1200]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(days.getByRole('checkbox')).toHaveCount(7);
      const tiles = await days.locator('label').all();
      const boxes = await Promise.all(tiles.map(boundingBox));
      const container = await boundingBox(days);
      const remove = await boundingBox(row.getByRole('button', { name: 'Remove weekly window 1' }));
      for (const box of boxes) {
        expect(Math.abs(box.y - boxes[0].y), `${path} at ${width}: same row`).toBeLessThan(1);
        expect(Math.abs(box.width - boxes[0].width), `${path} at ${width}: equal widths`).toBeLessThan(1);
        expect(box.x).toBeGreaterThanOrEqual(container.x - 1);
        expect(box.x + box.width).toBeLessThanOrEqual(container.x + container.width + 1);
        expect(remove.y + remove.height, `${path} at ${width}: remove above days`).toBeLessThanOrEqual(box.y);
      }
      expect(Math.abs(boxes[0].x - container.x)).toBeLessThan(1);
      expect(Math.abs(boxes[6].x + boxes[6].width - container.x - container.width)).toBeLessThan(1);
      expect(await row.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
    const monday = days.getByRole('checkbox', { name: 'Monday', exact: true });
    await monday.focus();
    await page.keyboard.press('Space');
    await expect(monday).not.toBeChecked();
    await expect(monday).toBeFocused();
  }
});

app('Free Time adds editable presets without replacing same-day windows', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(origin + '/api/me/availability', {
    data: { add: [], remove: [], weekly: [{ days: [2], start: '09:00', end: '11:00', exceptions: [] }] },
  })).toBeOK();

  await page.goto(origin + '/free-time');
  const summary = page.getByRole('region', { name: 'Weekly Schedule Summary' });
  const presets = page.getByRole('group', { name: 'Templates', exact: true });
  const weekday = presets.getByRole('button', { name: 'Weekday Evenings' });
  const weekend = presets.getByRole('button', { name: 'Weekend Mornings' });
  const layouts = new Set<boolean>();
  for (const { width, inlineSize } of [{ width: 320 }, { width: 390 }, { width: 800 }, { width: 800, inlineSize: 240 }]) {
    await page.setViewportSize({ width, height: 844 });
    if (inlineSize) await presets.evaluate((element, size) => { element.style.inlineSize = `${size}px`; }, inlineSize);
    await expect(presets.getByText('Templates', { exact: true })).toBeVisible();
    await expect(presets.getByText('Add a starting point, then adjust the days and times.', { exact: true })).toBeVisible();
    const [group, first, second] = await Promise.all([presets, weekday, weekend].map(boundingBox));
    const gaps = await weekday.evaluate(element => {
      const row = element.parentElement!;
      const style = getComputedStyle(row);
      const scale = row.getBoundingClientRect().width / parseFloat(style.width);
      return { column: parseFloat(style.columnGap) * scale, row: parseFloat(style.rowGap) * scale };
    });
    expect(first.x).toBe(group.x);
    for (const button of [first, second]) {
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.width).toBeLessThan(group.width);
      expect(button.x + button.width).toBeLessThanOrEqual(group.x + group.width);
    }
    const fits = first.width + second.width + gaps.column <= group.width;
    layouts.add(fits);
    if (fits) {
      expect(second.y).toBe(first.y);
      expect(second.x - (first.x + first.width)).toBeCloseTo(gaps.column, 1);
      expect(second.x + second.width).toBeLessThan(group.x + group.width);
    } else {
      expect(second.x).toBe(group.x);
      expect(second.y - (first.y + first.height)).toBeCloseTo(gaps.row, 1);
    }
    for (const button of [weekday, weekend]) {
      await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(button).toHaveCSS('font-weight', '400');
    }
    expect(await presets.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  }
  expect(layouts.size).toBe(2);
  await presets.evaluate(element => element.style.removeProperty('inline-size'));
  const first = page.getByRole('group', { name: 'Weekly window 1', exact: true });
  const second = page.getByRole('group', { name: 'Weekly window 2', exact: true });
  const preset = page.getByRole('group', { name: 'Weekly window 3', exact: true });
  const add = page.getByRole('button', { name: 'Add Another Time', exact: true });
  await expect(page.getByText(/Tuesday.*9.*11 am.*6.*8 pm/)).toBeVisible();
  await add.click();
  await second.getByRole('checkbox', { name: 'Tuesday' }).check();
  await second.getByLabel('From', { exact: true }).fill('18:00');
  await second.getByLabel('Until', { exact: true }).fill('20:00');
  await weekend.click();
  await expect(preset.getByLabel('From', { exact: true })).toHaveValue('09:00');
  await expect(preset.getByRole('checkbox', { name: 'Saturday' })).toBeChecked();
  await preset.getByRole('checkbox', { name: 'Sunday' }).uncheck();
  await preset.getByLabel('From', { exact: true }).fill('23:00');
  await preset.getByLabel('Until', { exact: true }).fill('01:00');

  await expect(first.getByLabel('From', { exact: true })).toHaveValue('09:00');
  const tuesdayRows = summary.locator('tbody').filter({ hasText: 'Tuesday' }).getByRole('row');
  await expect(tuesdayRows).toHaveCount(2);
  await expect(tuesdayRows.nth(0).getByRole('cell')).toHaveText(['9:00 AM', '11:00 AM']);
  await expect(tuesdayRows.nth(1).getByRole('cell')).toHaveText(['6:00 PM', '8:00 PM']);
  const saturdayRow = summary.locator('tbody').filter({ hasText: 'Saturday' }).getByRole('row');
  await expect(saturdayRow.getByRole('cell')).toHaveText(['11:00 PM', '1:00 AM (next day)']);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await summary.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  const addDate = page.getByRole('button', { name: 'Add a Date and Time', exact: true });
  const save = page.getByRole('button', { name: 'Save free time', exact: true });
  expect((await boundingBox(add)).y).toBeGreaterThan((await boundingBox(preset)).y);
  expect((await boundingBox(summary)).y).toBeLessThan((await boundingBox(first)).y);
  expect((await boundingBox(save)).y).toBeGreaterThan((await boundingBox(addDate)).y);
  await save.click();
  await expect(page.getByText('Free time saved.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(tuesdayRows).toHaveCount(2);
  await expect(tuesdayRows.nth(0).getByRole('cell')).toHaveText(['9:00 AM', '11:00 AM']);
  await expect(tuesdayRows.nth(1).getByRole('cell')).toHaveText(['6:00 PM', '8:00 PM']);
  await expect(saturdayRow.getByRole('cell')).toHaveText(['11:00 PM', '1:00 AM (next day)']);
  const availability = await (await page.request.get(origin + '/api/me/availability')).json();
  expect(availability.weekly).toEqual([
    { days: [2], start: '09:00', end: '11:00', exceptions: [] },
    { days: [2], start: '18:00', end: '20:00', exceptions: [] },
    { days: [6], start: '23:00', end: '01:00', exceptions: [] },
  ]);
  expect(availability.windows).toEqual([]);
});

app('setup finishes once and opens Home from a meetup deep link', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const created = await page.request.post(origin + '/api/meetups', {
    data: { title: 'Meetup from Setup', startDate: date, endDate: date, durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  await using viewer = await appBrowser.newPage({ viewport: { width: 320, height: 425 } });
  await createViewer(page, viewer, origin, 'setup-viewer', 'Setup Viewer');
  await expect(await viewer.request.patch(origin + '/api/me', { data: { setupStep: 8, setupSkippedFreeTime: true } })).toBeOK();
  const meetup = '/meetups/' + id + '?from=setup#details';
  const setup = origin + '/setup?' + new URLSearchParams({ next: meetup });
  let completionWrites = 0;
  viewer.on('request', request => {
    if (request.url() === origin + '/api/me' && request.method() === 'PATCH' && request.postDataJSON().setupStep === 0) completionWrites++;
  });
  await viewer.goto(origin + '/profile');
  await viewer.goto(setup);
  await expect(viewer.getByRole('heading', { name: 'Hear about what matters', level: 1 })).toHaveAccessibleDescription('Step 8 of 8');
  await viewer.getByRole('button', { name: 'Finish Setup', exact: true }).click();
  await expect(viewer).toHaveURL(origin + '/');
  const home = viewer.getByRole('heading', { name: 'Home', level: 1 });
  await expect(home).toBeVisible();
  await viewer.reload();
  await expect(home).toBeVisible();
  expect(await (await viewer.request.get(origin + '/api/me')).json()).toMatchObject({ setupStep: 0, setupRequired: false });
  expect(completionWrites).toBe(1);
  const messages = await (await viewer.request.get(origin + '/api/chat/crew/messages')).json();
  expect(messages.filter((message: { senderId?: number }) => message.senderId !== undefined)).toEqual([]);
  await viewer.goBack();
  await expect(viewer).toHaveURL(origin + '/profile');
});

app('Help is protected and discoverable from Profile on mobile', async ({ app, page }) => {
  const { origin } = app;
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto(origin + '/help#meetups');
  await expect(page).toHaveURL(origin + '/login?next=%2Fhelp%23meetups');
  await signIn(page, username);
  await expect(page).toHaveURL(origin + '/help#meetups');
  const help = page.getByRole('heading', { name: 'Help & FAQ', level: 1 });
  await expect(help).toBeVisible();
  await expect(page).toHaveTitle('Help & FAQ · Virtue Crew');
  const mainNav = page.getByRole('navigation', { name: 'Main navigation' });
  const avatar = page.getByRole('banner').getByRole('link', { name: 'Your Profile' });
  const profileSections = page.getByRole('navigation', { name: 'Profile sections' });
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await expect(mainNav.locator('[aria-current]')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Crew sections' })).toHaveCount(0);
  const topics = page.getByRole('navigation', { name: 'Help topics' });
  await expect(topics.getByRole('link')).toHaveCount(6);
  await expect(page.locator('#install-app')).toHaveText('How do I install Virtue Crew from my browser?');
  await expect(page.locator('#create-meetup')).toHaveText('How do I create a meetup?');
  for (const id of ['idea-interest', 'organize-idea', 'interested-invite', 'greet-chat', 'private-message', 'quiet-hours']) {
    await expect(page.locator(`#${id}`)).toHaveCount(1);
  }
  const search = page.getByRole('searchbox', { name: 'Search FAQs' });
  await search.fill('APPLE CALENDAR');
  await expect(topics.getByRole('link')).toHaveText(['Meetups']);
  await expect(page.locator('#meetup-calendar')).toBeVisible();
  await search.fill('no matching example phrase');
  await expect(page.getByRole('status').filter({ hasText: 'No FAQs match your search.' })).toBeVisible();
  const clearSearch = page.getByRole('button', { name: 'Clear search' });
  expect((await boundingBox(clearSearch)).height).toBeGreaterThanOrEqual(44);
  await clearSearch.click();
  await expect(search).toBeFocused();
  await expect(topics.getByRole('link')).toHaveCount(6);
  await search.fill('Announcements');
  await expect(page.locator('#private-message')).toHaveCount(0);
  await page.locator('#find-chat').click();
  await page.getByRole('link', { name: 'how to start a private conversation' }).click();
  await expect(page).toHaveURL(origin + '/help#private-message');
  await expect(page.locator('#private-message')).toBeFocused();
  await expect(search).toHaveValue('');
  await page.goto(origin + '/');
  const tip = page.getByRole('region', { name: 'Today’s Crew Tip' });
  await expect.poll(() => tip.evaluate(node => {
    const feed = document.querySelector('#home-feed');
    return feed !== null && Boolean(feed.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
  })).toBe(true);
  const questionText = await tip.locator('h3').innerText();
  const faqLink = tip.getByRole('link', { name: 'Read in Help' });
  const faqHref = await faqLink.getAttribute('href');
  await faqLink.click();
  await expect(page).toHaveURL(origin + faqHref);
  const faq = page.locator(faqHref!.replace('/help', ''));
  await expect(faq).toHaveText(questionText);
  await expect(faq.locator('..')).toHaveAttribute('open', '');
  await page.goto(origin + '/help#meetups');
  const [firstTopic, secondTopic, thirdTopic] = await topics.getByRole('link').all();
  const [firstBounds, secondBounds, thirdBounds] = await Promise.all([firstTopic, secondTopic, thirdTopic].map(boundingBox));
  expect(firstBounds.height).toBeGreaterThanOrEqual(44);
  expect(secondBounds.y).toBe(firstBounds.y);
  expect(secondBounds.x).toBeGreaterThan(firstBounds.x);
  expect(thirdBounds.x).toBe(firstBounds.x);
  expect(thirdBounds.y).toBeGreaterThan(firstBounds.y);
  await expect(page.getByRole('heading', { name: 'Meetups', exact: true })).toBeFocused();
  await topics.getByRole('link', { name: 'Making Plans' }).press('Enter');
  await expect(page).toHaveURL(origin + '/help#making-plans');
  const plans = page.getByRole('region', { name: 'Making Plans' });
  await expect(plans.getByRole('heading', { name: 'Making Plans' })).toBeFocused();
  await expect(plans.getByRole('heading', { name: 'Making Plans' })).toBeInViewport();
  const question = plans.locator('summary').filter({ hasText: 'How do I add my free time?' });
  const answer = plans.getByRole('link', { name: 'Free Time', exact: true });
  await expect(answer).toBeHidden();
  await question.press('Enter');
  await expect(answer).toBeVisible();
  await question.press('Space');
  await expect(answer).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await question.press('Enter');
  await answer.click();
  await expect(page).toHaveURL(origin + '/free-time');

  await avatar.click();
  await profileSections.getByRole('link', { name: 'Help and FAQ', exact: true }).click();
  await expect(help).toBeVisible();
  await expect(avatar).toHaveAttribute('aria-current', 'page');
  await avatar.click();
  await profileSections.getByRole('link', { name: 'About and the Crew Code', exact: true }).click();
  await expect(page).toHaveURL(origin + '/crew/about');
  await page.goBack();
  await profileSections.getByRole('link', { name: 'Help and FAQ', exact: true }).click();
  await expect(page).toHaveURL(origin + '/help');
  await expect(help).toBeVisible();

  const destinations = await page.getByRole('main').locator('details a').evaluateAll(links =>
    [...new Set(links.map(link => (link as HTMLAnchorElement).href))]);
  for (const destination of destinations) {
    await page.goto(destination);
    await expect(page).toHaveURL(destination);
    await expect(page).toHaveTitle(/ · Virtue Crew$/);
    await expect(page.getByRole('heading', { name: 'Page unavailable' })).toHaveCount(0);
  }
});

app('Help answer links open after sign-in and can be copied or retried', async ({ app, page, context }) => {
  const { origin } = app;
  const question = '/help#add-free-time';
  await page.setViewportSize({ width: 320, height: 660 });
  await page.goto(origin + question);
  await expect(page).toHaveURL(origin + '/login?next=' + encodeURIComponent(question));
  await signIn(page, username);
  await expect(page).toHaveURL(origin + question);

  const plans = page.getByRole('region', { name: 'Making Plans' });
  const freeTime = plans.locator('details').filter({ hasText: 'How do I add my free time?' });
  const summary = freeTime.locator('summary');
  const answer = freeTime.getByRole('link', { name: 'Free Time', exact: true });
  await expect(summary).toBeFocused();
  await expect(summary).toBeInViewport();
  await expect(answer).toBeVisible();
  await summary.press('Space');
  await expect(answer).toBeHidden();

  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
  const copy = plans.getByRole('button', { name: 'Copy link to How do I add my free time?' });
  expect(await controlSize(copy)).toEqual({ width: 44, height: 44 });
  await copy.press('Enter');
  const toast = page.locator('.save-toast');
  await expect(toast).toContainText('Link copied.');
  await expect(summary).toBeFocused();
  await expect(answer).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(origin + question);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();

  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
  });
  const timeZone = '/help#time-zone';
  const copyTimeZone = plans.getByRole('button', { name: 'Copy link to Which time zone does Virtue Crew use?' });
  await copyTimeZone.click();
  await expect(page).toHaveURL(origin + timeZone);
  await expect(plans.locator('summary').filter({ hasText: 'Which time zone does Virtue Crew use?' })).toBeFocused();
  await expect(plans.getByRole('status')).toContainText('Copy the URL from your browser’s address bar.');
  await expect(copyTimeZone).toBeEnabled();
  await expect(answer).toBeVisible();
  await expect(toast).toHaveCount(0);

  await page.evaluate(() => Reflect.deleteProperty(navigator.clipboard, 'writeText'));
  await copyTimeZone.click();
  await expect(toast).toContainText('Link copied.');
  await expect(plans.getByRole('status')).toHaveCount(0);
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(origin + timeZone);
});

app('the last setup step opens Help and resumes before finishing on Home', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await using viewer = await appBrowser.newPage();
  const invitation = await page.request.post(origin + '/api/admin/links', {
    data: { kind: 'invite', recipientName: 'Setup Help Viewer' },
  });
  await expect(invitation).toBeOK();
  const { token } = await invitation.json();
  await expect(await viewer.request.post(origin + '/api/auth/register', {
    data: { token, username: 'setup-help-viewer', password, termsVersion: '2026-12-04' },
  })).toBeOK();
  await expect(await viewer.request.patch(origin + '/api/me', {
    data: { setupStep: 8, displayName: 'Setup Help Viewer' },
  })).toBeOK();
  await viewer.goto(origin + '/');
  await expect(viewer).toHaveURL(origin + '/setup');
  const setup = origin + '/setup?next=%2Fchat';
  await viewer.goto(setup);
  await expect(viewer.getByText('is always in your Profile.', { exact: false })).toBeVisible();
  await viewer.getByRole('link', { name: 'Help & FAQ' }).click();
  await expect(viewer).toHaveURL(origin + '/help');
  await expect(viewer.getByRole('heading', { name: 'Help & FAQ', level: 1 })).toBeVisible();
  expect(await (await viewer.request.get(origin + '/api/me')).json()).toMatchObject({ setupStep: 8, setupRequired: true });
  await viewer.goBack();
  await expect(viewer).toHaveURL(setup);
  await expect(viewer.getByRole('heading', { name: 'Hear about what matters', level: 1 })).toHaveAccessibleDescription('Step 8 of 8');
  await viewer.getByRole('button', { name: 'Finish Setup', exact: true }).click();
  await expect(viewer).toHaveURL(origin + '/');
  await expect(viewer.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
});

app('the Setup Wizard saves progress and preserves optional settings when skipped', async ({ app, page, browserName }) => {
  await page.addInitScript(() => { Object.defineProperty(Notification, 'permission', { value: 'default', configurable: true }); });
  await page.setViewportSize({ width: 320, height: 425 });
  await page.goto(`${app.origin}/profile`);
  await signIn(page, username);
  await expect(page.getByRole('heading', { level: 1, name: username, exact: true })).toBeVisible();
  const profile = await (await page.request.patch(`${app.origin}/api/me`, {
    data: { displayName: 'Original Name', emailAudience: 'onlyMe', shareChat: true, areas: ['Virtual'], aboutMe: 'I like morning walks.' },
  })).json();
  const peer = await (await page.request.post(`${app.origin}/api/admin/members`, {
    data: { username: 'wizard-peer', password, displayName: 'Wizard Peer' },
  })).json();
  expect(peer.username).toBe('wizard-peer');
  const crew: { id: number; displayName: string }[] = await (await page.request.get(`${app.origin}/api/crew`)).json();
  const wizardPeer = crew.find(person => person.displayName === 'Wizard Peer');
  assert.ok(wizardPeer);
  const peerId = wizardPeer.id;
  await expect(await page.request.patch(`${app.origin}/api/me`, {
    data: { phone: '415-555-0106', phoneAudience: 'selected', phoneMemberIds: [peerId] },
  })).toBeOK();
  await expect(await page.request.patch(`${app.origin}/api/me/availability`, {
    data: { add: [], remove: [], weekly: [{ days: [1], start: '11:00', end: '12:00', exceptions: [] }] },
  })).toBeOK();
  await page.reload();

  const heading = page.getByRole('heading', { level: 1 });
  const progress = page.getByRole('progressbar', { name: 'Setup progress' });
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  const skip = page.getByRole('button', { name: 'Skip for Now', exact: true });
  const rerun = page.getByRole('link', { name: 'Rerun Setup Wizard', exact: true });
  const resume = page.getByRole('link', { name: 'Resume setup', exact: true });
  const open = () => rerun.click();
  await openProfileSection(page, 'Account');
  const account = page.getByRole('main');
  const deleteAccount = account.getByRole('button', { name: 'Delete my account', exact: true });
  await expect(rerun).toHaveAccessibleDescription('Walk through your profile, sharing preferences, and availability again.');
  await expect(deleteAccount).toHaveAccessibleDescription(/WARNING: Deleting your account is permanent and cannot be undone\./);
  const [footerBox, rerunBox, deleteBox] = await Promise.all([
    boundingBox(account.locator('footer').filter({ has: rerun })), boundingBox(rerun), boundingBox(deleteAccount),
  ]);
  expect(deleteBox.y).toBeGreaterThan(rerunBox.y + rerunBox.height);
  for (const action of [rerun, deleteAccount]) {
    const { card, content, button } = await action.evaluate(element => {
      const panel = element.closest('section')!;
      const rect = panel.getBoundingClientRect();
      const style = getComputedStyle(panel);
      const left = parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
      const right = parseFloat(style.borderRightWidth) + parseFloat(style.paddingRight);
      const actionRect = element.getBoundingClientRect();
      return {
        card: { x: rect.x, width: rect.width },
        content: { x: rect.x + left, width: rect.width - left - right },
        button: { x: actionRect.x, width: actionRect.width },
      };
    });
    expect(card.x).toBeCloseTo(footerBox.x, 0);
    expect(card.width).toBeCloseTo(footerBox.width, 0);
    expect(button.x).toBeCloseTo(content.x, 0);
    expect(button.width).toBeCloseTo(content.width, 0);
  }
  expect(footerBox.x + footerBox.width).toBeLessThanOrEqual(320);
  await open();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(heading).toBeFocused();
  await expect(heading).toHaveCSS('outline-style', 'none');
  await expect(heading).toHaveAccessibleDescription('Step 1 of 8');
  await expect(progress).toBeVisible();
  await expect(progress).toHaveAttribute('max', '8');
  await expect(progress).toHaveAttribute('value', '1');
  await page.getByRole('link', { name: 'Close setup', exact: true }).click();
  await openProfileSection(page, 'Account');
  await expect(resume).toBeVisible();
  await expect(resume).toHaveAccessibleDescription('Continue the setup wizard from where you left off.');
  await resume.click();
  await expect(heading).toHaveAccessibleDescription('Step 1 of 8');
  const closeSetup = page.getByRole('link', { name: 'Close setup', exact: true });
  await expect(closeSetup).toBeVisible();
  await heading.press('Shift+Tab');
  // WebKit can omit links from its default tab sequence, depending on platform preferences.
  if (browserName === 'webkit') await closeSetup.focus();
  await expect(closeSetup).toBeFocused();
  await expect(closeSetup).toHaveCSS('outline-style', 'solid');
  const features = page.getByRole('region', { name: 'What you can do with Virtue Crew' });
  await expect(features.getByRole('heading', { level: 2 })).toHaveText('What you can do with Virtue Crew');
  const featureHeadings = features.getByRole('heading', { level: 3 });
  await expect(featureHeadings).toHaveText(['Stay Connected', 'Meetups', 'Chat', 'Reach Out', 'Privacy']);
  const stayConnected = features.getByText('Staying connected is one of the most important parts of recovery. Virtue Crew helps us keep in touch and support each other in staying sober.', { exact: true });
  const reachOut = features.getByText('Need someone to talk to? Open Crew to see who is free to call now.', { exact: true });
  const privacy = features.getByText('You choose how much to share. Keep your phone number and email private, or share them with selected members or the whole crew.', { exact: true });
  await expect(features.getByRole('link')).toHaveCount(0);
  await expect(features.getByRole('button')).toHaveCount(0);
  await expect(features.locator('[tabindex]')).toHaveCount(0);
  const welcomeMain = page.getByRole('main', { name: 'Welcome to Virtue Crew.', exact: true });
  const welcome = welcomeMain.getByText('We’re glad you’re here. Virtue Crew is a private, invite-only community for people in recovery who share a connection to Virtue.', { exact: true });
  const connection = welcomeMain.getByText('Whether you’re here to chat, meet up, or simply stay connected, this is a place to find encouragement and support one another along the way.', { exact: true });
  const invitation = welcomeMain.getByText('We encourage you to get involved, make new connections, and be part of the crew. There’s always room for you here.', { exact: true });
  const divider = welcomeMain.getByRole('separator');
  const independence = welcomeMain.getByText('Virtue Crew is independent and is not affiliated with or endorsed by Virtue Recovery Center. No Virtue Recovery Center staff are members or have access to the site.', { exact: true });
  await expect(welcome).toHaveCount(1);
  await expect(divider).toHaveCSS('border-top-width', '1px');
  for (const viewport of [{ width: 320, height: 425 }, { width: 1200, height: 768 }]) {
    await page.setViewportSize(viewport);
    await expect(closeSetup).toBeInViewport({ ratio: 1 });
    await expect(closeSetup).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(closeSetup).toHaveCSS('border-top-width', '0px');
    await expect(closeSetup).toHaveCSS('font-weight', '400');
    const closeBox = await boundingBox(closeSetup);
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    await expect.poll(() => featureHeadings.evaluateAll(headings => {
      const positions = headings.map(heading => heading.getBoundingClientRect());
      return positions.every((row, index) => index === 0 ||
        (row.y > positions[index - 1].bottom && row.x === positions[0].x));
    })).toBe(true);
    await connection.scrollIntoViewIfNeeded();
    await expect(connection).toBeInViewport({ ratio: 1 });
    await independence.scrollIntoViewIfNeeded();
    await expect(independence).toBeInViewport({ ratio: 1 });
    const intro = [welcome, connection, invitation, divider, independence, features];
    const boxes = await Promise.all(intro.map(element => boundingBox(element)));
    for (let index = 1; index < boxes.length; index++) {
      expect(boxes[index].y).toBeGreaterThan(boxes[index - 1].y + boxes[index - 1].height);
    }
    for (const property of ['color', 'text-align', 'margin-top']) {
      await expect(independence).toHaveCSS(property, await connection.evaluate((paragraph, key) =>
        getComputedStyle(paragraph).getPropertyValue(key), property));
    }
    await expect(independence).toHaveCSS('font-size', await page.evaluate(() =>
      `${parseFloat(getComputedStyle(document.documentElement).fontSize) * 0.875}px`));
    await expect(independence).toHaveCSS('font-weight', '700');
    await stayConnected.scrollIntoViewIfNeeded();
    await expect(stayConnected).toBeInViewport({ ratio: 1 });
    await reachOut.scrollIntoViewIfNeeded();
    await expect(reachOut).toBeInViewport({ ratio: 1 });
    await privacy.scrollIntoViewIfNeeded();
    await expect(privacy).toBeInViewport({ ratio: 1 });
    await expect(heading).toBeInViewport();
    await expect(progress).toBeInViewport();
    await expect(next).toBeInViewport();
  }
  await page.setViewportSize({ width: 320, height: 425 });
  await expect(features.getByText('Plan or join an in-person or virtual meetup. Virtue Crew finds where members’ schedules overlap and suggests days and times when the most people can meet.', { exact: true })).toBeVisible();
  await next.press('Enter');
  await expect(heading).toHaveText('The Crew Code');
  await expect(heading).toBeFocused();
  await expect(heading).toHaveCSS('outline-style', 'none');
  await expect(heading).toHaveAccessibleDescription('Step 2 of 8');
  await expect(progress).toHaveAttribute('value', '2');
  const crewCode = page.getByRole('main', { name: 'The Crew Code' });
  await heading.press('Tab');
  await expect(crewCode).toBeFocused();
  await expect(crewCode).toHaveCSS('outline-style', 'solid');
  await expect(crewCode.getByRole('heading', { level: 2 })).toHaveText([
    'Keep it in the crew.', 'Speak from experience.', 'Respect each other.',
    'Come as you are.', 'Protect the space.', 'Know our limits.',
  ]);
  await expect.poll(() => crewCode.getByRole('heading', { level: 2 }).evaluateAll(headings =>
    headings.every(heading => heading.closest('.panel')?.querySelector(':scope > h2 > svg[aria-hidden="true"]') &&
      heading.closest('.panel')!.contains(heading)))).toBe(true);
  await expect(crewCode.getByText('This is our space. Let’s keep it a place where everyone feels comfortable, respected, and supported.', { exact: true })).toBeVisible();
  await expect(crewCode.getByText('Respect each other’s privacy. Don’t share screenshots, conversations, or personal information outside the crew. While confidentiality is a shared expectation, it cannot be guaranteed. Be mindful of what you choose to share.', { exact: true })).toBeVisible();
  const lastRule = crewCode.getByText('We’re peers, not professionals acting in a clinical capacity. The crew is not a substitute for treatment, medical advice, or emergency support.', { exact: true });
  await lastRule.scrollIntoViewIfNeeded();
  await expect(lastRule).toBeInViewport({ ratio: 1 });
  await expect(next).toBeInViewport({ ratio: 1 });
  await expect(skip).toHaveCount(0);
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(heading).toHaveText('Welcome to Virtue Crew.');
  await page.getByRole('link', { name: 'Close setup', exact: true }).click();
  await openProfileSection(page, 'Account');
  await resume.click();
  await expect(heading).toHaveText('The Crew Code');
  await next.click();
  await expect(heading).toHaveAccessibleDescription('Step 3 of 8');
  const name = page.getByRole('textbox', { name: 'Display name' });
  await expect(name).toHaveValue(profile.displayName);
  await name.fill('Saved Name');
  await next.click();
  await expect(heading).toHaveAccessibleDescription('Step 4 of 8');
  await expect(progress).toHaveAttribute('value', '4');
  await expect(heading).toHaveText('When are you usually free?');
  const promise = page.getByText('We use this to suggest meetup times that suit the most people. Your exact hours stay private, and you always choose whether to go.', { exact: true });
  const weeklySchedule = page.getByRole('region', { name: 'Every Week' });
  const datedHours = page.getByRole('region', { name: 'Just One Day' });
  await expect(weeklySchedule.getByRole('button', { name: 'Add Another Time' })).toBeVisible();
  await expect(weeklySchedule.getByText('The same hours, repeating. Free on Tuesday from 9–11 am and 6–8 pm? Add two weekly windows and select Tuesday in each.', { exact: true })).toBeVisible();
  await expect(datedHours.getByRole('button', { name: 'Add a Date and Time' })).toBeVisible();
  await expect(datedHours.getByText('Like this Saturday afternoon.', { exact: true })).toBeVisible();
  for (const viewport of [{ width: 320, height: 425 }, { width: 1200, height: 768 }]) {
    await page.setViewportSize(viewport);
    await promise.scrollIntoViewIfNeeded();
    await expect(promise).toBeInViewport({ ratio: 1 });
    await expect(skip).toBeInViewport({ ratio: 1 });
    await expect(next).toBeInViewport();
  }
  await page.setViewportSize({ width: 320, height: 425 });
  await page.getByRole('link', { name: 'Close setup', exact: true }).click();
  await expect(page).toHaveURL(`${app.origin}/profile#about`);
  await expect(page.getByRole('textbox', { name: 'Display name' })).toHaveValue('Saved Name');
  await openProfileSection(page, 'Account');
  await resume.click();
  await expect(heading).toHaveAccessibleDescription('Step 4 of 8');
  await expect(progress).toHaveAttribute('value', '4');
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(heading).toHaveAccessibleDescription('Step 3 of 8');
  await expect(progress).toHaveAttribute('value', '3');
  await next.click();
  await expect(page.getByRole('checkbox', { name: 'Monday' })).toBeChecked();
  await expect(weeklySchedule.getByRole('button', { name: 'Weekdays', exact: true })).toHaveCount(0);
  await expect(weeklySchedule.getByRole('button', { name: 'Change one date', exact: true })).toHaveCount(0);
  await skip.click();
  await expect(page.getByRole('checkbox', { name: 'Virtual' })).toBeChecked();
  expect(await (await page.request.get(`${app.origin}/api/me`)).json()).toMatchObject({ setupSkippedFreeTime: true });
  await page.getByRole('checkbox', { name: 'Virtual' }).uncheck();
  await skip.click();
  await expect(page.getByText('Your phone number and email are optional. You choose who can see each one. You can change these choices anytime in your Profile Settings.', { exact: true })).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Who can see my phone number?', exact: true })).toHaveValue('selected');
  await expect(page.getByText('Sharing preview: Visible to Wizard Peer.')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Who can see my email?', exact: true })).toHaveValue('onlyMe');
  for (const width of [320, 1200]) {
    await page.setViewportSize({ width, height: 425 });
    for (const [name, question] of [['Phone number', 'Who can see my phone number?'], ['Email address', 'Who can see my email?']]) {
      const field = await boundingBox(page.getByRole('textbox', { name, exact: true }));
      const audience = await boundingBox(page.getByRole('combobox', { name: question, exact: true }));
      expect(audience.y - (field.y + field.height), name + ' gap at ' + width + 'px').toBeGreaterThanOrEqual(10);
    }
  }
  await page.setViewportSize({ width: 320, height: 425 });
  await expect(page.getByRole('switch', { name: 'Show when I’m available to call' })).toBeChecked();
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { shareChat: false } })).toBeOK();

  const patchStarted = Promise.withResolvers<void>();
  const releasePatch = Promise.withResolvers<void>();
  await page.route('**/api/me', async route => {
    patchStarted.resolve();
    await releasePatch.promise;
    await route.continue();
  }, { times: 1 });
  try {
    await next.click();
    await patchStarted.promise;
    const pendingClose = page.getByRole('button', { name: 'Close setup', exact: true });
    await expect(pendingClose).toBeDisabled();
    await expect(pendingClose).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(pendingClose).toHaveCSS('border-top-width', '0px');
  } finally {
    releasePatch.resolve();
  }
  await expect(heading).toHaveAccessibleDescription('Step 7 of 8');
  await expect(progress).toHaveAttribute('value', '7');
  await expect(page.getByText('Only crew members can see your bio. You can leave this blank for now. You can add or edit your bio anytime in your Profile Settings.')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'About Me' })).toHaveValue('I like morning walks.');
  const zone = page.getByLabel('Time Zone', { exact: true });
  await expect(zone).toHaveValue(pacificZone);
  await zone.selectOption('America/New_York');
  await expect(skip).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'About Me' }).fill('Saved bio draft');
  await next.click();
  await expect(heading).toHaveText('Hear about what matters');
  await expect(heading).toHaveAccessibleDescription('Step 8 of 8');
  await expect(progress).toHaveAttribute('value', '8');
  await page.getByRole('link', { name: 'Close setup', exact: true }).click();
  await openProfileSection(page, 'Account');
  await resume.click();
  await expect(heading).toHaveText('Hear about what matters');
  await expect(heading).toHaveAccessibleDescription('Step 8 of 8');
  await page.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(page.getByRole('switch')).toHaveCount(13);
  await expectNotificationDescriptions(page, page.getByRole('region', { name: 'Hear about what matters', exact: true }));
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
  await expect(page).toHaveURL(`${app.origin}/`);

  const saved = await (await page.request.get(`${app.origin}/api/me`)).json();
  expect(saved).toMatchObject({
    displayName: 'Saved Name', areas: ['Virtual'], aboutMe: 'Saved bio draft', phoneMemberIds: [peerId], shareChat: false,
    homeTimeZone: 'America/New_York',
  });
  const availability = await (await page.request.get(`${app.origin}/api/me/availability`)).json();
  expect(availability.weekly).toEqual([{ days: [1], start: '11:00', end: '12:00', exceptions: [] }]);

  await page.goto(`${app.origin}/setup/foo`);
  await expect(page.getByRole('main').getByRole('heading', { name: 'Page unavailable' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main navigation' })).toBeVisible();
});

app('setup resumes at the shown step for every stored step', async ({ app, page }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const heading = page.getByRole('heading', { level: 1 });
  const free = 'When are you usually free?';
  const stored: [object, string, number][] = [
    [{ setupStep: 1 }, 'Welcome to Virtue Crew.', 1],
    [{ setupStep: 1, setupAtCrewCode: true }, 'The Crew Code', 2],
    [{ setupStep: 2 }, 'What should the crew call you?', 3],
    [{ setupStep: 3 }, free, 4],
    [{ setupStep: 4 }, free, 4],
    [{ setupStep: 5 }, 'Where would you like to meet?', 5],
    [{ setupStep: 6 }, 'Choose what you share', 6],
    [{ setupStep: 7 }, 'Tell the crew a little about you', 7],
    [{ setupStep: 8 }, 'Hear about what matters', 8],
  ];
  for (const [data, title, step] of stored) {
    await expect(await page.request.patch(`${api}/me`, { data })).toBeOK();
    await page.goto(`${app.origin}/setup`);
    await expect(heading).toHaveText(title);
    await expect(heading).toHaveAccessibleDescription(`Step ${step} of 8`);
  }
});

app('the time zone field lists United States zones first and keeps the saved value selected', async ({ app, page }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${api}/me`, { data: { setupStep: 7 } })).toBeOK();
  const zone = page.getByLabel('Time Zone', { exact: true });
  app.setMemberValue(username, 'home_time_zone', 'America/Los_Angeles');
  await page.goto(`${app.origin}/setup`);
  await expect(zone).toHaveValue('America/Los_Angeles');
  const choices = await zone.locator('option').count();
  for (const [saved, label] of [['US/Pacific', 'Pacific'], ['PST8PDT', 'Pacific']]) {
    app.setMemberValue(username, 'home_time_zone', saved);
    await page.goto(`${app.origin}/setup`);
    await expect(zone).toHaveValue(saved);
    await expect(zone.locator('option:checked')).toHaveText(label);
    await expect(zone.locator('option')).toHaveCount(choices);
  }
  for (const [saved, label] of [['America/Phoenix', 'Arizona'], ['Europe/London', 'Europe/London'], ['Mars/Olympus_Mons', 'Mars/Olympus_Mons']]) {
    app.setMemberValue(username, 'home_time_zone', saved);
    await page.goto(`${app.origin}/setup`);
    await expect(zone).toHaveValue(saved);
    await expect(zone.locator('option:checked')).toHaveText(label);
    await expect(zone.locator('optgroup').first().locator('option')).toHaveText(
      ['Eastern', 'Central', 'Mountain', 'Arizona', 'Pacific', 'Alaska', 'Hawaii']);
  }
  app.setMemberValue(username, 'home_time_zone', 'US/Pacific');
  await page.goto(`${app.origin}/setup`);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hear about what matters');
  expect(await (await page.request.get(`${api}/me`)).json()).toMatchObject({ homeTimeZone: 'US/Pacific' });

  await page.goto(`${app.origin}/profile#about`);
  await expect(zone).toHaveValue('US/Pacific');
  await page.getByLabel('About Me', { exact: true }).fill('Untouched zone');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
  expect(await (await page.request.get(`${api}/me`)).json()).toMatchObject({ homeTimeZone: 'US/Pacific', aboutMe: 'Untouched zone' });

  app.setMemberValue(username, 'home_time_zone', 'Mars/Olympus_Mons');
  await page.reload();
  await expect(zone).toHaveValue('Mars/Olympus_Mons');
});

app('an admin can show setup on a completed member’s next app open or sign-in', async ({ app, page, appBrowser: browser }) => {
  const member = await browser.newPage();
  const { origin } = app;
  const destination = `${origin}/crew?from=setup#crew`;
  const login = 'setup-peer';
  try {
    await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(page, member, origin, login, 'Setup Peer');
    await expect(await member.request.patch(`${origin}/api/me`, {
      data: { aboutMe: 'Saved bio', email: 'peer@example.com', emailAudience: 'everyone', areas: ['Virtual'] },
    })).toBeOK();
    await member.goto(destination);
    await expect(member.getByRole('heading', { name: 'Crew', exact: true })).toBeVisible();

    await page.goto(`${origin}/admin/actions`);
    const row = page.getByRole('listitem').filter({ hasText: '@' + login });
    const schedule = row.getByRole('button', { name: 'Show setup' });
    await row.locator('summary').click();
    const feedback = page.getByRole('status').filter({ hasText: 'Setup will open for Setup Peer the next time they open the app.' });
    await expect(schedule).toBeVisible();
    await schedule.click();
    await expect(feedback).toBeVisible();
    await expect(member.getByRole('heading', { name: 'Crew', exact: true })).toBeVisible();

    await member.getByRole('link', { name: 'Your Profile' }).click();
    await openProfileSection(member, 'About You');
    await member.getByRole('button', { name: 'Save changes' }).click();
    await expect(member.getByRole('status').filter({ hasText: 'Profile saved.' })).toBeVisible();
    await expect(member).toHaveURL(`${origin}/profile#about`);
    const heading = member.getByRole('heading', { level: 1 });
    await member.goto(destination);
    await expect(heading).toHaveText('Welcome to Virtue Crew.');
    await expect(heading).toHaveAccessibleDescription('Step 1 of 8');
    const next = member.getByRole('button', { name: 'Continue', exact: true });
    await next.click();
    await next.click();
    await expect(member.getByRole('textbox', { name: 'Display name' })).toHaveValue('Setup Peer');
    await member.getByRole('link', { name: 'Close setup' }).click();
    await expect(member).toHaveURL(`${origin}/profile#about`);
    await member.reload();
    await openProfileSection(member, 'Account');
    const resume = member.getByRole('link', { name: 'Resume setup' });
    await resume.click();
    await expect(heading).toHaveAccessibleDescription('Step 3 of 8');
    await skipOptionalSetup(member, 3);
    await expect(member).toHaveURL(`${origin}/`);
    const saved = await (await member.request.get(`${origin}/api/me`)).json();
    expect(saved).toMatchObject({ setupStep: 0, displayName: 'Setup Peer', aboutMe: 'Saved bio',
      email: 'peer@example.com', emailAudience: 'everyone', areas: ['Virtual'] });
    await member.reload();
    await expect(member.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();

    await expect(await member.request.post(`${origin}/api/auth/logout`)).toBeOK();
    await schedule.click();
    await expect(feedback).toBeVisible();
    await member.goto(destination);
    await signIn(member, login);
    await expect(heading).toHaveText('Welcome to Virtue Crew.');
    await expect(heading).toHaveAccessibleDescription('Step 1 of 8');
  } finally {
    await member.close();
  }
});

app('the Setup Wizard pins progress and actions while long step content scrolls', async ({ app, page }) => {
  await expect(await page.request.post(app.origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(app.origin + '/api/me', { data: { setupStep: 4 } })).toBeOK();
  const weekly = Array.from({ length: 5 }, (_, index) => ({
    days: [index + 1], start: '10:00', end: '11:00', exceptions: [],
  }));
  await expect(await page.request.put(app.origin + '/api/me/availability', { data: { weekly, windows: [] } })).toBeOK();

  for (const viewport of [{ width: 320, height: 425 }, { width: 1200, height: 768 }, { width: 667, height: 300 }]) {
    await page.setViewportSize(viewport);
    await page.goto(app.origin + '/setup');
    const heading = page.getByRole('heading', { name: 'When are you usually free?' });
    const step = page.getByText('Step 4 of 8', { exact: true });
    const progress = page.getByRole('progressbar', { name: 'Setup progress' });
    const back = page.getByRole('button', { name: 'Back', exact: true });
    const skip = page.getByRole('button', { name: 'Skip for Now', exact: true });
    const next = page.getByRole('button', { name: 'Continue', exact: true });
    const pinned = [heading, step, progress, back, skip, next];
    await expect(heading).toBeFocused();
    const initialBoxes = [];
    for (const element of pinned) {
      await expect(element).toBeInViewport({ ratio: 1 });
      initialBoxes.push(await boundingBox(element));
    }
    const last = page.getByRole('region', { name: 'Just One Day' }).getByRole('button', { name: 'Add a Date and Time' });
    await expect(last).not.toBeInViewport();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    for (const [index, element] of pinned.entries()) {
      await expect(element).toBeInViewport({ ratio: 1 });
      expect(await boundingBox(element)).toEqual(initialBoxes[index]);
    }
    if (viewport.width === 320) {
      const lastWeekly = page.getByRole('group', { name: 'Weekly window 5' });
      const overnight = page.getByText('An earlier end time continues into the next day.', { exact: true });
      await expect(overnight).toHaveCount(0);
      await lastWeekly.getByLabel('Until').fill('09:00');
      await expect(overnight).toBeVisible();
      await lastWeekly.getByLabel('Until').fill('10:00');
      await expect(overnight).toHaveCount(0);
      await next.click();
      await expect(page.getByText('Weekly window 5 needs different start and end times.')).toBeInViewport();
    }
    await back.click();
    await expect(page.getByRole('heading', { name: 'What should the crew call you?' })).toBeFocused();
    if (viewport.width === 320) {
      await page.evaluate(() => {
        Object.defineProperty(window.visualViewport, 'height', { value: 260, configurable: true });
        window.visualViewport!.dispatchEvent(new Event('resize'));
      });
      await expect.poll(async () => {
        const { y, height } = await boundingBox(next);
        return y + height;
      }).toBeLessThanOrEqual(260);
    }
  }
});

app('the Setup Wizard preloads a profile photo and saves changes when the bio step is submitted', async ({ app, page }) => {
  await expect(await page.request.post(app.origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const [jpeg, png] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Expected a canvas context');
    ctx.fillStyle = '#008888';
    ctx.fillRect(0, 0, 160, 160);
    const existing = canvas.toDataURL('image/jpeg').split(',')[1];
    canvas.width = 320;
    canvas.height = 200;
    ctx.fillStyle = '#dd8855';
    ctx.fillRect(0, 0, 320, 200);
    return [existing, canvas.toDataURL().split(',')[1]];
  });
  const profile = () => page.request.get(app.origin + '/api/me').then(response => response.json());
  await expect(await page.request.patch(app.origin + '/api/me', {
    data: { photo: jpeg, aboutMe: 'Original bio', setupSkippedFreeTime: true },
  })).toBeOK();
  const original = await profile();
  const photo = page.getByRole('group', { name: 'Profile photo' });
  const preview = photo.locator('img');
  const bio = page.getByRole('textbox', { name: 'About Me' });
  const next = page.getByRole('button', { name: 'Continue', exact: true });
  const finish = page.getByRole('button', { name: 'Finish Setup', exact: true });
  async function openBio() {
    await expect(await page.request.patch(app.origin + '/api/me', { data: { setupStep: 7 } })).toBeOK();
    await page.goto(app.origin + '/setup');
  }
  await openBio();
  await expect(photo.getByText('Only crew members can see your photo.')).toBeVisible();
  await expect(preview).toHaveAttribute('src', original.photoUrl);
  await expect(photo.getByText(/If you don’t have a photo, we’ll show your initials/)).toBeVisible();
  const input = photo.locator('input[type=file]');
  await input.setInputFiles({ name: 'plain.txt', mimeType: 'text/plain', buffer: Buffer.from('text') });
  await expect(photo.getByText(/Choose a JPEG, PNG, WebP, or AVIF/)).toBeVisible();
  const replacement = { name: 'replacement.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
  await input.setInputFiles(replacement);
  await expect(preview).toHaveAttribute('src', /^data:image[/]jpeg;base64,/);
  await expect.poll(() => preview.evaluate(node => {
    const img = node as HTMLImageElement;
    return [img.naturalWidth, img.naturalHeight];
  })).toEqual([160, 160]);
  await expect(page.getByRole('button', { name: 'Skip for Now' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Close setup', exact: true }).click();
  await expect(page).toHaveURL(app.origin + '/profile#about');
  expect(await profile()).toMatchObject({ photoUrl: original.photoUrl, aboutMe: 'Original bio' });

  await openProfileSection(page, 'Account');
  await page.getByRole('link', { name: 'Resume setup', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Tell the crew a little about you' })).toBeFocused();
  await input.setInputFiles(replacement);
  await expect(preview).toHaveAttribute('src', /^data:image[/]jpeg;base64,/);
  await bio.fill('Updated bio');
  await next.click();
  await finish.click();
  await expect(page).toHaveURL(app.origin + '/');
  const updated = await profile();
  expect(updated.photoUrl).toMatch(/^[/]api[/]crew[/]/);
  expect(updated.photoUrl).not.toBe(original.photoUrl);
  expect(updated.aboutMe).toBe('Updated bio');

  await openBio();
  await expect(preview).toHaveAttribute('src', updated.photoUrl);
  const bioRequest = page.waitForRequest(request => request.url().endsWith('/api/me') && request.method() === 'PATCH');
  await next.click();
  expect((await bioRequest).postDataJSON()).toEqual({ setupStep: 8 });
  await finish.click();
  await expect(page).toHaveURL(app.origin + '/');
  expect((await profile()).photoUrl).toBe(updated.photoUrl);

  await openBio();
  await photo.getByRole('button', { name: 'Remove' }).click();
  await expect(preview).toHaveCount(0);
  await next.click();
  await finish.click();
  await expect(page).toHaveURL(app.origin + '/');
  expect(await profile()).toMatchObject({ photoUrl: null, aboutMe: 'Updated bio' });

  await openBio();
  await expect(photo.getByText('E', { exact: true })).toBeVisible();
  await bio.fill('');
  await next.click();
  await finish.click();
  await expect(page).toHaveURL(app.origin + '/');
  expect(await profile()).toMatchObject({ photoUrl: null, aboutMe: '' });
});

async function setFreeNow(client: BrowserContext, origin: string, free: boolean) {
  const now = Date.now();
  await expect(await client.request.put(`${origin}/api/me/availability`, {
    data: { weekly: [], windows: free ? [{ start: new Date(now - 60_000).toISOString(), end: new Date(now + 600_000).toISOString() }] : [] },
  })).toBeOK();
}

async function crewPeer(admin: BrowserContext, peer: BrowserContext, origin: string, login: string, displayName: string,
  { free = false, phone = '' } = {}) {
  await createViewer(admin, peer, origin, login, displayName);
  await expect(await peer.request.patch(`${origin}/api/me`, {
    data: { shareChat: true, phone, phoneAudience: phone ? 'everyone' : 'onlyMe' },
  })).toBeOK();
  await setFreeNow(peer, origin, free);
}

app('Crew lists members free to call first, searches names, and keeps its filter in the address', async ({ app, page, context, appBrowser }) => {
  test.setTimeout(90_000);
  const { origin } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/crew`);
  await signIn(page, username);
  await expect(await page.request.patch(`${origin}/api/me`, { data: { shareChat: true } })).toBeOK();
  await setFreeNow(context, origin, true);

  await using dana = await appBrowser.newContext();
  await using luis = await appBrowser.newContext();
  await using bea = await appBrowser.newContext();
  await using others = await appBrowser.newContext();
  await crewPeer(context, dana, origin, 'dana', 'Dana Brooks', { free: true, phone: '415-555-0106' });
  await crewPeer(context, luis, origin, 'luis', 'Luis Ortega', { free: true });
  await crewPeer(context, bea, origin, 'bea', 'Bea Blocked', { free: true, phone: '415-555-0107' });
  for (const [login, name] of [['alex', 'Alex Kim'], ['jordan', 'Jordan Lee'], ['nia', 'Nia Okafor'], ['priya', 'Priya Shah']]) {
    await crewPeer(context, others, origin, login!, name!);
  }
  const me: { id: number } = await (await page.request.get(`${origin}/api/me`)).json();
  const blocked: { id: number } = await (await bea.request.get(`${origin}/api/me`)).json();
  await expect(await page.request.put(`${origin}/api/me/blocks/${blocked.id}`, { data: { ownerId: me.id } })).toBeOK();
  await page.reload();

  const main = page.getByRole('main');
  const freeList = main.getByRole('list', { name: 'Free to Call Now' });
  const everyone = main.getByRole('list', { name: 'Everyone' });
  await expect(freeList.getByRole('listitem')).toHaveText([/Dana Brooks.*Available to call/, /Luis Ortega.*Message to set up a call/]);
  await expect(freeList.getByRole('link', { name: 'Call Dana Brooks' })).toHaveAttribute('href', 'tel:+14155550106');
  await expect(freeList.getByRole('link', { name: 'Message Dana Brooks' })).toBeVisible();
  await expect(freeList.getByRole('link', { name: 'Message Luis Ortega' })).toBeVisible();
  await expect(freeList.getByRole('link', { name: 'Call Luis Ortega' })).toHaveCount(0);
  await expect(everyone.getByRole('listitem')).toHaveCount(6);
  await expect(everyone.getByRole('link', { name: 'Message Alex Kim' })).toBeVisible();
  const own = everyone.getByRole('listitem').filter({ hasText: 'You' });
  await expect(own.getByRole('link')).toHaveCount(1);
  const blockedRow = everyone.getByRole('listitem').filter({ hasText: 'Bea Blocked' });
  await expect(blockedRow.getByRole('link')).toHaveCount(1);
  await expect(main.getByRole('link', { name: /^Call / })).toHaveCount(1);

  // At least six rows fit on the first screen below the search.
  const tabbar = await boundingBox(page.locator('.mobile-tabbar'));
  const sixth = await boundingBox(main.getByRole('listitem').nth(5));
  expect(sixth.y + sixth.height).toBeLessThanOrEqual(tabbar.y);

  // At 200% text the buttons drop under the name instead of squeezing it to a letter a line.
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
  const dana200 = freeList.getByRole('listitem').first();
  expect((await boundingBox(dana200.locator('.crew-member-name'))).width).toBeGreaterThanOrEqual(150);
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

  const search = main.getByRole('searchbox', { name: 'Search the Crew' });
  await expect(main.getByRole('status')).toHaveText('');
  await search.fill('  bROO ');
  await expect(main.getByRole('listitem')).toHaveText([/Dana Brooks/]);
  await expect(main.getByRole('status')).toHaveText('1 member');
  await search.fill('zed');
  await expect(main.getByRole('status')).toHaveText('No members match “zed”.');
  await expect(main.locator('.empty-state')).toHaveText('No members match “zed”.');
  await expect(main.getByRole('listitem')).toHaveCount(0);
  await search.clear();

  const all = main.getByRole('button', { name: 'Everyone · 8', exact: true });
  const freeFilter = main.getByRole('button', { name: 'Free to Call 2', exact: true });
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await freeFilter.click();
  await expect(page).toHaveURL(`${origin}/crew?show=available`);
  await expect(freeFilter).toHaveAttribute('aria-pressed', 'true');
  await expect(everyone).toHaveCount(0);
  await expect(main.getByRole('listitem')).toHaveCount(2);
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/crew`);
  await expect(everyone).toBeVisible();
  await page.goForward();
  await page.reload();
  await expect(freeFilter).toHaveAttribute('aria-pressed', 'true');

  await freeList.getByRole('listitem').first().click({ position: { x: 8, y: 8 } });
  await expect(page.getByRole('heading', { name: 'Dana Brooks', exact: true })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/crew?show=available`);
  await freeList.getByRole('link', { name: 'Message Luis Ortega' }).click();
  await expect(page).toHaveURL(/[/]chat[/]dm[/]\d+$/);

  await context.clearCookies();
  await page.goto(`${origin}/crew?show=available`);
  await signIn(page, username);
  await expect(page).toHaveURL(`${origin}/crew?show=available`);
  await expect(freeList.getByRole('listitem')).toHaveCount(2);
});

app('Crew says when nobody is free to call and offers Anyone Free?', async ({ app, page }) => {
  await page.goto(`${app.origin}/crew?show=available`);
  await signIn(page, username);
  const main = page.getByRole('main');
  await expect(main.locator('.empty-state')).toHaveText('Nobody is free to call right now.');
  await expect(main.getByRole('status')).toHaveText('');
  await expect(main.getByRole('listitem')).toHaveCount(0);
  await expect(main.getByRole('link', { name: 'Anyone Free?', exact: true })).toHaveAttribute('href', '/meetups/anyone-free/new');
  // The gap from the search and filters to whatever comes next.
  const gapTo = (next: Locator) => next.evaluate(node => Math.round(node.getBoundingClientRect().top -
    Math.max(...['.crew-search', '.crew-filters'].map(part => document.querySelector(part)!.getBoundingClientRect().bottom))));
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await gapTo(main.getByText('Nobody is free to call right now.', { exact: true }))).toBe(16);
  await main.getByRole('searchbox', { name: 'Search the Crew' }).fill('zed');
  await main.getByRole('button', { name: 'Everyone · 1', exact: true }).click();
  await expect(main.locator('.empty-state')).toHaveText('No members match “zed”.');
  expect(await gapTo(main.locator('.empty-state'))).toBe(16);
  await main.getByRole('searchbox', { name: 'Search the Crew' }).fill('');
  await expect(main.getByRole('listitem')).toHaveCount(1);
  expect(await gapTo(main.getByRole('heading', { name: 'Everyone', exact: true }))).toBe(20);
  await expect(main.getByRole('listitem')).toHaveText([/You/]);
  await expect(main.getByRole('heading', { name: 'Free to Call Now' })).toHaveCount(0);
  await expect(main.getByRole('link', { name: 'Anyone Free?', exact: true })).toHaveCount(0);
});

app('a Crew refresh keeps focus, search, filter, and the row under a finger in place', async ({ app, page, context, appBrowser }) => {
  test.setTimeout(90_000);
  const { origin } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await page.goto(`${origin}/crew`);
  await signIn(page, username);
  await using dana = await appBrowser.newContext();
  await using alex = await appBrowser.newContext();
  await crewPeer(context, dana, origin, 'dana', 'Dana Brooks', { free: true, phone: '415-555-0106' });
  await crewPeer(context, alex, origin, 'alex', 'Alex Kim');
  await page.reload();

  const main = page.getByRole('main');
  const freeList = main.getByRole('list', { name: 'Free to Call Now' });
  const everyone = main.getByRole('list', { name: 'Everyone' });
  const search = main.getByRole('searchbox', { name: 'Search the Crew' });
  async function refresh(danaFree: boolean, alexFree: boolean) {
    await setFreeNow(dana, origin, danaFree);
    await setFreeNow(alex, origin, alexFree);
    const loaded = page.waitForResponse(`${origin}/api/crew`);
    await page.clock.fastForward(30_000);
    await loaded;
    await expect(main.getByRole('button', { name: `Free to Call ${Number(danaFree) + Number(alexFree)}` })).toBeVisible();
  }
  await expect(freeList.getByRole('listitem')).toHaveText([/Dana Brooks/]);

  // The focused member would move up a group, and the one above them down.
  const message = everyone.getByRole('link', { name: 'Message Alex Kim' });
  await message.focus();
  const before = await boundingBox(message);
  await refresh(false, true);
  await expect(message).toBeFocused();
  expect(await boundingBox(message)).toEqual(before);
  await expect(freeList.getByRole('listitem')).toHaveText([/Dana Brooks.*Not free right now/]);

  // Away from the rows, the next refresh regroups and leaves the search as it was.
  await search.fill('a');
  await expect(freeList.getByRole('listitem')).toHaveText([/Alex Kim/]);
  await refresh(true, false);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('a');
  await expect(freeList.getByRole('listitem')).toHaveText([/Dana Brooks/]);
  await search.clear();

  // A finger holds a row that nothing has focused.
  await search.blur();
  const row = everyone.getByRole('listitem').filter({ hasText: 'Alex Kim' });
  await row.dispatchEvent('touchstart');
  const held = await boundingBox(row);
  await refresh(false, true);
  expect(await boundingBox(row)).toEqual(held);
  await row.dispatchEvent('touchend');
  await refresh(false, true);
  await expect(freeList.getByRole('listitem')).toHaveText([/Alex Kim/]);

  await main.getByRole('button', { name: 'Free to Call 1' }).click();
  await refresh(true, true);
  await expect(page).toHaveURL(`${origin}/crew?show=available`);
  await expect(freeList.getByRole('listitem')).toHaveCount(2);
});

app('a Crew hold ends with the use of a row and never offers a stale call', async ({ app, page, context, appBrowser }) => {
  test.setTimeout(120_000);
  const { origin } = app;
  await page.clock.install();
  await page.goto(`${origin}/crew`);
  await signIn(page, username);
  await using dana = await appBrowser.newContext();
  await using alex = await appBrowser.newContext();
  await using zoe = await appBrowser.newContext();
  await crewPeer(context, dana, origin, 'dana', 'Dana Brooks', { free: true, phone: '415-555-0106' });
  await crewPeer(context, alex, origin, 'alex', 'Alex Kim');
  await page.reload();

  const main = page.getByRole('main');
  const freeList = main.getByRole('list', { name: 'Free to Call Now' });
  const everyone = main.getByRole('list', { name: 'Everyone' });
  const call = main.getByRole('link', { name: 'Call Dana Brooks' });
  const message = main.getByRole('link', { name: 'Message Alex Kim' });
  const alexRow = everyone.getByRole('listitem').filter({ hasText: 'Alex Kim' });
  const free = freeList.getByRole('listitem');
  async function refresh() {
    const loaded = page.waitForResponse(`${origin}/api/crew`);
    await page.clock.fastForward(30_000);
    await loaded;
  }
  // Alex becomes free and Dana stops, while something holds the rows.
  async function swapWhileHeld() {
    await setFreeNow(dana, origin, false);
    await setFreeNow(alex, origin, true);
    await refresh();
    await expect(free).toHaveText([/Dana Brooks.*Not free right now/]);
    await expect(call).toHaveCount(0);
  }
  const regrouped = () => expect(free).toHaveText([/Alex Kim/]);
  async function reset() {
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await setFreeNow(dana, origin, true);
    await setFreeNow(alex, origin, false);
    await refresh();
    await expect(free).toHaveText([/Dana Brooks/]);
  }

  await test.step('a tel: link is followed without opening the profile', async () => {
    await call.evaluate(link => link.addEventListener('click', event => {
      event.preventDefault();
      document.body.dataset.called = link.getAttribute('href')!;
    }));
    await call.click();
    await expect(page.locator('body')).toHaveAttribute('data-called', 'tel:+14155550106');
    await expect(page).toHaveURL(`${origin}/crew`);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  });

  await test.step('focus stays in the row when its Call link goes, and blur ends the hold', async () => {
    await call.focus();
    await swapWhileHeld();
    const name = freeList.getByRole('link', { name: 'Dana Brooks', exact: true });
    await expect(name).toBeFocused();
    await name.blur();
    await regrouped();
    await reset();
  });

  await test.step('lifting a finger ends the hold', async () => {
    for (const end of ['touchend', 'touchcancel']) {
      await alexRow.dispatchEvent('touchstart');
      await swapWhileHeld();
      await alexRow.dispatchEvent(end);
      await regrouped();
      await reset();
    }
  });

  await test.step('leaving the window mid-press ends the hold', async () => {
    await alexRow.dispatchEvent('touchstart');
    await swapWhileHeld();
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await regrouped();
    await reset();
  });

  await test.step('a click on a row still opens it when the click ends a hold', async () => {
    await message.focus();
    await swapWhileHeld();
    const { id } = await (await dana.request.get(`${origin}/api/me`)).json() as { id: number };
    await free.click({ position: { x: 20, y: 20 }, delay: 100 });
    await expect(page).toHaveURL(`${origin}/crew/${id}`);
    await page.goBack();
    await reset();
  });

  await test.step('a canceled pointer ends the hold', async () => {
    await alexRow.dispatchEvent('pointerdown', { pointerType: 'mouse', button: 0 });
    await swapWhileHeld();
    await alexRow.dispatchEvent('pointercancel', { pointerType: 'mouse' });
    await regrouped();
    await reset();
  });

  await test.step('leaving the tab ends the hold and keeps the focused control', async () => {
    await message.focus();
    await swapWhileHeld();
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await regrouped();
    await expect(message).toBeFocused();
    await page.evaluate(() => {
      delete (document as unknown as { visibilityState?: string }).visibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await reset();
  });

  await test.step('an error that replaces the rows mid-press leaves no hold', async () => {
    await alexRow.dispatchEvent('touchstart');
    await page.route(`${origin}/api/crew`, route => route.fulfill({ status: 503, json: { message: 'Unavailable.' } }));
    await refresh();
    await expect(main.getByText('Unavailable.')).toBeVisible();
    await page.unroute(`${origin}/api/crew`);
    await refresh();
    await expect(free).toHaveText([/Dana Brooks/]);
    await swapWithoutHold();
    await reset();
  });
  async function swapWithoutHold() {
    await setFreeNow(dana, origin, false);
    await setFreeNow(alex, origin, true);
    await refresh();
    await regrouped();
  }

  await test.step('members added and renamed during a hold leave the row in use where it is', async () => {
    await message.focus();
    const before = await boundingBox(message);
    await crewPeer(context, zoe, origin, 'zoe', 'Aaron Zed', { free: true });
    await expect(await zoe.request.patch(`${origin}/api/me`, { data: { displayName: 'Zed Aaron' } })).toBeOK();
    await refresh();
    await expect(everyone.getByRole('listitem').last()).toContainText('Zed Aaron');
    await expect(message).toBeFocused();
    expect(await boundingBox(message)).toEqual(before);
    await expect(main.getByRole('status')).toHaveText('');
    await message.blur();
    await expect(free).toHaveText([/Dana Brooks/, /Zed Aaron/]);
    await expect(main.getByRole('status')).toHaveText('');
  });

  await test.step('a later match empties a stale search result without reading it out', async () => {
    const search = main.getByRole('searchbox', { name: 'Search the Crew' });
    await search.fill('quill');
    await expect(main.getByRole('status')).toHaveText('No members match “quill”.');
    await expect(await zoe.request.patch(`${origin}/api/me`, { data: { displayName: 'Quill Aaron' } })).toBeOK();
    await refresh();
    await expect(main.getByRole('listitem')).toHaveText([/Quill Aaron/]);
    await expect(main.getByRole('status')).toHaveText('');
    await search.clear();
  });

  await test.step('removing the member whose row has focus moves focus to the page and ends the hold', async () => {
    const removed = freeList.getByRole('link', { name: 'Message Quill Aaron' });
    await removed.focus();
    await setFreeNow(dana, origin, false);
    const { id } = await (await zoe.request.get(`${origin}/api/me`)).json() as { id: number };
    await expect(await page.request.patch(`${origin}/api/admin/members/${id}`, { data: { active: false } })).toBeOK();
    await refresh();
    await expect(main).toBeFocused();
    await expect(main.locator(`li[data-member="${id}"]`)).toHaveCount(0);
    await expect(main.getByRole('heading', { name: 'Free to Call Now' })).toHaveCount(0);
  });

  await test.step('a member who blocks the viewer loses the row buttons, and the row still opens', async () => {
    await message.focus();
    const { id: viewerId } = await (await page.request.get(`${origin}/api/me`)).json() as { id: number };
    const { id: alexId } = await (await alex.request.get(`${origin}/api/me`)).json() as { id: number };
    await expect(await alex.request.put(`${origin}/api/me/blocks/${viewerId}`, { data: { ownerId: alexId } })).toBeOK();
    await refresh();
    await expect(message).toHaveCount(0);
    const name = main.getByRole('link', { name: 'Alex Kim', exact: true });
    await expect(name).toBeFocused();
    await name.click();
    await expect(page).toHaveURL(`${origin}/crew/${alexId}`);
  });
});

app('a Crew press holds until its click has had time to land, with any number of fingers', async ({ app, page, context, appBrowser }) => {
  test.setTimeout(90_000);
  const { origin } = app;
  await page.clock.install();
  // Keep the directory's refresh at hand, to run it inside the wait after a release.
  await page.addInitScript(() => {
    const interval = window.setInterval.bind(window);
    const ticks: (() => void)[] = [];
    Object.assign(window, {
      crewTick: () => ticks.forEach(tick => tick()),
      setInterval: (run: () => void, ms?: number) => {
        if (ms === 30_000) ticks.push(run);
        return interval(run, ms);
      },
    });
  });
  await page.goto(`${origin}/crew`);
  await signIn(page, username);
  await using dana = await appBrowser.newContext();
  await using alex = await appBrowser.newContext();
  await crewPeer(context, dana, origin, 'dana', 'Dana Brooks', { free: true });
  await crewPeer(context, alex, origin, 'alex', 'Alex Kim');
  await page.reload();

  const main = page.getByRole('main');
  const free = main.getByRole('list', { name: 'Free to Call Now' }).getByRole('listitem');
  const row = main.getByRole('listitem').filter({ hasText: 'Alex Kim' });
  const message = main.getByRole('link', { name: 'Message Alex Kim' });
  async function refresh() {
    const loaded = page.waitForResponse(`${origin}/api/crew`);
    await page.evaluate(() => (window as unknown as { crewTick(): void }).crewTick());
    await loaded;
  }
  async function swapWhileHeld() {
    await setFreeNow(dana, origin, false);
    await setFreeNow(alex, origin, true);
    await refresh();
    await expect(free).toHaveText([/Dana Brooks.*Not free right now/]);
  }
  async function reset() {
    await setFreeNow(dana, origin, true);
    await setFreeNow(alex, origin, false);
    await refresh();
    await page.clock.runFor(500);
    await expect(free).toHaveText([/Dana Brooks/]);
  }
  await expect(free).toHaveText([/Dana Brooks/]);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));

  await test.step('a focus change and a refresh inside the wait leave the rows', async () => {
    await row.dispatchEvent('touchstart');
    await swapWhileHeld();
    await row.dispatchEvent('touchend');
    await message.focus();
    await message.blur();
    await page.clock.runFor(100);
    await expect(free).toHaveText([/Dana Brooks/]);
    await expect(await dana.request.patch(`${origin}/api/me`, { data: { displayName: 'Dana Fields' } })).toBeOK();
    await refresh();
    await expect(free).toHaveText([/Dana Fields/]);
    await page.clock.runFor(500);
    await expect(free).toHaveText([/Alex Kim/]);
    await expect(await dana.request.patch(`${origin}/api/me`, { data: { displayName: 'Dana Brooks' } })).toBeOK();
    await reset();
  });

  await test.step('a new press inside the wait starts over', async () => {
    await row.dispatchEvent('touchstart');
    await swapWhileHeld();
    await row.dispatchEvent('touchend');
    await page.clock.runFor(200);
    await row.dispatchEvent('touchstart');
    await page.clock.runFor(500);
    await expect(free).toHaveText([/Dana Brooks/]);
    await row.dispatchEvent('touchend');
    await page.clock.runFor(500);
    await expect(free).toHaveText([/Alex Kim/]);
    await reset();
  });

  await test.step('a canceled press ends without the wait', async () => {
    await row.dispatchEvent('touchstart');
    await swapWhileHeld();
    await row.dispatchEvent('touchcancel');
    await page.clock.runFor(10);
    await expect(free).toHaveText([/Alex Kim/]);
    await reset();
  });

  await test.step('two fingers on one row end the press when the last one lifts', async () => {
    const touch = (type: string, fingers: number[]) => row.evaluate((target, { type, fingers }) => {
      target.dispatchEvent(new TouchEvent(type, {
        bubbles: true, touches: fingers.map(identifier => new Touch({ identifier, target })),
      }));
    }, { type, fingers });
    await touch('touchstart', [1]);
    await touch('touchstart', [1, 2]);
    await swapWhileHeld();
    await touch('touchend', [2]);
    await page.clock.runFor(500);
    await expect(free).toHaveText([/Dana Brooks/]);
    await touch('touchend', []);
    await page.clock.runFor(500);
    await expect(free).toHaveText([/Alex Kim/]);
  });
});

app('the Crew search text clears its icon on wider screens', async ({ app, page }) => {
  await page.goto(`${app.origin}/crew`);
  await signIn(page, username);
  const search = page.getByRole('searchbox', { name: 'Search the Crew' });
  for (const [width, text] of [[768, 16], [1440, 16], [1440, 32]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, text);
    const gap = await search.evaluate(input => {
      const icon = input.parentElement!.querySelector('svg')!.getBoundingClientRect();
      const text = input.getBoundingClientRect().left + parseFloat(getComputedStyle(input).paddingLeft) * input.currentCSSZoom;
      return text - icon.right;
    });
    expect(gap).toBeGreaterThanOrEqual(8);
  }
});

app('Crew shows members in columns on a wide screen, in reading order, and a refresh moves none in use', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.clock.install();
  const names = ['Alex Rivera', 'Avery Reed', 'Cameron Diaz', 'Casey Nguyen', 'Dana Hart', 'Devon Ellis', 'Drew Patel',
    'Jamie Cruz', 'Jordan Lee', 'Morgan Bell', 'Priya Shah', 'Quinn Baker'];
  let free = new Set(['Jordan Lee', 'Priya Shah', 'Casey Nguyen']);
  await page.route(`${origin}/api/crew`, route => route.fulfill({ json: names.map((displayName, index) => ({
    id: 1000 + index, displayName, photoUrl: null, phone: index % 2 ? '+14155550106' : null, email: null,
    availableToChat: free.has(displayName), blocked: false, blockedByMe: false,
  })) }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/crew`);
  const main = page.getByRole('main');
  const everyone = main.getByRole('list', { name: 'Everyone' });
  const freeList = main.getByRole('list', { name: 'Free to Call Now' });
  await expect(everyone.getByRole('listitem')).toHaveCount(9);
  await page.waitForLoadState('networkidle');

  const columns = (list: Locator) => list.evaluate(node => {
    const cells = [...node.children].map(cell => cell.getBoundingClientRect());
    // Rows read left to right, then down.
    const inOrder = cells.every((cell, index) => !index || cell.top > cells[index - 1]!.top + 1 ||
      Math.abs(cell.top - cells[index - 1]!.top) < 1 && cell.left > cells[index - 1]!.left);
    const widths = cells.map(cell => cell.width);
    return { count: new Set(cells.map(cell => Math.round(cell.left))).size, inOrder, equal: Math.max(...widths) - Math.min(...widths) < 1.5 };
  });
  const search = main.getByRole('searchbox', { name: 'Search the Crew' });
  const filters = main.getByRole('group', { name: 'Show' });
  for (const [width, text, all, calls] of [[1440, 16, 3, 3], [1024, 16, 2, 2], [768, 16, 1, 1], [1440, 32, 1, 1], [1024, 32, 1, 1]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, text);
    expect(await columns(everyone), `Everyone at ${width}px with ${text}px text`).toEqual({ count: all, inOrder: true, equal: true });
    expect(await columns(freeList), `Free at ${width}px with ${text}px text`).toEqual({ count: calls, inOrder: true, equal: true });
    const [searchBox, filterBox] = [await boundingBox(search), await boundingBox(filters)];
    const beside = filterBox.x > searchBox.x + searchBox.width && Math.abs(filterBox.y + filterBox.height / 2 - searchBox.y - searchBox.height / 2) < 2;
    if (text === 16) expect(beside).toBe(width >= 1024);
    if (!beside) expect(filterBox.y).toBeGreaterThanOrEqual(searchBox.y + searchBox.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1440, height: 900 });

  const row = everyone.getByRole('listitem').nth(1);
  await everyone.getByRole('listitem').first().getByRole('link').first().focus();
  for (const [index, name] of ['Alex Rivera', 'Avery Reed', 'Cameron Diaz', 'Dana Hart'].entries()) {
    if (index) await page.keyboard.press('Tab');
    await expect(everyone.getByRole('link', { name, exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(everyone.getByRole('link', { name: `Message ${name}` })).toBeFocused();
  }

  // Every member changes group, except while a row in the second column has focus or is being pressed.
  async function refresh(next: string[]) {
    free = new Set(next);
    const loaded = page.waitForResponse(`${origin}/api/crew`);
    await page.clock.fastForward(30_000);
    await loaded;
    await expect(main.getByRole('button', { name: `Free to Call ${next.length}`, exact: true })).toBeVisible();
  }
  const message = row.getByRole('link', { name: 'Message Avery Reed' });
  await message.focus();
  const before = await boundingBox(message);
  await refresh(['Avery Reed', 'Cameron Diaz']);
  await expect(message).toBeFocused();
  expect(await boundingBox(message)).toEqual(before);
  await message.blur();
  await expect(freeList.getByRole('listitem')).toHaveText([/Avery Reed/, /Cameron Diaz/]);
  const pressed = everyone.getByRole('listitem').filter({ hasText: 'Casey Nguyen' });
  await pressed.hover({ position: { x: 100, y: 20 } });
  const pressedAt = await boundingBox(pressed);
  await page.mouse.down();
  await refresh(['Casey Nguyen']);
  expect(await boundingBox(pressed)).toEqual(pressedAt);
  await page.mouse.move(5, 5);
  await page.mouse.up();
  // The press also gave the row focus, which holds it until focus leaves.
  await pressed.getByRole('link', { name: 'Casey Nguyen', exact: true }).blur();
  await page.clock.fastForward(1000);
  await expect(freeList.getByRole('listitem')).toHaveText([/Casey Nguyen/]);

  // Home lists the same rows one under another.
  await refresh(['Jordan Lee', 'Priya Shah', 'Casey Nguyen']);
  await page.goto(origin);
  await expect(freeList.getByRole('listitem')).toHaveCount(3);
  expect(await columns(freeList)).toEqual({ count: 1, inOrder: true, equal: true });
});

app('mobile Crew rows fit a long name and call button without hinting at hidden contacts', async ({ app, page, appBrowser: browser }) => {
  await page.goto(`${app.origin}/crew`);
  await signIn(page, username);
  await expect(page.getByRole('heading', { name: 'Crew', exact: true })).toBeVisible();

  const displayName = 'Alexandria'.repeat(8);
  const phone = '415-555-0106';
  const email = `crew.member@${'a'.repeat(60)}.example.com`;
  const now = Date.now();
  await expect(await page.request.put(`${app.origin}/api/me/availability`, {
    data: {
      windows: [{ start: new Date(now - 60_000).toISOString(), end: new Date(now + 600_000).toISOString() }],
      weekly: [],
    },
  })).toBeOK();

  const viewer = await browser.newPage({ viewport: { width: 320, height: 800 } });
  try {
    await createViewer(page, viewer, app.origin, 'crew-viewer', 'Crew Viewer');
    const name = viewer.getByRole('link', { name: displayName, exact: true });
    const card = viewer.getByRole('listitem').filter({ has: name });
    const callBadge = card.getByText('Available to call', { exact: true });
    const messageToCall = card.getByText('Message to set up a call', { exact: true });
    const call = card.getByRole('link', { name: `Call ${displayName}` });
    const message = card.getByRole('link', { name: `Message ${displayName}` });
    for (const phoneAudience of ['everyone', 'onlyMe']) {
      for (const emailAudience of ['everyone', 'onlyMe']) {
        for (const shareChat of [true, false]) {
          await expect(await page.request.patch(`${app.origin}/api/me`, {
            data: { displayName, phone, email, phoneAudience, emailAudience, shareChat },
          })).toBeOK();
          await viewer.goto(`${app.origin}/crew`);
          await expect(name).toBeVisible();
          await expect(card.locator('.avatar')).toHaveCSS('width', '44px');
          await expect(callBadge).toHaveCount(shareChat && phoneAudience === 'everyone' ? 1 : 0);
          await expect(messageToCall).toHaveCount(shareChat && phoneAudience === 'onlyMe' ? 1 : 0);
          if (shareChat && phoneAudience === 'everyone') {
            await expect(call).toHaveAttribute('href', 'tel:+14155550106');
            const callBox = await boundingBox(call);
            const messageBox = await boundingBox(message);
            expect(callBox.height).toBeGreaterThanOrEqual(44);
            expect(callBox.x + callBox.width).toBeLessThanOrEqual(messageBox.x);
          } else await expect(call).toHaveCount(0);
          expect((await boundingBox(message)).height).toBeGreaterThanOrEqual(44);
          await expect(card).not.toContainText(phone);
          await expect(card).not.toContainText(email);
          await expect(card.getByText(/hidden|not shared/i)).toHaveCount(0);
          const cardBox = await boundingBox(card);
          expect(cardBox.x).toBeGreaterThanOrEqual(0);
          expect(cardBox.x + cardBox.width).toBeLessThanOrEqual(320);
          expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
        }
      }
    }
    await viewer.setViewportSize({ width: 1024, height: 800 });
    await expect(card.getByText(/hidden|not shared/i)).toHaveCount(0);
  } finally {
    await viewer.close();
  }
});

app('signed-in header stays visible and its logo opens Home', async ({ app, page }) => {
  await page.goto(`${app.origin}/profile#about`);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: /Virtue Crew/ })).toHaveCount(0);
  await signIn(page, username);
  await expect(page.getByRole('button', { name: 'Save changes' })).toBeVisible();

  const header = page.getByRole('banner');
  const main = page.getByRole('main');
  const skipLink = page.getByRole('link', { name: 'Skip to content' });
  await expect(main).toBeFocused();
  for (const width of [1280, 760, 561, 390]) {
    await page.setViewportSize({ width, height: 320 });
    await expect.poll(async () => {
      await page.evaluate(() => window.scrollTo(0, 200));
      return page.evaluate(() => window.scrollY);
    }).toBeGreaterThan(0);
    await expect.poll(async () => (await header.boundingBox())?.y, { timeout: 1000 }).toBe(0);

    await skipLink.focus();
    await skipLink.press('Enter');
    await expect(main).toBeFocused();
    // The header is a bar above the page, or from 1024px a rail beside it.
    const bounds = await boundingBox(header);
    await expect.poll(async () => {
      const box = await boundingBox(main);
      return width < 1024 ? box.y - bounds.height : Math.min(box.x - bounds.width, box.y);
    }).toBeGreaterThanOrEqual(0);
  }

  await header.getByRole('link', { name: /Virtue Crew/ }).click();
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
});

app('a Chat visit shows only one randomly selected reminder on touch devices', async ({ app, appBrowser, context }) => {
  const { origin } = app;
  const mobile = await appBrowser.newContext({ hasTouch: true, isMobile: true });
  try {
    await mobile.addInitScript(() => {
      Math.random = () => Number(localStorage.getItem('reminder-roll'));
      Object.defineProperty(Notification, 'permission', { value: 'default' });
    });
    await expect(await mobile.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await expect(await mobile.request.patch(`${origin}/api/me`, { data: { aboutMe: '', sobrietyDate: '2020-01-01' } })).toBeOK();
    await createViewer(mobile, context, origin, 'chat-reminder-peer');
    const { id, displayName } = await (await context.request.get(`${origin}/api/me`)).json();
    await expect(await mobile.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body: 'A message with actions', clientId: 'reminder-actions' },
    })).toBeOK();
    await expect(await mobile.request.post(`${origin}/api/chat/dm/${id}/messages`, {
      data: { body: 'A private message with actions', clientId: 'private-reminder-actions' },
    })).toBeOK();
    const page = await mobile.newPage();
    const notification = page.getByRole('button', { name: 'Dismiss notification tip' });
    const bio = page.getByRole('region', { name: 'Add a bio' });
    const actions = page.getByText('Press and hold a message for actions.');
    const history = page.getByRole('log', { name: 'Message history' });

    await page.goto(`${origin}/chat`);
    await expect(history.getByText('A message with actions')).toBeVisible();
    await expect(notification).toBeVisible();
    await expect(bio).toHaveCount(0);
    await expect(actions).toHaveCount(0);
    await notification.click();
    await expect(notification).toHaveCount(0);
    await expect(bio).toHaveCount(0);
    await expect(actions).toHaveCount(0);

    await page.evaluate(() => localStorage.setItem('reminder-roll', '.5'));
    await page.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: displayName }).click();
    await expect(history.getByText('A private message with actions')).toBeVisible();
    await expect(notification).toHaveCount(0);
    await expect(bio).toHaveCount(0);
    await expect(actions).toHaveCount(0);

    await page.reload();
    await expect(actions).toBeVisible();
    await expect(notification).toHaveCount(0);
    await expect(bio).toHaveCount(0);
    await page.getByRole('button', { name: 'Got it', exact: true }).click();
    await expect(actions).toHaveCount(0);
    await expect(bio).toHaveCount(0);

    await page.evaluate(() => localStorage.setItem('reminder-roll', '0'));
    await page.reload();
    await expect(bio).toBeVisible();
    await expect(notification).toHaveCount(0);
    await expect(actions).toHaveCount(0);
  } finally {
    await mobile.close();
  }
});

app('the Chat notification tip follows permission and keeps dismissals per member for seven days', async ({ app, page, context, appBrowser }) => {
  await context.addInitScript(() => {
    Math.random = () => 0;
    const permission = (localStorage.getItem('test-permission') ?? 'default') as NotificationPermission | 'unsupported';
    if (permission === 'unsupported') {
      Reflect.deleteProperty(window, 'PushManager');
    } else {
      Object.defineProperty(Notification, 'permission', { value: permission });
      Notification.requestPermission = async () => {
        window.permissionRequested = (window.permissionRequested ?? 0) + 1;
        return permission;
      };
    }
  });
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const peerName = 'reminder-peer';
  const peerSession = await appBrowser.newContext();
  try {
    await createViewer(page, peerSession, origin, peerName);
  } finally {
    await peerSession.close();
  }
  const crew: { id: number; displayName: string }[] = await (await page.request.get(`${origin}/api/crew`)).json();
  const peer = crew.find((member) => member.displayName === peerName);
  assert.ok(peer);
  const start = Date.now();
  await page.clock.setFixedTime(start);
  await page.goto(`${origin}/chat`);
  const settings = page.getByRole('link', { name: 'Notification settings', exact: true });
  const dismiss = page.getByRole('button', { name: 'Dismiss notification tip' });
  await expect(settings).toBeVisible();
  await settings.click();
  await expect(page).toHaveURL(`${origin}/profile#notifications`);
  const heading = page.getByRole('heading', { name: 'Notifications', exact: true });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();

  const releaseHistory = Promise.withResolvers<void>();
  await page.route(url => url.pathname === '/api/chat/crew/messages', async route => {
    await releaseHistory.promise;
    await route.continue();
  });
  try {
    await page.goBack();
    await dismiss.press('Enter');
    await expect(dismiss).toHaveCount(0);
    releaseHistory.resolve();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toBeFocused();
  } finally {
    releaseHistory.resolve();
  }
  await page.goto(`${origin}/chat/dm/${peer.id}`);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await expect(dismiss).toHaveCount(0);

  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username: peerName, password } })).toBeOK();
  await page.goto(`${origin}/chat`);
  await expect(settings).toBeVisible();
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.clock.setFixedTime(start + 7 * 24 * 60 * 60 * 1000 - 60_000);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await expect(dismiss).toHaveCount(0);
  await page.clock.setFixedTime(start + 7 * 24 * 60 * 60 * 1000);
  await page.reload();
  await expect(settings).toBeVisible();

  for (const permission of ['denied', 'granted', 'unsupported']) {
    await page.evaluate((permission) => localStorage.setItem('test-permission', permission), permission);
    await page.reload();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await expect(settings).toHaveCount(0);
    if (permission === 'denied') {
      await expect(page.getByText(/allow .* in your browser settings/i)).toBeVisible();
      await expect(dismiss).toBeVisible();
    } else {
      await expect(dismiss).toHaveCount(0);
    }
    expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();
  }
});

app('notification guidance follows the device and available capabilities', async ({ app, page }) => {
  await page.context().addInitScript(() => {
    const mode = localStorage.getItem('guidance') ?? '';
    const ios = mode.startsWith('ios');
    Object.defineProperty(navigator, 'userAgent', { value: mode === 'ipad-browser' ? 'Mozilla/5.0 (Macintosh)' : ios ? 'Mozilla/5.0 (iPhone)' : mode.startsWith('android') ? 'Mozilla/5.0 (Linux; Android 14)' : 'Desktop' });
    Object.defineProperty(navigator, 'platform', { value: mode === 'ipad-browser' ? 'MacIntel' : ios ? 'iPhone' : 'other' });
    if (mode === 'ipad-browser') Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
    if (ios) Object.defineProperty(navigator, 'standalone', { value: mode !== 'ios-browser' });
    if (mode.includes('unsupported')) Object.defineProperty(window, 'PushManager', { value: undefined });
    if (mode.endsWith('denied')) Object.defineProperty(Notification, 'permission', { value: 'denied' });
    if (mode === 'insecure') Object.defineProperty(window, 'isSecureContext', { value: false });
  });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(app.origin);
  async function visit(mode: string) {
    await page.evaluate(value => localStorage.setItem('guidance', value), mode);
    await page.goto(`${app.origin}/profile#notifications`);
    await page.reload();
    return page.getByRole('region', { name: 'Notifications', exact: true });
  }
  let settings = await visit('ios-browser');
  await expect(settings.getByRole('listitem')).toHaveCount(6);
  await expect(settings).toContainText(/Safari/);
  await expect(settings).toContainText(/16\.4/);
  settings = await visit('ios-supported');
  await expect(settings.getByRole('listitem')).toHaveCount(0);
  await expect(settings.getByRole('button', { name: 'Enable all notifications' })).toBeEnabled();
  settings = await visit('android-unsupported');
  await expect(settings).toContainText(/Chrome/);
  await expect(settings).toContainText(/Incognito/);
  await expect(settings).not.toContainText(/Add to Home Screen/);
  settings = await visit('desktop-unsupported');
  await expect(settings).toContainText(/does not support notifications/i);
  await expect(settings).not.toContainText(/Home Screen|Chrome/);
  settings = await visit('insecure');
  await expect(settings).toContainText(/HTTPS/);
  settings = await visit('ios-unsupported');
  await expect(settings.getByRole('listitem')).toHaveCount(0);
  settings = await visit('android-denied');
  await expect(settings).toContainText(/Site settings/);
  await expect(settings).toContainText(/Apps.*Chrome.*Notifications/);
  settings = await visit('ios-denied');
  await expect(settings).toContainText(/Settings.*Notifications.*Virtue Crew/);
  settings = await visit('ipad-browser');
  await expect(settings.getByRole('listitem')).toHaveCount(6);
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { setupStep: 8, setupSkippedFreeTime: true } })).toBeOK();
  await page.goto(`${app.origin}/setup`);
  await expect(page.getByRole('heading', { name: 'Hear about what matters', level: 1 })).toBeVisible();
  await expect(page.getByRole('main').getByRole('listitem')).toHaveCount(6);
});

app('installed Android shows native notification help without browser installation reminders', async ({ app, page }) => {
  const website = 'https://www.virtue-crew.com';
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.route(`${website}/api/**`, async route => {
    const { pathname, search } = new URL(route.request().url());
    const method = route.request().method();
    const cors = { 'Access-Control-Allow-Origin': app.origin, 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'content-type,x-notification-member-id,x-chat-member-id',
      'Access-Control-Allow-Methods': 'GET, POST' };
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (pathname === '/api/notifications/native/status') return route.fulfill({ headers: cors, json: { available: true, categories: [] } });
    if (pathname === '/api/notifications/prompt') return route.fulfill({ headers: cors, json: { show: false } });
    if (pathname.startsWith('/api/chat/socket.io') || pathname === '/api/meetups/events') {
      return route.fulfill({ status: 503, headers: cors });
    }
    if (method !== 'GET') return route.fulfill({ status: 204, headers: cors });
    const response = await page.request.get(app.origin + pathname + search);
    await route.fulfill({ response, headers: { ...response.headers(), ...cors } });
  });
  await page.addInitScript(() => {
    Math.random = () => .99;
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (Linux; Android 14)' });
    Object.defineProperty(Notification, 'permission', { value: 'denied' });
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [
        { name: 'App', methods: [{ name: 'getLaunchUrl', rtype: 'promise' }, { name: 'addListener' }, { name: 'removeListener', rtype: 'promise' }] },
        { name: 'NativeNotifications', methods: ['permission', 'getBinding', 'consumeTap'].map(name => ({ name, rtype: 'promise' })) },
      ],
      nativePromise: (_plugin: string, method: string) => Promise.resolve(method === 'permission' ? { state: 'denied' } : {}),
      nativeCallback: () => 'test-native-listener',
    } });
  });

  await page.goto(`${app.origin}/meetups`);
  await expect(page.getByRole('region', { name: 'Meetup actions' }).getByRole('link', { name: 'Plan a Meetup' })).toBeVisible();
  const install = page.getByRole('region', { name: 'Install Virtue Crew' });
  await expect(install).toHaveCount(0);
  await page.goto(`${app.origin}/chat`);
  await expect(page.getByRole('navigation', { name: 'Conversations' })).toBeVisible();
  await expect(install).toHaveCount(0);
  await page.getByRole('button', { name: 'Chat actions' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Upload Image' }).click()]);
  await chooser.setFiles({
    name: 'starburst.png', mimeType: 'image/png',
    buffer: await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png')),
  });
  await expect(page.getByAltText('Photo to send')).toBeVisible();
  await page.goto(`${app.origin}/profile#notifications`);
  const settings = page.getByRole('region', { name: 'Notifications', exact: true });
  await expect(settings).toContainText('Notifications are blocked in Android settings.');
  await expect(settings).not.toContainText(/Chrome|Add to Home Screen|Site settings/);
  // Drain the proxy before context teardown disposes its response bodies.
  await page.unrouteAll({ behavior: 'wait' });
});

app('notification switches request permission only when enabled and save device choices', async ({ app, page }) => {
  const context = page.context();
  await context.addInitScript(() => {
    let permission = (localStorage.getItem('pushPermission') ?? 'default') as NotificationPermission;
    const subscription: PushSubscription = {
      endpoint: 'https://push.example.test/virtue-crew-e2e',
      expirationTime: null,
      options: { applicationServerKey: null, userVisibleOnly: true },
      getKey() { return null; },
      toJSON() { return { endpoint: this.endpoint, keys: { auth: 'test-auth', p256dh: 'test-key' } }; },
      async unsubscribe() { localStorage.removeItem('pushSubscribed'); return true; },
    };
    Object.defineProperty(Notification, 'permission', { get: () => window.blockPush ? 'denied' : permission });
    Notification.requestPermission = async () => {
      if (!navigator.userActivation.isActive) throw new Error('Expected user activation.');
      window.permissionRequested = (window.permissionRequested ?? 0) + 1;
      permission = window.allowPush ? 'granted' : 'denied';
      if (permission === 'granted') localStorage.setItem('pushPermission', permission);
      return permission;
    };
    PushManager.prototype.getSubscription = async () => localStorage.getItem('pushSubscribed') ? subscription : null;
    PushManager.prototype.subscribe = async () => {
      localStorage.setItem('pushSubscribed', 'yes');
      return subscription;
    };
  });
  let categories: string[] = [];
  const respond = Promise.withResolvers<void>();
  await context.route(`${app.origin}/api/notifications/key`, route => route.fulfill({ json: { publicKey: 'AQID' } }));
  await context.route(`${app.origin}/api/notifications/status`, route => route.fulfill({ json: { categories } }));
  await context.route(`${app.origin}/api/notifications/preferences`, async route => {
    expect(route.request().headers()['x-notification-member-id']).toMatch(/^[1-9][0-9]*$/);
    const { subscription, category, enabled } = route.request().postDataJSON();
    expect(subscription.endpoint).toBe('https://push.example.test/virtue-crew-e2e');
    if (category === 'direct' && enabled) await respond.promise;
    categories = enabled ? [...categories, category] : categories.filter(item => item !== category);
    await route.fulfill({ json: { categories } });
  });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile#notifications`);
  const settings = page.getByRole('region', { name: 'Notifications' });
  const direct = settings.getByRole('switch', { name: 'Direct messages', exact: true });
  const reminders = settings.getByRole('switch', { name: 'Starting-soon reminders (1 hour)', exact: true });
  const mentions = settings.getByRole('switch', { name: 'Chat mentions', exact: true });
  await expect(settings.getByRole('switch')).toHaveCount(14, { timeout: 3000 });
  await expectNotificationDescriptions(page, settings);
  await expect(settings.getByRole('switch', { checked: true })).toHaveAccessibleName('Chat sounds');
  expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();
  await direct.click();
  await expect(settings.getByRole('status')).toContainText(/blocked/i);
  await expect(direct).not.toBeChecked();
  expect(categories).toEqual([]);

  await page.reload();
  await page.evaluate(() => { window.allowPush = true; });
  const saved = page.getByRole('status').filter({ hasText: 'Notification settings saved.' });
  await page.setViewportSize({ width: 390, height: 844 });
  await direct.scrollIntoViewIfNeeded();
  const directBounds = await boundingBox(direct);
  const reminderBounds = await boundingBox(reminders);
  try {
    await direct.click();
    await expect(direct).toBeDisabled();
    await expect(direct).toHaveAccessibleDescription('When someone sends you a direct message while you’re away from that conversation.');
    await expect(direct).toHaveAttribute('aria-busy', 'true');
    await expect(direct.locator('.pending-spinner')).toBeVisible();
    expect(await boundingBox(direct)).toEqual(directBounds);
    expect(await boundingBox(reminders)).toEqual(reminderBounds);
    await expect(saved).toHaveCount(0);
  } finally {
    respond.resolve();
  }
  await expect(direct).toBeChecked();
  await expect(saved).toBeVisible();
  const other = await context.newPage();
  await other.goto(`${app.origin}/profile#notifications`);
  await expect(other.getByRole('switch', { name: 'Direct messages', exact: true })).toBeChecked();
  const otherCrew = other.getByRole('switch', { name: 'Crew chat', exact: true });
  await otherCrew.click();
  await expect(otherCrew).toBeChecked();
  await other.close();

  await page.evaluate(() => { window.blockPush = true; });
  await reminders.click();
  await expect(settings.getByRole('status')).toContainText(/blocked/i);
  await expect(reminders).not.toBeChecked();
  expect(categories).toEqual(['direct', 'crew']);
  await page.evaluate(() => { window.blockPush = false; });

  await reminders.click();
  await expect(reminders).toBeChecked();
  expect(categories).toEqual(['direct', 'crew', 'reminder']);
  expect(await page.evaluate(() => window.permissionRequested)).toBe(1);

  await page.reload();
  await expect(direct).toBeChecked();
  await expect(reminders).toBeChecked();
  await direct.click();
  await expect(direct).not.toBeChecked();
  expect(categories).toEqual(['crew', 'reminder']);
  expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();

  const crew = settings.getByRole('switch', { name: 'Crew chat', exact: true });
  await expect(mentions).not.toBeChecked();
  await crew.click();
  await expect(crew).not.toBeChecked();
  await mentions.click();
  await expect(mentions).toBeChecked();
  expect(categories).toEqual(['reminder', 'mention']);
  await page.reload();
  await expect(mentions).toBeChecked();
  await expect(crew).not.toBeChecked();

  const checkIn = settings.getByRole('switch', { name: 'Daily check-in reminders' });
  await checkIn.click();
  await expect(checkIn).toBeChecked();
  expect(categories).toEqual(['reminder', 'mention', 'checkin']);
  await page.reload();
  await expect(checkIn).toBeChecked();
  await checkIn.click();
  await expect(checkIn).not.toBeChecked();
  expect(categories).toEqual(['reminder', 'mention']);

  await page.getByRole('link', { name: 'Back to Profile' }).click();
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(page).toHaveURL(`${app.origin}/login`);
  expect(await page.evaluate(() => localStorage.getItem('pushSubscribed'))).toBeNull();
});

app('bulk notification controls save grouped preferences in Profile and setup', async ({ app, appBrowser }) => {
  const chicagoHour = Number(new Intl.DateTimeFormat('en', {
    timeZone: 'America/Chicago', hour: 'numeric', hourCycle: 'h23',
  }).format(new Date()));
  // Keep the fake subscription away from both default and edited check-in slots during this test.
  const timeZone = [8, 9, 10, 18, 19].includes(chicagoHour) ? 'Pacific/Honolulu' : 'America/Chicago';
  const page = await appBrowser.newPage({ timezoneId: timeZone });
  const push = {
    endpoint: 'https://fcm.googleapis.com/wp/virtue-crew-e2e-bulk',
    keys: { auth: randomBytes(16).toString('base64url'), p256dh: createECDH('prime256v1').generateKeys().toString('base64url') },
  };
  await page.addInitScript(push => {
    let permission = (localStorage.getItem('pushPermission') ?? 'default') as NotificationPermission;
    const subscription: PushSubscription = {
      endpoint: push.endpoint, expirationTime: null,
      options: { applicationServerKey: null, userVisibleOnly: true },
      getKey() { return null; },
      toJSON() { return push; },
      async unsubscribe() { localStorage.removeItem('pushSubscribed'); return true; },
    };
    Object.defineProperty(Notification, 'permission', { get: () => window.blockPush ? 'denied' : permission });
    Notification.requestPermission = async () => {
      if (!navigator.userActivation.isActive) throw new Error('Expected user activation.');
      window.permissionRequested = (window.permissionRequested ?? 0) + 1;
      if (window.allowPush) {
        permission = 'granted';
        localStorage.setItem('pushPermission', permission);
      }
      return permission;
    };
    PushManager.prototype.getSubscription = async () => localStorage.getItem('pushSubscribed') ? subscription : null;
    PushManager.prototype.subscribe = async () => {
      localStorage.setItem('pushSubscribed', 'yes');
      return subscription;
    };
  }, push);
  const preferenceRequests: unknown[] = [];
  const respond = Promise.withResolvers<void>();
  await page.route('**/api/notifications/preferences', async route => {
    const { category, enabled, timeZone: requestedTimeZone } = route.request().postDataJSON();
    expect(requestedTimeZone).toBe(timeZone);
    preferenceRequests.push({ category, enabled });
    if (preferenceRequests.length === 1) {
      await respond.promise;
      await route.fulfill({ status: 503, json: { message: 'Could not save notifications.' } });
    } else {
      await route.continue();
    }
  });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile#notifications`);
  await page.getByRole('button', { name: 'Keep my time zone' }).click();
  const settings = page.getByRole('region', { name: 'Notifications', exact: true });
  const dailyCheckIn = settings.getByRole('group', { name: 'Daily Check-in', exact: true });
  const firstCheckIn = dailyCheckIn.getByLabel('First Check-in Time');
  const secondCheckIn = dailyCheckIn.getByLabel('Second Check-in Time');
  const sounds = settings.getByRole('switch', { name: 'Chat sounds', exact: true });
  const checked = settings.getByRole('switch', { checked: true, name: /^(?!Chat sounds$)/ });
  const disable = settings.getByRole('button', { name: 'Disable all notifications', exact: true });
  const enable = settings.getByRole('button', { name: 'Enable all notifications', exact: true });
  const headings = ['Chat', 'Meetups', 'Daily Check-in', 'Personal', 'Notification Timing'];
  const groupHeadings = settings.getByRole('heading', { level: 2 });
  await expect(groupHeadings).toHaveText(headings);
  const timing = settings.getByRole('group', { name: 'Notification Timing' });
  const toast = page.locator('.save-toast');
  const checkInBounds = await boundingBox(dailyCheckIn);
  const timingHeadingBounds = await boundingBox(timing.getByRole('heading'));
  expect(timingHeadingBounds.y - (checkInBounds.y + checkInBounds.height)).toBeGreaterThanOrEqual(32);
  const timingDivider = timing.locator('h2 + div, h3 + div');
  const firstSetting = settings.getByRole('group', { name: 'Chat', exact: true }).locator('.setting').first();
  const [dividerWidth, dividerColor] = await firstSetting.evaluate(node => {
    const style = getComputedStyle(node);
    return [style.borderTopWidth, style.borderTopColor];
  });
  expect(parseFloat(dividerWidth)).toBeGreaterThan(0);
  await expect(timingDivider).toHaveCSS('border-top-width', dividerWidth);
  await expect(timingDivider).toHaveCSS('border-top-color', dividerColor);
  for (const property of ['font-size', 'font-weight', 'color', 'margin-bottom']) {
    const expected = await groupHeadings.first().evaluate((node, property) => getComputedStyle(node).getPropertyValue(property), property);
    for (const heading of (await groupHeadings.all()).slice(1)) await expect(heading).toHaveCSS(property, expected);
  }
  for (const [group, names] of [
    ['Chat', ['Direct messages', 'Chat mentions', 'Crew chat', 'Announcements', 'Chat reactions', 'Chat sounds']],
    ['Meetups', ['Meetup invitations', 'Meetup times to vote on', 'Confirmed meetup updates',
      'Starting-soon reminders (1 hour)', 'RSVPs for meetups I organize']],
    ['Daily Check-in', ['Daily check-in reminders']],
    ['Personal', ['Personal connection reminders']],
  ] as const) {
    const switches = settings.getByRole('group', { name: group, exact: true }).getByRole('switch');
    await expect(switches).toHaveCount(names.length);
    for (const [index, name] of names.entries()) await expect(switches.nth(index)).toHaveAccessibleName(name);
  }
  const [disableBounds, enableBounds, settingsBounds] = await Promise.all(
    [disable, enable, settings].map(boundingBox),
  );
  expect(disableBounds.y).toBeCloseTo(enableBounds.y, 0);
  expect(disableBounds.x + disableBounds.width).toBeLessThan(enableBounds.x);
  expect(enableBounds.x + enableBounds.width).toBeLessThan(settingsBounds.x + settingsBounds.width);
  const viewport = page.viewportSize();
  assert.ok(viewport);
  await page.setViewportSize({ width: 320, height: viewport.height });
  const narrowSettings = await boundingBox(settings);
  for (const button of [disable, enable]) {
    const bounds = await boundingBox(button);
    expect(bounds.x).toBeGreaterThanOrEqual(narrowSettings.x - 0.5);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(narrowSettings.x + narrowSettings.width + 0.5);
  }
  await page.setViewportSize(viewport);

  await disable.click();
  expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();
  expect(preferenceRequests).toEqual([]);
  await enable.click();
  await expect(settings.getByRole('status')).toContainText(/allow notifications when prompted/i);
  await expect(checked).toHaveCount(0);
  await page.evaluate(() => { window.blockPush = true; });
  await enable.click();
  await expect(settings.getByRole('status')).toContainText(/blocked/i);
  expect(await page.evaluate(() => window.permissionRequested)).toBe(1);
  expect(preferenceRequests).toEqual([]);
  await page.evaluate(() => { window.blockPush = false; window.allowPush = true; });
  try {
    await enable.click();
    await expect(enable).toHaveAttribute('aria-busy', 'true');
    await expect(disable).toBeDisabled();
    await expect(settings.getByRole('switch', { name: 'Direct messages', exact: true })).toBeDisabled();
    await expect(firstCheckIn).toBeDisabled();
    await expect(secondCheckIn).toBeDisabled();
    await expect(checked).toHaveCount(0);
  } finally {
    respond.resolve();
  }
  await expect(settings.getByRole('status')).toHaveText('Could not save notifications.');
  await expect(checked).toHaveCount(0);
  await enable.click();
  await expect(checked).toHaveCount(12);
  await expect(firstCheckIn).toBeEnabled();
  await expect(secondCheckIn).toBeEnabled();
  expect(await page.evaluate(() => window.permissionRequested)).toBe(2);
  await timing.getByRole('button', { name: '1 Hour', exact: true }).click();
  await expect(toast.getByRole('status')).toHaveText('Notifications paused.');
  await expect(timing.getByText('Notifications paused.', { exact: true })).toHaveCount(0);
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();
  await expect(timing.getByText(/Paused until/)).toBeVisible();
  await timing.getByRole('button', { name: 'Resume Now' }).click();
  await expect(toast.getByRole('status')).toHaveText('Notification pause ended.');
  await expect(timing.getByText('Notification pause ended.', { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(checked).toHaveCount(12);
  await disable.click();
  await expect(checked).toHaveCount(0);
  await expect(sounds).toBeChecked();
  expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();
  expect(preferenceRequests).toEqual([
    { category: 'all', enabled: true }, { category: 'all', enabled: true }, { category: 'all', enabled: false },
  ]);

  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
  await page.goto(`${app.origin}/setup`);
  const setupSettings = page.getByRole('region', { name: 'Hear about what matters', exact: true });
  await setupSettings.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(setupSettings.getByRole('group', { name: 'Chat', exact: true }).getByRole('switch')).toHaveCount(5);
  await setupSettings.getByRole('button', { name: 'Enable all notifications', exact: true }).click();
  const setupChecked = setupSettings.getByRole('switch', { checked: true, name: /^(?!Chat sounds$)/ });
  await expect(setupChecked).toHaveCount(12);
  await setupSettings.getByRole('switch', { name: 'Direct messages', exact: true }).click();
  await expect(setupChecked).toHaveCount(11);
  expect(await page.evaluate(() => window.permissionRequested)).toBeUndefined();
  await expect(setupSettings.getByRole('button', { name: 'Save Timing' })).toHaveCount(0);
  await expect(setupSettings.getByText(/^This Device ·/)).toHaveCount(0);
  const setupTiming = setupSettings.getByRole('group', { name: 'Notification Timing' });
  const setupTimingDivider = setupTiming.locator('h2 + div, h3 + div');
  await expect(setupTiming.getByLabel(/Check-in Time/)).toHaveCount(0);
  await expect(setupTimingDivider).toHaveCSS('border-top-width', dividerWidth);
  await expect(setupTimingDivider).toHaveCSS('border-top-color', dividerColor);
  await expect(setupTiming.locator('.setting')).toHaveCSS('border-top-width', '0px');
  const quiet = setupTiming.getByRole('switch', { name: 'Quiet Hours' });
  const from = setupTiming.getByLabel('From', { exact: true });
  const until = setupTiming.getByLabel('Until', { exact: true });
  const pause = setupTiming.getByRole('group', { name: 'Pause Notifications' });
  const pauseLabel = pause.getByText('Pause Notifications', { exact: true });
  const pauseHour = pause.getByRole('button', { name: '1 Hour', exact: true });
  const pauseDay = pause.getByRole('button', { name: '24 Hours', exact: true });
  const resume = pause.getByRole('button', { name: 'Resume Now' });
  const [labelBox, hourBox, dayBox, pauseBox] = await Promise.all([pauseLabel, pauseHour, pauseDay, pause].map(boundingBox));
  expect(labelBox.y + labelBox.height / 2).toBeCloseTo(hourBox.y + hourBox.height / 2, 0);
  expect(hourBox.y).toBeCloseTo(dayBox.y, 0);
  expect(hourBox.x + hourBox.width).toBeLessThan(dayBox.x);
  expect(dayBox.width).toBeLessThan(pauseBox.width / 2);
  const timingSaved = toast.getByRole('status').filter({ hasText: 'Notification timing saved.' });
  await expect(quiet).not.toBeChecked();
  await quiet.click();
  await expect(timingSaved).toBeVisible();
  await expect(setupTiming.getByText('Notification timing saved.', { exact: true })).toHaveCount(0);
  await page.reload();
  await setupSettings.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(quiet).toBeChecked();
  await expect(from).toHaveValue('22:00');
  await expect(until).toHaveValue('08:00');
  const setupDailyCheckIn = setupSettings.getByRole('group', { name: 'Daily Check-in', exact: true });
  const setupFirstCheckIn = setupDailyCheckIn.getByLabel('First Check-in Time');
  const setupSecondCheckIn = setupDailyCheckIn.getByLabel('Second Check-in Time');
  await setupFirstCheckIn.fill('09:15');
  await expect(setupTiming).toHaveAttribute('data-release-editing', 'true');
  await setupFirstCheckIn.press('Enter');
  await expect(page).toHaveURL(/\/setup$/);
  await setupSecondCheckIn.fill('09:15');
  await expect(setupDailyCheckIn.getByRole('alert')).toContainText(/different/i);
  await expect(setupFirstCheckIn).toHaveValue('09:15');
  await expect(setupSecondCheckIn).toHaveValue('09:15');
  await setupSecondCheckIn.fill('');
  await expect(setupDailyCheckIn.getByRole('alert')).toContainText(/enter/i);
  await setupSecondCheckIn.fill('19:45');
  await expect(timingSaved).toBeVisible();
  await expect(setupDailyCheckIn.getByRole('alert')).toHaveCount(0);
  await expect(setupTiming).not.toHaveAttribute('data-release-editing');
  await expect(page).toHaveURL(/\/setup$/);
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();

  await page.route('**/api/notifications/timing', route => route.fulfill({
    status: 503, json: { message: 'Could not save notification timing.' },
  }), { times: 1 });
  await from.fill('21:15');
  await expect(setupTiming.getByRole('status')).toHaveText('Could not save notification timing.');
  await expect(toast).toHaveCount(0);
  await expect(from).toHaveValue('21:15');
  await setupTiming.getByRole('button', { name: 'Retry timing save' }).click();
  await expect(timingSaved).toBeVisible();

  const saveStarted = Promise.withResolvers<void>();
  const releaseSave = Promise.withResolvers<void>();
  await page.route('**/api/notifications/timing', async route => {
    saveStarted.resolve();
    await releaseSave.promise;
    await route.continue();
  }, { times: 1 });
  await setupFirstCheckIn.fill('10:15');
  await saveStarted.promise;
  const pendingTimingHeight = await setupTiming.evaluate(node => node.getBoundingClientRect().height);
  try {
    await setupFirstCheckIn.fill('09:15');
    await expect(pauseHour).toBeDisabled();
  } finally {
    releaseSave.resolve();
  }
  await expect(setupTiming).not.toHaveAttribute('data-release-editing');
  expect(await setupTiming.evaluate(node => node.getBoundingClientRect().height)).toBe(pendingTimingHeight);
  await page.reload();
  await setupSettings.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(setupFirstCheckIn).toHaveValue('09:15');

  const pauseStarted = Promise.withResolvers<void>();
  const releasePause = Promise.withResolvers<void>();
  await page.route('**/api/notifications/timing', async route => {
    pauseStarted.resolve();
    await releasePause.promise;
    await route.continue();
  }, { times: 1 });
  const pauseHeight = await setupTiming.evaluate(node => node.getBoundingClientRect().height);
  const pauseSize = await controlSize(pauseHour);
  await pauseHour.click();
  await pauseStarted.promise;
  try {
    await expect(pauseHour).toHaveAttribute('aria-busy', 'true');
    expect(await controlSize(pauseHour)).toEqual(pauseSize);
    expect(await setupTiming.evaluate(node => node.getBoundingClientRect().height)).toBe(pauseHeight);
    await setupFirstCheckIn.fill('10:15');
    await setupFirstCheckIn.fill('09:30');
    await until.fill('08:15');
  } finally {
    releasePause.resolve();
  }
  await expect(timingSaved).toBeVisible();
  await page.reload();
  await setupSettings.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(quiet).toBeChecked();
  await expect(from).toHaveValue('21:15');
  await expect(until).toHaveValue('08:15');
  await expect(setupFirstCheckIn).toHaveValue('09:30');
  await expect(setupSecondCheckIn).toHaveValue('19:45');
  const pausedUntil = pause.getByText(new RegExp(`Paused until .+${timeZone}`));
  await expect(pausedUntil).toBeVisible();
  await page.setViewportSize({ width: 320, height: viewport.height });
  const narrowPause = await boundingBox(pause);
  const narrowStatus = await boundingBox(pausedUntil);
  for (const control of [pauseLabel, pauseHour, pauseDay, resume]) {
    const bounds = await boundingBox(control);
    expect(bounds.x).toBeGreaterThanOrEqual(narrowPause.x - 0.5);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(narrowPause.x + narrowPause.width + 0.5);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(narrowStatus.y);
  }
  await page.setViewportSize(viewport);
  await resume.click();
  await expect(setupTiming.getByText(/Paused until/)).toHaveCount(0);
  // The pause duration is measured by the server even if the device clock runs ahead.
  await page.clock.setFixedTime(new Date(Date.now() + 5 * 60_000));
  await pauseDay.click();
  await expect(toast.getByRole('status')).toHaveText('Notifications paused.');
  await expect(pausedUntil).toBeVisible();
  await page.reload();
  await setupSettings.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(pausedUntil).toBeVisible();
  await setupFirstCheckIn.fill('19:45');
  await expect(setupTiming).toHaveAttribute('data-release-editing', 'true');
  const setupDisable = setupSettings.getByRole('button', { name: 'Disable all notifications', exact: true });
  const setupEnable = setupSettings.getByRole('button', { name: 'Enable all notifications', exact: true });
  await expect(setupDisable).toHaveAccessibleDescription('Turning off all notifications resets timing on this device.');
  await setupDisable.click();
  await expect(toast.getByRole('status')).toHaveText('Notifications are off. Timing was reset.');
  await expect(setupTiming).not.toHaveAttribute('data-release-editing');
  await setupEnable.click();
  await expect(quiet).not.toBeChecked();
  await expect(setupFirstCheckIn).toHaveValue('08:30');
  await expect(setupSecondCheckIn).toHaveValue('18:30');
  await setupDisable.click();
  await expect(toast.getByRole('status')).toHaveText('Notifications are off. Timing was reset.');
  await setupSettings.getByRole('switch', { name: 'Direct messages', exact: true }).click();
  await expect(setupFirstCheckIn).toBeDisabled();
  await expect(setupSecondCheckIn).toBeDisabled();
  await quiet.click();
  await expect(timingSaved).toBeVisible();
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();
  await quiet.click();
  await expect(timingSaved).toBeVisible();
  await page.reload();
  await setupSettings.getByRole('button', { name: 'Customize', exact: true }).click();
  await expect(quiet).not.toBeChecked();
  await setupSettings.getByRole('switch', { name: 'Direct messages', exact: true }).click();
  await expect(toast.getByRole('status')).toHaveText('Notifications are off. Timing was reset.');
  await expect(quiet).not.toBeChecked();
  await page.close();
});

app('Profile sections let members keep, discard, or save a draft before switching sections', async ({ app, page }) => {
  const me = `${app.origin}/api/me`;
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile#about`);
  const section = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
  const back = page.getByRole('link', { name: 'Back to Profile' });
  const bio = page.getByRole('textbox', { name: 'About Me' });
  const phone = page.getByRole('textbox', { name: 'Phone number', exact: true });
  const dialog = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  const avatar = page.getByRole('banner').getByRole('link', { name: 'Your Profile' });

  await expect(section('About You')).toBeVisible();
  await openProfileSection(page, 'Sharing and Privacy');
  await expect(section('Sharing and Privacy')).toBeVisible();
  await expect(phone).toBeEmpty();
  await expect(bio).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  await openProfileSection(page, 'About You');
  await bio.fill('A bio draft');
  await back.click();
  await expect(dialog).toContainText('About You');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(back).toBeFocused();
  await expect(section('About You')).toBeVisible();
  await expect(bio).toHaveValue('A bio draft');
  await avatar.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(avatar).toBeFocused();
  await expect(bio).toHaveValue('A bio draft');
  await back.click();
  await dialog.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page.getByRole('button', { name: 'Sign Out' })).toBeVisible();
  await openProfileSection(page, 'About You');
  await expect(bio).toBeEmpty();

  await bio.fill('A saved bio');
  await expect(await page.request.patch(me, { data: { phone: '415-555-0106' } })).toBeOK();
  await page.route(me, route => route.fulfill({ status: 503, json: { message: 'Profile temporarily unavailable.' } }), { times: 1 });
  await back.click();
  const saveAndContinue = dialog.getByRole('button', { name: 'Save and continue' });
  await saveAndContinue.click();
  await expect(dialog.getByText('Profile temporarily unavailable.')).toBeVisible();
  await expect(page.locator('textarea[name="aboutMe"]')).toHaveValue('A saved bio');
  expect((await (await page.request.get(me)).json()).aboutMe).toBe('');
  await saveAndContinue.click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(`${app.origin}/profile`);
  expect(await (await page.request.get(me)).json()).toMatchObject({ aboutMe: 'A saved bio', phone: '415-555-0106' });

  await openProfileSection(page, 'Sharing and Privacy');
  await expect(phone).toHaveValue('415-555-0106');
  await phone.fill('415-555-0107');
  await page.getByRole('link', { name: 'Skip to content' }).press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  // Skipping to the content is not a move, so the section and its address stay.
  await expect(page).toHaveURL(`${app.origin}/profile#privacy`);
  await expect(section('Sharing and Privacy')).toBeVisible();
  await expect(phone).toHaveValue('415-555-0107');
  // A link to another page is held too.
  await page.getByRole('link', { name: 'Read the privacy policy' }).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`${app.origin}/profile#privacy`);
  await phone.fill('415-555-0106');
  await back.click();
  await expect(dialog).toHaveCount(0);
  await openProfileSection(page, 'About You');
  await expect(bio).toHaveValue('A saved bio');
});

app('five destinations on every width and a Profile home behind the avatar', async ({ app, page, appBrowser }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(app.origin);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const avatar = page.getByRole('banner').getByRole('link', { name: 'Your Profile' });
  const sections = page.getByRole('navigation', { name: 'Profile sections' });
  const tabs = ['Home', 'Meetups', 'Chat', 'Crew', 'Free Time'];
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(nav.getByRole('link')).toHaveText(tabs);
    await expect(nav.locator('[aria-current="page"]')).toHaveText('Home');
    await expect(avatar).not.toHaveAttribute('aria-current');
    expect((await boundingBox(avatar)).height).toBeGreaterThanOrEqual(44);
  }
  await expect(page.getByRole('banner')).not.toContainText(version);
  await expect(page.getByRole('banner')).not.toContainText('One day at a time');

  for (const [path, heading] of [
    ['/profile', username], ['/profile#about', 'About You'], ['/profile#privacy', 'Sharing and Privacy'],
    ['/profile#notifications', 'Notifications'], ['/profile#account', 'Account'], ['/help', 'Help & FAQ'],
    ['/crew/about', 'About'], ['/admin/invites', 'Admin'], ['/admin', 'Admin'],
  ]) {
    await page.goto(app.origin + path);
    await expect(page.getByRole('heading', { level: 1, name: heading, exact: true })).toBeVisible();
    await expect(avatar).toHaveAttribute('aria-current', 'page');
    await expect(nav.locator('[aria-current]')).toHaveCount(0);
  }
  await expect(page.getByRole('navigation', { name: 'Crew sections' })).toHaveCount(0);
  await page.goto(`${app.origin}/crew`);
  await expect(page.getByRole('navigation', { name: 'Crew sections' }).getByRole('link')).toHaveText(['The Crew', 'My Reminders']);

  await avatar.click();
  await expect(sections.getByRole('link')).toHaveCount(7);
  for (const name of ['About You', 'Sharing and Privacy', 'Notifications', 'Account', 'Help and FAQ', 'About and the Crew Code', 'Admin']) {
    await expect(sections.getByRole('link', { name, exact: true })).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Sign Out', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'See What the Crew Sees' })).toHaveAttribute('href', '/crew/1');
  const whatsNew = sections.getByRole('button', { name: `What’s New ${version}`, exact: true });
  await whatsNew.click();
  await expect(page.getByRole('dialog', { name: 'Changelog' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(whatsNew).toBeFocused();

  const memberContext = await appBrowser.newContext();
  await createViewer(page, memberContext, app.origin, 'plain-member');
  const member = await memberContext.newPage();
  await member.goto(`${app.origin}/profile`);
  const memberSections = member.getByRole('navigation', { name: 'Profile sections' });
  await expect(memberSections.getByRole('link', { name: 'Account', exact: true })).toBeVisible();
  await expect(memberSections.getByRole('link', { name: 'Admin', exact: true })).toHaveCount(0);
  await member.goto(`${app.origin}/admin`);
  await expect(member.getByRole('heading', { level: 1, name: 'Admin access required' })).toBeVisible();
  await expect(member.getByRole('navigation', { name: 'Admin sections' })).toHaveCount(0);

  // A notification link opens its section, also for a member who has to sign in first.
  await expect(await member.request.post(`${app.origin}/api/auth/logout`)).toBeOK();
  await member.goto(`${app.origin}/profile#notifications`);
  await signIn(member, 'plain-member');
  await expect(member).toHaveURL(`${app.origin}/profile#notifications`);
  await expect(member.getByRole('heading', { level: 1, name: 'Notifications' })).toBeFocused();
});

app('Android Back returns from a Profile section to the list and then to the previous screen', async ({ app, page }) => {
  const website = 'https://www.virtue-crew.com';
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.route(`${website}/api/**`, async route => {
    const { pathname, search } = new URL(route.request().url());
    const cors = { 'Access-Control-Allow-Origin': app.origin, 'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Headers': 'content-type,x-notification-member-id,x-chat-member-id',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (pathname === '/api/notifications/native/status') return route.fulfill({ headers: cors, json: { available: true, categories: [] } });
    if (pathname === '/api/notifications/prompt') return route.fulfill({ headers: cors, json: { show: false } });
    if (pathname === '/api/me/reminders') return route.fulfill({ headers: cors, json: { reminder: null } });
    if (pathname.startsWith('/api/chat/socket.io') || pathname === '/api/meetups/events') return route.fulfill({ status: 503, headers: cors });
    if (route.request().method() !== 'GET') return route.fulfill({ status: 204, headers: cors });
    const response = await page.request.get(app.origin + pathname + search);
    await route.fulfill({ response, headers: { ...response.headers(), ...cors } });
  });
  await page.addInitScript(() => {
    Object.assign(window, { androidBridge: {}, Capacitor: {
      PluginHeaders: [
        { name: 'App', methods: [{ name: 'getLaunchUrl', rtype: 'promise' }, { name: 'addListener' }, { name: 'removeListener', rtype: 'promise' }] },
        { name: 'NativeNotifications', methods: ['permission', 'getBinding', 'consumeTap'].map(name => ({ name, rtype: 'promise' })) },
      ],
      nativePromise: (_plugin: string, method: string) => Promise.resolve(method === 'permission' ? { state: 'denied' } : {}),
      nativeCallback: (_plugin: string, _method: string, options: { eventName: string }, callback: (event: object) => void) => {
        if (options.eventName === 'backButton') window.addEventListener('test:android-back', () => callback({ canGoBack: true }));
        return 'test-native-listener';
      },
    } });
  });
  const back = () => page.evaluate(() => window.dispatchEvent(new Event('test:android-back')));

  await page.goto(`${app.origin}/crew`);
  await page.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'About You');
  await page.getByRole('textbox', { name: 'Display name' }).fill('Draft name');
  await back();
  const dialog = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile#about`);
  await back();
  await dialog.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile`);
  await back();
  await expect(page).toHaveURL(`${app.origin}/crew`);
  // Drain the proxy before context teardown disposes its response bodies.
  await page.unrouteAll({ behavior: 'wait' });
});

app('unsaved Profile changes block Back and every other way out until saved or discarded', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/free-time`);
  await page.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'About You');
  await expect(page).toHaveURL(`${app.origin}/profile#about`);
  const name = page.getByRole('textbox', { name: 'Display name' });
  const dialog = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  const length = await page.evaluate(() => history.length);
  await name.fill('Draft name');

  for (let press = 0; press < 2; press++) {
    await page.evaluate(() => history.back());
    await expect(dialog).toBeVisible();
    // A second Back while the question is open changes nothing.
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(`${app.origin}/profile#about`);
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(`${app.origin}/profile#about`);
    await expect(name).toHaveValue('Draft name');
    expect(await page.evaluate(() => history.length)).toBe(length);
  }
  for (const link of [
    page.getByRole('link', { name: 'Back to Profile' }),
    page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Home', exact: true }),
  ]) {
    await link.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(`${app.origin}/profile#about`);
    await expect(name).toHaveValue('Draft name');
  }
  await page.evaluate(() => history.back());
  await dialog.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile`);
  await openProfileSection(page, 'About You');
  await expect(name).toHaveValue(username);
  await page.getByRole('link', { name: 'Back to Profile' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile`);
  await page.goBack();
  await expect(page).toHaveURL(`${app.origin}/free-time`);

  // Forward is held the same way: leave About You for Home, come back, and edit.
  await page.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'About You');
  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Home', exact: true }).click();
  await page.goBack();
  await expect(page).toHaveURL(`${app.origin}/profile#about`);
  await name.fill('Forward draft');
  await page.evaluate(() => history.forward());
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile#about`);
  await expect(name).toHaveValue('Forward draft');
  await page.evaluate(() => history.forward());
  await dialog.getByRole('button', { name: 'Discard changes' }).click();
  await expect(page).toHaveURL(`${app.origin}/`);
});

app('the unsaved changes question keeps focus on the new page when leaving and returns it when staying', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const main = page.getByRole('main');
  const tabs = page.getByRole('navigation', { name: 'Main navigation' });
  const avatar = page.getByRole('banner').getByRole('link', { name: 'Your Profile' });
  const name = page.getByRole('textbox', { name: 'Display name' });
  const dialog = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  // The dialog hands focus back a tick after it closes, so let that happen before looking.
  const settle = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 100)));
  const leave = async (link: Locator, answer: string, destination: string, draft: string) => {
    await page.goto(`${app.origin}/profile#about`);
    await name.fill(draft);
    await link.click();
    await dialog.getByRole('button', { name: answer }).click();
    await expect(page).toHaveURL(app.origin + destination);
    await expect(dialog).toHaveCount(0);
    await settle();
    await expect(main).toBeFocused();
  };

  await leave(tabs.getByRole('link', { name: 'Home', exact: true }), 'Discard changes', '/', 'Discarded');
  await leave(tabs.getByRole('link', { name: 'Meetups', exact: true }), 'Save and continue', '/meetups', 'Saved name');
  await leave(avatar, 'Discard changes', '/profile', 'Discarded again');

  await page.goto(`${app.origin}/profile#about`);
  await name.fill('Staying');
  const home = tabs.getByRole('link', { name: 'Home', exact: true });
  await home.click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  await settle();
  await expect(home).toBeFocused();
});

app('Profile notifications name the page, and the setup step keeps its own title', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/crew`);
  await page.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'Notifications');
  await expect(page).toHaveTitle('Notifications · Virtue Crew');
  await page.goto(`${app.origin}/crew`);
  await page.goto(`${app.origin}/profile#notifications`);
  await expect(page).toHaveTitle('Notifications · Virtue Crew');
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
  await page.goto(`${app.origin}/setup`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Hear about what matters');
  await expect(page).toHaveTitle('Hear about what matters · Virtue Crew');
});

app('profile treats an explicitly accepted setup name as an unsaved edit', async ({ app, page }) => {
  const me = `${app.origin}/api/me`;
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.route(me, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), displayName: 'Crew member', setupNamePending: true } });
  }, { times: 1 });
  await page.goto(`${app.origin}/profile#about`);
  const name = page.getByRole('textbox', { name: 'Display name' });
  await name.fill('Temporary name');
  await name.fill('Crew member');
  await page.getByRole('link', { name: 'Back to Profile' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  await expect(dialog).toBeVisible();
  const patch = page.waitForRequest(request => request.url() === me && request.method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Save and continue' }).click();
  expect((await patch).postDataJSON()).toMatchObject({ displayName: 'Crew member' });
  await expect(page).toHaveURL(`${app.origin}/profile`);
});

app('Profile holds a move until an in-flight save finishes', async ({ app, page }) => {
  const me = `${app.origin}/api/me`;
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile#privacy`);
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill('415-555-0109');
  let pending: Route | undefined;
  // The app also reads this address in the background, so hold only the save.
  await page.route(me, async route => {
    if (route.request().method() === 'PATCH') pending = route;
    else await route.continue();
  });
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect.poll(() => Boolean(pending)).toBe(true);
  await page.getByRole('link', { name: 'Your Profile' }).click();
  const dialog = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  await expect(dialog.getByRole('button', { name: 'Discard changes' })).toBeDisabled();
  await expect(page).toHaveURL(`${app.origin}/profile#privacy`);
  await pending!.continue();
  await expect(page).toHaveURL(`${app.origin}/profile`);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  expect((await (await page.request.get(me)).json()).phone).toBe('415-555-0109');
});

app('profile save feedback waits for the server and supports repeat, pause, timeout and dismissal', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile#about`);
  const save = page.getByRole('button', { name: 'Save changes' });
  const saving = save.and(page.locator('[aria-busy="true"]'));
  const saved = page.getByRole('status').filter({ hasText: 'Profile saved.' });
  const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
  const name = page.getByLabel('Display name');
  await name.fill('Save feedback test');
  let attempts = 0;
  const respond = Promise.withResolvers<void>();
  await page.route('**/api/me', async route => {
    if (route.request().method() !== 'PATCH') return route.continue();
    if (++attempts !== 1) return route.continue();
    await respond.promise;
    await route.fulfill({ status: 503, json: { message: 'Could not save your profile.' } });
  });
  const saveSize = await controlSize(save);
  try {
    await save.click();
    await expect(saving).toBeDisabled({ timeout: 2000 });
    await expect(saving.locator('.pending-spinner')).toBeVisible();
    expect(await controlSize(saving)).toEqual(saveSize);
    await page.getByRole('main').locator('form').evaluate(form => (form as HTMLFormElement).requestSubmit());
    await expect(saved).toHaveCount(0);
  } finally {
    respond.resolve();
  }
  const error = page.getByRole('main').getByText('Could not save your profile.', { exact: true });
  await expect(error).toBeVisible();
  await expect(name).toHaveValue('Save feedback test');
  await expect(saved).toHaveCount(0);
  expect(attempts).toBe(1);

  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 1000);
  await save.click();
  await expect(error).toHaveCount(0);
  await expect(saved).toHaveCount(1);
  await page.clock.runFor(4000);
  await save.click();
  await expect.poll(() => attempts).toBe(3);
  await expect(save).toBeEnabled();
  await page.clock.runFor(2000);
  await expect(saved).toBeVisible();
  await dismiss.hover();
  await page.clock.runFor(5000);
  await expect(saved).toBeVisible();
  await dismiss.focus();
  await page.mouse.move(0, 0);
  await page.clock.runFor(5000);
  await expect(saved).toBeVisible();
  await name.focus();
  await page.clock.runFor(2999);
  await expect(saved).toBeVisible();
  await page.clock.runFor(1);
  await expect(saved).toHaveCount(0);

  await save.click();
  await expect(saved).toBeVisible();
  await dismiss.click();
  await expect(saved).toHaveCount(0);
});

app('profile save stays fixed without covering profile controls', async ({ app, page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`${app.origin}/profile#about`);
  await signIn(page, username);

  const form = page.getByRole('main').locator('form');
  const save = page.getByRole('button', { name: 'Save changes' });
  const areaHelp = page.getByText('Choose any areas you’d like to meet in, or leave all unchecked. Your preferences are private.');
  const mobileToolbar = page.locator('.mobile-tabbar');
  await expect(save).toBeVisible();
  const box = (locator: Locator) => locator.evaluate(element => {
    const { x, y, width, bottom } = element.getBoundingClientRect();
    return { x, y, width, bottom };
  });

  const desktopForm = await box(form);
  const desktopBefore = await box(save);
  expect(desktopBefore.x).toBeCloseTo(desktopForm.x, 0);
  expect(desktopBefore.width).toBeCloseTo(desktopForm.width, 0);
  expect(desktopBefore.bottom).toBeCloseTo(page.viewportSize()!.height, 0);
  await areaHelp.scrollIntoViewIfNeeded();
  const desktopAfter = await box(save);
  expect(desktopAfter).toEqual(desktopBefore);
  expect((await box(areaHelp)).bottom).toBeLessThanOrEqual(desktopAfter.y);
  await save.click();
  const saved = page.getByText('Profile saved.', { exact: true });
  await expect(saved).toBeVisible();
  expect(await box(save)).toEqual(desktopBefore);
  const dismiss = page.getByRole('button', { name: 'Dismiss notification' });
  const desktopFeedback = await box(dismiss);
  expect(desktopFeedback.bottom).toBeLessThanOrEqual(desktopBefore.y);
  expect(desktopFeedback.x).toBeGreaterThan(desktopForm.x + desktopForm.width);

  await page.setViewportSize({ width: 390, height: 700 });
  await page.evaluate(() => window.scrollTo(0, 0));
  const mobileBefore = await box(save);
  const toolbarBefore = await box(mobileToolbar);
  expect(mobileBefore.x).toBe(0);
  expect(mobileBefore.width).toBe(390);
  expect(mobileBefore.bottom).toBeCloseTo(toolbarBefore.y, 0);
  await areaHelp.scrollIntoViewIfNeeded();
  const mobileAfter = await box(save);
  expect(mobileAfter).toEqual(mobileBefore);
  expect((await box(areaHelp)).bottom).toBeLessThanOrEqual(mobileAfter.y);
  expect((await box(dismiss)).bottom).toBeLessThanOrEqual(mobileAfter.y);
});

app('profile contact selections stay private until saved and apply independently to Crew viewers', async ({ app, page, appBrowser: browser }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${app.origin}/profile`);
  await signIn(page, username);
  await expect(page.getByRole('heading', { level: 1, name: username, exact: true })).toBeVisible();
  await openProfileSection(page, 'Sharing and Privacy');
  const phoneAudience = page.getByRole('combobox', { name: 'Who can see my phone number?', exact: true });
  const emailAudience = page.getByRole('combobox', { name: 'Who can see my email?', exact: true });
  await expect(phoneAudience).toHaveValue('everyone');
  await expect(emailAudience).toHaveValue('everyone');

  const maya = await browser.newPage();
  const jordan = await browser.newPage();
  const staleProfile = await page.context().newPage();
  try {
    await createViewer(page, maya, app.origin, 'maya-chen', 'Maya Chen');
    await createViewer(page, jordan, app.origin, 'jordan-ellis', 'Jordan Ellis');
    await staleProfile.goto(`${app.origin}/profile#privacy`);
    const stalePhoneAudience = staleProfile.getByRole('combobox', { name: 'Who can see my phone number?', exact: true });
    await expect(stalePhoneAudience).toHaveValue('everyone');
    await page.reload();
    const phone = '415-555-0106';
    const email = 'crew.member@example.com';
    await expect(phoneAudience).toHaveAccessibleDescription('Sharing preview: No phone number entered.');
    await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill(phone);
    await expect(phoneAudience).toHaveAccessibleDescription(/including members who join later/);
    const date = page.locator('input[name="sobrietyDate"]');
    await date.fill('2020-10-10');
    const showDate = page.getByRole('switch', { name: 'Show my sobriety date on my crew profile' });
    const celebrate = page.getByRole('switch', { name: 'Celebrate my milestones in Crew Chat' });
    await showDate.click();
    await expect(showDate).toHaveAccessibleDescription('Sharing preview: Your sobriety date is hidden on your crew profile.');
    await expect(celebrate).toHaveAccessibleDescription(/mention you and share your milestone in Crew Chat, even if your date is hidden/);
    await showDate.click();
    await expect(showDate).toHaveAccessibleDescription('Sharing preview: Your sobriety date is visible on your crew profile.');
    await page.getByRole('textbox', { name: 'Email address', exact: true }).fill(email);
    await phoneAudience.selectOption('selected');
    const search = page.getByRole('searchbox', { name: 'Search members' });
    await expect(search).toBeFocused();
    await expect(page.getByRole('checkbox', { name: username })).toHaveCount(0);
    await search.fill('MAYA');
    await expect(page.getByRole('checkbox', { name: 'Jordan Ellis' })).toHaveCount(0);
    await page.getByRole('checkbox', { name: 'Maya Chen' }).check();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(search).toHaveCount(0);
    await expect(page.getByText('Sharing preview: Visible to Maya Chen.', { exact: true })).toBeVisible();
    await emailAudience.selectOption('selected');
    await page.getByRole('checkbox', { name: 'Jordan Ellis' }).check();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByText('Sharing preview: Visible to Jordan Ellis.', { exact: true })).toBeVisible();

    await maya.goto(`${app.origin}/crew/1`);
    await expect(maya.getByRole('heading', { name: username })).toBeVisible();
    await expect(maya.getByRole('heading', { name: 'Contact' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();

    await maya.reload();
    await expect(maya.getByRole('link', { name: phone })).toHaveAttribute('href', 'tel:+14155550106');
    await expect(maya.getByRole('link', { name: email })).toHaveCount(0);
    await jordan.goto(`${app.origin}/crew`);
    await jordan.getByRole('link', { name: username, exact: true }).click();
    const owner = jordan.getByRole('main');
    await expect(owner.getByRole('link', { name: email })).toHaveAttribute('href', `mailto:${email}`);
    await expect(owner.getByRole('link', { name: phone })).toHaveCount(0);
    await expect(owner.getByText(/hidden|not shared/i)).toHaveCount(0);

    await page.reload();
    await expect(phoneAudience).toHaveValue('selected');
    await expect(emailAudience).toHaveValue('selected');
    await page.getByRole('button', { name: 'Edit members for phone number' }).click();
    await expect(page.getByRole('checkbox', { name: 'Maya Chen' })).toBeChecked();
    await page.getByRole('checkbox', { name: 'Maya Chen' }).uncheck();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.getByText('Only you can see this until you select someone.')).toBeVisible();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
    await maya.reload();
    await expect(maya.getByRole('heading', { name: username })).toBeVisible();
    await expect(maya.getByRole('heading', { name: 'Contact' })).toHaveCount(0);

    const sameName = 'Alex Chen';
    const mayaProfile = await maya.request.patch(`${app.origin}/api/me`, { data: { displayName: sameName } });
    const jordanProfile = await jordan.request.get(`${app.origin}/api/me`);
    await expect(mayaProfile).toBeOK();
    await expect(jordanProfile).toBeOK();
    const { id: mayaId } = await mayaProfile.json();
    const { id: jordanId } = await jordanProfile.json();
    expect((await jordan.request.patch(`${app.origin}/api/me`, { data: { displayName: sameName } })).status()).toBe(409);
    app.setLegacyDisplayName(jordanId, sameName);
    await page.reload();
    await page.getByRole('button', { name: 'Edit members for phone number' }).click();
    for (const id of [mayaId, jordanId]) {
      await expect(page.getByRole('checkbox', { name: `${sameName} · Member #${id}` })).toBeVisible();
      await expect(page.getByRole('link', { name: `View profile for ${sameName} · Member #${id}` }))
        .toHaveAttribute('href', `/crew/${id}`);
    }
    await page.getByRole('checkbox', { name: `${sameName} · Member #${mayaId}`, exact: true }).check();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
    await maya.reload();
    await expect(maya.getByRole('link', { name: phone })).toBeVisible();

    await stalePhoneAudience.selectOption('selected');
    await staleProfile.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(stalePhoneAudience).toHaveAccessibleDescription('Sharing preview: No phone number entered.');
    await staleProfile.getByRole('button', { name: 'Save changes' }).click();
    const conflict = staleProfile.getByText('Your phone sharing list changed. Reload this page before saving.', { exact: true });
    await expect(conflict).toBeVisible();
    await maya.reload();
    await expect(maya.getByRole('link', { name: phone })).toBeVisible();

    const saveOwner = (data: { phoneAudience: 'onlyMe' | 'selected'; phoneMemberIds?: number[]; setupStep?: number }) =>
      page.request.patch(`${app.origin}/api/me`, { data });
    await expect(await saveOwner({ phoneAudience: 'onlyMe' })).toBeOK();
    staleProfile.on('dialog', dialog => dialog.accept());
    await staleProfile.reload();
    await expect(stalePhoneAudience).toHaveValue('onlyMe');
    const selected = await saveOwner({ phoneAudience: 'selected' });
    await expect(selected).toBeOK();
    const { id: ownerId } = await selected.json();
    await expect(await page.request.put(`${app.origin}/api/me/contact-grants/${mayaId}/phone`, {
      data: { ownerId, shared: false },
    })).toBeOK();
    await stalePhoneAudience.selectOption('selected');
    await expect(staleProfile.getByRole('checkbox', { name: `${sameName} · Member #${mayaId}`, exact: true })).toBeChecked();
    await staleProfile.getByRole('button', { name: 'Done', exact: true }).click();
    await staleProfile.getByRole('button', { name: 'Save changes' }).click();
    await expect(conflict).toBeVisible();
    await maya.reload();
    await expect(maya.getByRole('heading', { name: username })).toBeVisible();
    await expect(maya.getByRole('heading', { name: 'Contact' })).toHaveCount(0);

    await expect(await saveOwner({ phoneAudience: 'onlyMe', setupStep: 6 })).toBeOK();
    await staleProfile.goto(`${app.origin}/setup`);
    const setupAudience = staleProfile.getByRole('combobox', { name: 'Who can see my phone number?', exact: true });
    await expect(setupAudience).toHaveValue('onlyMe');
    await expect(await saveOwner({ phoneAudience: 'selected', phoneMemberIds: [mayaId] })).toBeOK();
    await setupAudience.selectOption('selected');
    await staleProfile.getByRole('button', { name: 'Done', exact: true }).click();
    await staleProfile.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(conflict).toBeVisible();
    await expect(staleProfile.getByRole('heading', { name: 'Choose what you share' })).toBeVisible();
    await maya.reload();
    await expect(maya.getByRole('link', { name: phone })).toBeVisible();

    await expect(await maya.request.put(`${app.origin}/api/me/blocks/${ownerId}`, { data: { ownerId: mayaId } })).toBeOK();
    await page.goto(`${app.origin}/profile#privacy`);
    await page.getByRole('button', { name: 'Edit members for phone number' }).click();
    await page.getByRole('checkbox', { name: `${sameName} · Member #${mayaId}`, exact: true }).check();
    await expect(phoneAudience).toHaveAccessibleDescription('Sharing preview: Some selected members are unavailable.');
    await phoneAudience.selectOption('everyone');
    await expect(phoneAudience).toHaveAccessibleDescription(/including members who join later\. Blocks still apply\./);
    await maya.reload();
    await expect(maya.getByRole('heading', { name: username })).toBeVisible();
    await expect(maya.getByRole('link', { name: phone })).toHaveCount(0);
  } finally {
    await staleProfile.close();
    await maya.close();
    await jordan.close();
  }
});

app('sobriety privacy saves in Profile and setup, and Crew can open the celebration mention and react', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/profile#about`);
  const sobriety = page.getByRole('group', { name: 'Sobriety', exact: true });
  const contacts = page.getByRole('group', { name: 'Contact details', exact: true });
  const availability = page.getByRole('group', { name: 'Availability', exact: true });
  const date = sobriety.getByLabel('Sobriety date', { exact: true });
  const show = sobriety.getByRole('switch', { name: 'Show my sobriety date on my crew profile' });
  const celebrate = sobriety.getByRole('switch', { name: 'Celebrate my milestones in Crew Chat' });
  const callAvailability = { name: 'Show when I’m available to call', exact: true };
  async function expectSharingGroups() {
    const contactsTop = (await boundingBox(contacts)).y;
    expect((await boundingBox(sobriety)).y).toBeLessThan(contactsTop);
    expect(contactsTop).toBeLessThan((await boundingBox(availability)).y);
    await expect(contacts.getByLabel('Phone number', { exact: true })).toBeVisible();
    await expect(contacts.getByLabel('Email address', { exact: true })).toBeVisible();
    await expect(contacts.getByRole('switch', callAvailability)).toHaveCount(0);
    await expect(availability.getByRole('switch', callAvailability)).toBeVisible();
  }
  await expect(date).toHaveCount(0);
  await openProfileSection(page, 'Sharing and Privacy');
  await expect(date).toBeEmpty();
  await expectSharingGroups();
  await expect(show).toBeChecked();
  await expect(celebrate).toBeChecked();
  await expect(show).toHaveAccessibleDescription('Sharing preview: No sobriety date entered.');
  await expect(celebrate).toHaveAccessibleDescription(/Add a sobriety date.*Past posts stay in chat/);
  await date.fill('2020-02-29');
  await celebrate.click();
  await expect(celebrate).toHaveAccessibleDescription(/Future milestone celebrations are off\. Past posts stay in chat/);
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();

  const peer = await appBrowser.newPage();
  try {
    await createViewer(page, peer, origin, 'sobriety-viewer');
    await peer.goto(`${origin}/crew/1`);
    await expect(peer.getByText('Sober since Feb 29, 2020')).toBeVisible();
    await expect(await page.request.patch(`${api}/me`, { data: { setupStep: 6, homeTimeZone: pacificZone } })).toBeOK();
    await page.goto(`${origin}/setup`);
    await expect(page.getByRole('heading', { name: 'Choose what you share' })).toBeVisible();
    await expect(date).toHaveValue('2020-02-29');
    await expectSharingGroups();
    await expect(celebrate).not.toBeChecked();
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: pacificZone }).format();
    const recent = new Date(Date.parse(today) - 7 * 86_400_000).toISOString().slice(0, 10);
    await date.fill(recent);
    await show.click();
    await celebrate.click();
    await expect(show).toHaveAccessibleDescription('Sharing preview: Your sobriety date is hidden on your crew profile.');
    await expect(celebrate).toHaveAccessibleDescription(/share your milestone in Crew Chat, even if your date is hidden/);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Choose what you share' })).toHaveCount(0);
    const mine = await page.request.get(`${api}/me`);
    const profile = await mine.json();
    expect(profile).toMatchObject({ sobrietyDate: recent, showSobrietyDate: false, celebrateSobrietyMilestones: true });
    await peer.reload();
    await expect(peer.getByRole('heading', { name: username })).toBeVisible();
    await expect(peer.getByText(/^Sober since /)).toHaveCount(0);

    const celebrationName = '**https://example.invalid**';
    await expect(await page.request.patch(`${api}/me`, { data: { displayName: celebrationName } })).toBeOK();
    const restarted = await app.restart();
    await peer.setViewportSize({ width: 1440, height: 900 });
    await peer.goto(`${restarted}/chat`);
    const milestone = '1 week of sobriety!';
    const row = peer.getByRole('listitem').filter({ hasText: milestone });
    await expect(row.getByText('Crew celebration', { exact: true })).toBeVisible();
    await expect(row.locator('strong').getByText(milestone, { exact: true })).toBeVisible();
    await expect(row).not.toContainText(celebrationName);
    const mention = row.getByRole('button', { name: '@member-1', exact: true });
    const preview = peer.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Crew Chat' })
      .locator('span.chat-conversation-preview');
    await expect(preview).toContainText(milestone);
    await expect(preview).not.toContainText('**');
    await mention.click();
    const popup = peer.getByRole('dialog', { name: celebrationName, exact: true });
    await expect(popup.getByRole('link', { name: 'View Full Profile' })).toHaveAttribute('href', `/crew/${profile.id}`);
    await popup.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(row).toBeVisible();
    await row.hover();
    await row.getByRole('button', { name: 'Add reaction' }).click();
    await peer.getByRole('dialog', { name: 'Add reaction' }).getByRole('button', { name: 'Celebrate' }).click();
    await expect(row.getByRole('button', { name: 'Celebrate, 1 reaction' })).toHaveAttribute('aria-pressed', 'true');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${restarted}/chat`);
    const ownCelebration = page.getByRole('listitem').filter({ hasText: milestone });
    await chooseMessageAction(page, ownCelebration, 'Delete');
    await page.getByRole('alertdialog', { name: 'Delete message?' }).getByRole('button', { name: 'Delete message', exact: true }).click();
    await expect(page.getByText('Crew message', { exact: true })).toBeFocused();
    await expect(peer.getByText('Crew message', { exact: true })).toBeVisible();
  } finally {
    await peer.close();
  }
});

app('an old sobriety celebration displays its original name as literal text', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const legacyBody = '🎉 **https://example.invalid** @member-1 is celebrating 1 week of sobriety today.';
  await page.route('**/api/chat/crew/messages*', async route => {
    const response = await route.fetch();
    const history = await response.json();
    await route.fulfill({ response, json: [...history, {
      id: 1, kind: 'sobriety-celebration', displayName: 'Crew celebration', senderId: 1,
      body: legacyBody, mentions: [], createdAt: Date.now(), editedAt: null, deletedAt: null, deletedByName: null,
    }] });
  });
  await page.route('**/api/chat/conversations', async route => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: {
      ...data, crew: { ...data.crew, lastMessage: legacyBody, lastMessageAt: Date.now(), lastMessageIsCelebration: true },
    } });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/chat`);
  const row = page.getByRole('listitem').filter({ hasText: 'is celebrating 1 week of sobriety today' });
  await expect(row.getByText(legacyBody, { exact: true })).toBeVisible();
  await expect(row.getByRole('link')).toHaveCount(0);
  const preview = page.getByRole('navigation', { name: 'Conversations' }).getByRole('link', { name: 'Crew Chat' })
    .locator('span.chat-conversation-preview');
  await expect(preview).toHaveText(legacyBody);
});

app('profile email can be shared with Crew, hidden, and cleared', async ({ app, page, appBrowser: browser }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${app.origin}/profile`);
  await signIn(page, username);
  await openProfileSection(page, 'Sharing and Privacy');
  const email = page.getByLabel('Email address', { exact: true });
  const emailAudience = page.getByRole('combobox', { name: 'Who can see my email?', exact: true });
  const save = page.getByRole('button', { name: 'Save changes' });
  const saved = page.getByText('Profile saved.', { exact: true });
  await expect(email).toBeEmpty();
  await expect(emailAudience).toHaveValue('everyone');
  await expect(email).toHaveAttribute('type', 'email');
  await expect(email).toHaveAttribute('autocomplete', 'email');
  await expect(email).toHaveAttribute('maxlength', '254');
  await save.click();
  await expect(saved).toBeVisible();

  const domain = `${'a'.repeat(60)}.Example.COM`;
  const address = `Crew?tag#2%+meetup@${domain}`;
  await email.fill(address);
  await save.click();
  await expect(saved).toBeVisible();
  const viewer = await browser.newPage({ viewport: { width: 320, height: 800 } });
  try {
    await createViewer(page, viewer, app.origin, 'crew-viewer', 'Crew Viewer');
    await viewer.goto(`${app.origin}/crew/1`);
    const link = viewer.getByRole('link', { name: address });
    await expect(link).toHaveAttribute('href', `mailto:Crew%3Ftag%232%25%2Bmeetup@${domain}`);
    expect(await link.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);

    await emailAudience.selectOption('onlyMe');
    await save.click();
    await expect(saved).toBeVisible();
    await viewer.reload();
    await expect(viewer.getByRole('heading', { name: username, exact: true })).toBeVisible();
    await expect(link).toHaveCount(0);
  } finally {
    await viewer.close();
  }

  await page.reload();
  await expect(emailAudience).toHaveValue('onlyMe');
  await expect(email).toHaveValue(address);
  await email.clear();
  await save.click();
  await expect(saved).toBeVisible();
  await page.reload();
  await expect(email).toBeEmpty();
});

app('a Crew card opens a members-only page with their introduction and shared contact links', async ({ app, page }) => {
  await page.goto(`${app.origin}/crew/1`);
  await signIn(page, username);
  await expect(page).toHaveURL(`${app.origin}/crew/1`);
  await expect(page.getByRole('heading', { name: username, exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'About Me' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'About You');
  const aboutMe = page.getByRole('textbox', { name: 'About Me', exact: true });
  await expect(aboutMe).toHaveAccessibleDescription('A short introduction is encouraged but optional. Only crew members can see it.');
  await expect(aboutMe).toBeEmpty();
  await page.getByLabel('Display name').fill('Crew Member');
  const introduction = 'I enjoy trying new coffee shops.\n\nSee you at a meetup!';
  await aboutMe.fill(introduction);
  const save = page.getByRole('button', { name: 'Save changes' });
  const saved = page.getByText('Profile saved.', { exact: true });
  await save.click();
  await expect(saved).toBeVisible();
  await openProfileSection(page, 'Sharing and Privacy');
  await page.getByRole('textbox', { name: 'Phone number', exact: true }).fill('415-555-0106');
  await page.getByRole('textbox', { name: 'Email address', exact: true }).fill('crew.member@example.com');
  await save.click();
  await expect(saved).toBeVisible();

  await page.getByRole('link', { name: 'Crew', exact: true }).filter({ visible: true }).click();
  const profile = page.getByRole('link', { name: 'Crew Member', exact: true });
  const card = page.getByRole('listitem').filter({ has: profile });
  for (const width of [320, 1024]) {
    await page.setViewportSize({ width, height: 800 });
    await card.click({ position: { x: 8, y: 8 } });
    await expect(page).toHaveURL(`${app.origin}/crew/1`);
    await page.getByRole('link', { name: 'Back to Crew' }).click();
    await expect(card).toBeVisible();
  }
  await profile.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Crew Member', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'About Me' })).toBeVisible();
  const bio = page.getByText(introduction, { exact: true });
  expect(await bio.textContent()).toBe(introduction);
  await expect(bio).toHaveCSS('white-space', 'pre-wrap');
  await expect(page.getByRole('link', { name: '415-555-0106' })).toHaveAttribute('href', 'tel:+14155550106');
  await expect(page.getByRole('link', { name: 'crew.member@example.com' })).toHaveAttribute('href', 'mailto:crew.member@example.com');
  await page.getByRole('link', { name: 'Back to Crew' }).click();
  await expect(page).toHaveURL(`${app.origin}/crew`);

  await page.getByRole('link', { name: 'Your Profile' }).click();
  await openProfileSection(page, 'About You');
  await expect(aboutMe).toHaveValue(introduction);
  await aboutMe.clear();
  await save.click();
  await expect(saved).toBeVisible();
  await page.goto(`${app.origin}/crew/1`);
  await expect(page.getByRole('heading', { name: 'Crew Member', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'About Me' })).toHaveCount(0);
});

app('profile photos preview, persist across restart, and return to initials when removed', async ({ app, appBrowser: browser }) => {
  let device = await browser.newContext();
  const guest = await browser.newContext();
  try {
    let page = await device.newPage();
    let profilePhoto = page.getByRole('group', { name: 'Profile photo' });
    const save = async () => {
      await page.getByRole('button', { name: 'Save changes' }).click();
      await expect(page.getByText('Profile saved.', { exact: true })).toBeVisible();
    };
    await page.goto(`${app.origin}/profile#about`);
    await signIn(page, username);
    await expect(profilePhoto.getByText('E', { exact: true })).toBeVisible();
    const png = await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 200;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Expected a canvas context');
      ctx.fillStyle = '#db6247';
      ctx.fillRect(60, 0, 200, 200);
      return canvas.toDataURL().split(',')[1];
    });
    const chooser = page.waitForEvent('filechooser');
    await profilePhoto.getByRole('button', { name: 'Choose photo' }).click();
    await (await chooser).setFiles({ name: 'photo.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    const preview = profilePhoto.locator('img');
    await expect(preview).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
    await expect.poll(() => preview.evaluate(node => {
      const img = node as HTMLImageElement;
      return [img.naturalWidth, img.naturalHeight];
    })).toEqual([160, 160]);
    const edge = await preview.evaluate(img => {
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) throw new Error('Expected a canvas context');
      ctx.drawImage(img as HTMLImageElement, 0, 0);
      return Array.from(ctx.getImageData(2, 80, 1, 1).data.slice(0, 3));
    });
    expect(edge[0]).toBeGreaterThan(200);
    expect(edge[1]).toBeLessThan(120);
    expect(await (await page.request.get(`${app.origin}/api/me`)).json()).toMatchObject({ photoUrl: null });
    await save();
    const savedUrl = await preview.getAttribute('src');
    assert.ok(savedUrl);
    expect(savedUrl).toMatch(/^\/api\/crew\//);
    expect((await guest.request.get(`${app.origin}${savedUrl}`)).status()).toBe(401);

    const storageState = await device.storageState();
    // Close browser connections before waiting for the server's graceful shutdown.
    await Promise.all([device.close(), guest.close()]);
    const origin = await app.restart();
    device = await browser.newContext({ storageState });
    page = await device.newPage();
    profilePhoto = page.getByRole('group', { name: 'Profile photo' });
    await page.goto(`${origin}/crew`);
    const card = page.getByRole('listitem').filter({ hasText: username });
    await expect(card.locator('img')).toHaveAttribute('src', savedUrl);
    await expect.poll(() => card.locator('img').evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(160);
    await page.getByRole('link', { name: 'Your Profile' }).click();
    await openProfileSection(page, 'About You');
    await expect(profilePhoto.getByRole('button', { name: 'Change photo' })).toBeVisible();
    await profilePhoto.getByRole('button', { name: 'Remove' }).click();
    await expect(profilePhoto.getByText('E', { exact: true })).toBeVisible();
    expect((await page.request.get(`${origin}${savedUrl}`)).status()).toBe(200);
    await save();
    await page.goto(`${origin}/crew`);
    await expect(card.getByText('E', { exact: true })).toBeVisible();
    await expect(card.locator('img')).toHaveCount(0);
    expect((await page.request.get(`${origin}${savedUrl}`)).status()).toBe(404);
  } finally {
    await Promise.all([device.close(), guest.close()]);
  }
});

app('production responses disable caching', async ({ app, request }) => {
  const root = await request.get(`${app.origin}/`);
  expect(root.status()).toBe(200);
  expect(root.headers()['cache-control']).toBe('no-store');
  const html = await root.text();
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)].map(match => match[1]);
  expect(assets.some(path => path.endsWith('.js'))).toBe(true);
  expect(assets.some(path => path.endsWith('.css'))).toBe(true);

  for (const path of ['/index.html', '/admin/developer', ...assets, '/api/health']) {
    const response = await request.get(new URL(path, app.origin).href);
    expect(response.status(), path).toBe(200);
    expect(response.headers()['cache-control'], path).toBe('no-store');
  }
});

app('admins can find account activity by a former display name', async ({ app, page, appBrowser: browser }) => {
  const member = await browser.newPage();
  const login = 'renamed-member';
  const url = `${app.origin}/admin/activity`;
  try {
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(url);
    await expect(page).toHaveURL(`${app.origin}/login?next=%2Fadmin%2Factivity`);
    await signIn(page, username);
    await expect(page).toHaveURL(url);

    await createViewer(page, member, app.origin, login, 'Former Crew Name');
    const updated = await member.request.patch(`${app.origin}/api/me`, { data: { displayName: 'Current Crew Name' } });
    await expect(updated).toBeOK();
    const { id } = await updated.json();
    await member.goto(url);
    await expect(member.getByRole('heading', { name: 'Admin access required' })).toBeVisible();

    const tabs = page.getByRole('navigation', { name: 'Admin sections' });
    await tabs.getByRole('link', { name: 'Actions', exact: true }).click();
    const row = page.getByRole('listitem').filter({ hasText: `@${login}` });
    await row.locator('summary').click();
    await row.getByRole('button', { name: 'Deactivate', exact: true }).click();
    const dialog = page.getByRole('alertdialog');
    await expectKeyboardDialog(page, dialog, dialog.getByRole('combobox', { name: 'Reason' }));
    await dialog.getByRole('combobox', { name: 'Reason' }).selectOption('abuse');
    await dialog.getByRole('button', { name: 'Deactivate member' }).click();
    await expect(row.getByText('Deactivated', { exact: true })).toBeVisible();

    await tabs.getByRole('link', { name: 'Activity', exact: true }).click();
    const log = page.getByRole('region', { name: 'Activity log' });
    await log.getByRole('searchbox', { name: 'Display name' }).fill('Former Crew Name');
    await log.getByRole('button', { name: 'Search', exact: true }).click();
    const entries = log.getByRole('listitem');
    await expect(entries.getByRole('heading')).toHaveText(['Account deactivated', 'Display name changed', 'Account registered']);
    await expect(entries.nth(0)).toContainText('Abuse');
    await expect(entries.nth(0)).toContainText('Admin account ID');
    await expect(entries.nth(1)).toContainText('Former Crew Name');
    await expect(entries.nth(1)).toContainText('Current Crew Name');
    await expect(entries.nth(2)).toContainText('Former Crew Name');
    await expect(entries.first().locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
    await expect(entries.getByText(String(id), { exact: true })).toHaveCount(3);
    await log.getByRole('searchbox', { name: 'Display name' }).fill('No Such Display Name');
    await log.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(log.getByRole('status')).toHaveText('No activity matches this display name.');
    await expect(entries).toHaveCount(0);
  } finally {
    await member.close();
  }
});

app('Admin Changelog restores a deep link and renders release history for admins only', async ({ app, appBrowser: browser }) => {
  const admin = await browser.newPage();
  const member = await browser.newPage();
  const url = `${app.origin}/admin/changelog`;
  try {
    await admin.setViewportSize({ width: 320, height: 800 });
    await admin.goto(url);
    await expect(admin).toHaveURL(new RegExp('/login\\?next='));
    await signIn(admin, username);
    await expect(admin).toHaveURL(url);
    const tabs = admin.getByRole('navigation', { name: 'Admin sections' });
    const links = tabs.getByRole('link');
    await expect(links).toHaveText(['Invites', 'Actions', 'Users', 'Activity', 'Reports', 'Changelog', 'Developer']);
    const changelogTab = tabs.getByRole('link', { name: 'Changelog' });
    const developerTab = tabs.getByRole('link', { name: 'Developer' });
    async function expectDeveloperTabInView() {
      await expect(developerTab).toBeInViewport();
      await expect.poll(() => developerTab.evaluate(link => {
        const tab = link.getBoundingClientRect();
        const strip = link.parentElement!.getBoundingClientRect();
        return Math.max(strip.left - tab.left, tab.right - strip.right);
      })).toBeLessThanOrEqual(1);
    }
    await expect(changelogTab).toHaveAttribute('aria-current', 'page');
    const rows = await links.evaluateAll(links => links.map(link => link.getBoundingClientRect().top));
    expect(new Set(rows).size).toBe(1);
    expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    await links.first().focus();
    for (let index = 1; index < rows.length; index++) await admin.keyboard.press('Tab');
    await expect(developerTab).toBeFocused();
    await expectDeveloperTabInView();
    const changelog = admin.getByRole('region', { name: 'Changelog' });
    await expect(changelog.getByRole('heading', { level: 3 }).last()).toHaveText('v1.0.0');
    await expect(changelog.getByText('chore: initialize repository', { exact: true })).toBeVisible();
    await expect(changelog.locator('time').first()).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}$/);
    await developerTab.click();
    await changelogTab.click();
    await expect(admin).toHaveURL(url);

    await admin.goto(`${app.origin}/admin/developer`);
    await expect(developerTab).toHaveAttribute('aria-current', 'page');
    await expectDeveloperTabInView();
    await expect(admin.getByRole('main')).toBeFocused();
    expect(await admin.evaluate(() => window.scrollY)).toBe(0);

    await createViewer(admin, member, app.origin, 'changelog-member');
    await member.goto(url);
    await expect(member.getByRole('heading', { name: 'Admin access required' })).toBeVisible();
    await expect(member.getByRole('region', { name: 'Changelog' })).toHaveCount(0);
  } finally {
    await admin.close();
    await member.close();
  }
});

app('changelog links to GitHub when release metadata is available', async ({ app, page }) => {
  const commitSha = '1234567890abcdef1234567890abcdef12345678';
  const release = { date: '2025-01-01', changes: ['Release notes'] };
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.route('**/api/admin/changelog', route => route.fulfill({ json: [
    { ...release, version: '1.0.2', prNumber: 20 },
    { ...release, version: '1.0.1', commitSha },
    { ...release, version: '1.0.0' },
  ] }));
  await page.goto(`${app.origin}/admin/changelog`);

  const entries = page.getByRole('region', { name: 'Changelog' }).getByRole('article');
  const pr = entries.nth(0).getByRole('link', { name: 'PR #20 (opens in a new tab)' });
  const commit = entries.nth(1).getByRole('link', { name: 'Commit 1234567 (opens in a new tab)' });
  const repo = 'https://github.com/octadecimal/virtue-crew';
  await expect(pr).toHaveAttribute('href', `${repo}/pull/20`);
  await expect(commit).toHaveAttribute('href', `${repo}/commit/${commitSha}`);
  for (const link of [pr, commit]) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  }
  await expect(entries.nth(2).getByRole('heading', { name: 'v1.0.0' })).toBeVisible();
  await expect(entries.nth(2).getByRole('link')).toHaveCount(0);
});

app('a newer release waits for unsaved edits and open dialogs, then refreshes the current URL on confirmation', async ({ app, page }) => {
  const current = version.slice(1).replace(/-pr\.\d+$/, '');
  test.skip(current.endsWith('-dev'), 'Requires a release-stamped build');
  const nextMajor = Number(current.split('.')[0]) + 1;
  const releases = [`${nextMajor}.10.0`, `${nextMajor}.2.0`, current, '0.9.9'].map((version, index) => ({
    version, date: '2026-11-30', changes: [`Release notes ${index + 1}`],
  }));
  let changelog = releases.slice(-1);
  await page.route('**/api/changelog', route => route.fulfill({ json: changelog }));
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const url = `${app.origin}/profile?from=update#about`;
  const update = page.getByRole('dialog', { name: 'A new version is available' });
  const initialCheck = page.waitForResponse('**/api/changelog', { timeout: 5_000 });
  await page.goto(url);
  await initialCheck;
  await expect(update).toBeHidden();

  const refreshCheck = async () => {
    const response = page.waitForResponse('**/api/changelog');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await response;
  };
  changelog = releases.slice(2);
  await refreshCheck();
  await expect(update).toBeHidden();
  const draft = page.getByRole('textbox', { name: 'About Me' });
  await draft.fill('Unsaved update check');
  await page.getByRole('link', { name: 'Back to Profile' }).click();
  const question = page.getByRole('alertdialog', { name: 'You have unsaved changes' });
  await expect(question).toBeVisible();
  changelog = releases;
  await refreshCheck();
  await expect(update).toBeHidden();
  await question.getByRole('button', { name: 'Close' }).click();
  await expect(update).toBeHidden();
  await expect(draft).toHaveValue('Unsaved update check');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(update.getByRole('heading', { level: 3 })).toHaveText([`v${nextMajor}.10.0`, `v${nextMajor}.2.0`]);
  await expect(update.getByText('Release notes 1')).toBeVisible();
  await expect(update.getByText('Release notes 2')).toBeVisible();
  await expect(page).toHaveURL(url);
  await expect(draft).toHaveValue('Unsaved update check');

  changelog = releases.slice(2);
  const navigation = page.waitForEvent('framenavigated', frame => frame === page.mainFrame());
  await update.getByRole('button', { name: 'OK, refresh' }).click();
  await navigation;
  await expect(page).toHaveURL(url);
  await expect(draft).toHaveValue('Unsaved update check');
});

app('member reminders and release updates wait for each other', async ({ app, page }) => {
  const current = version.slice(1).replace(/-pr\.\d+$/, '');
  test.skip(current.endsWith('-dev'), 'Requires a release-stamped build');
  const nextMajor = Number(current.split('.')[0]) + 1;
  let newest = `${nextMajor}.0.0`;
  await page.route('**/api/changelog', route => route.fulfill({
    json: [{ version: newest, date: '2026-11-30', changes: ['Release details'] }],
  }));
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const { id } = await (await page.request.get(`${app.origin}/api/me`)).json();
  const update = page.getByRole('dialog', { name: 'A new version is available' });
  const reminder = page.getByRole('dialog', { name: 'Review your schedule' });
  await page.goto(`${app.origin}/crew`);
  await expect(update).toBeVisible();
  await expect(await page.request.post(`${app.origin}/api/admin/members/${id}/reminders`, { data: { kind: 'schedule' } })).toBeOK();

  const checked = page.waitForResponse('**/api/me/reminders', { timeout: 5000 });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect(await (await checked).json()).toMatchObject({ reminder: { kind: 'schedule' } });
  await expect(reminder).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(reminder).toBeVisible();

  newest = `${nextMajor}.1.0`;
  const release = page.waitForResponse('**/api/changelog', { timeout: 5000 });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await release;
  await reminder.getByRole('button', { name: 'Close reminder' }).click({ timeout: 5000 });
  await expect(reminder).toBeHidden();
  await expect(update.getByRole('heading', { name: `v${newest}` })).toBeVisible();
});

app('development builds can read newer release notes without prompting to refresh', async ({ app, page }) => {
  test.skip(!version.endsWith('-dev'), 'Requires a development build');
  await page.route('**/api/changelog', route => route.fulfill({
    json: [{ version: '9.10.0', date: '2026-11-30', changes: ['A newer backend release'] }],
  }));
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/profile`);
  await page.getByRole('button', { name: /^What’s New/ }).click();
  const history = page.getByRole('dialog', { name: 'Changelog', exact: true });
  await expect(history.getByText('A newer backend release')).toBeVisible();
  await history.getByRole('button', { name: 'Close changelog' }).click();
  await expect(page.getByRole('dialog', { name: 'A new version is available' })).toBeHidden();
});

app('release checks resume on visibility and poll while an availability draft is open', async ({ app, page }) => {
  const current = version.slice(1).replace(/-pr\.\d+$/, '');
  test.skip(current.endsWith('-dev'), 'Requires a release-stamped build');
  const [major, minor] = current.split('.').map(Number);
  const next = `${major}.${minor + 1}.0`;
  let newest = current;
  let checks = 0;
  await page.route('**/api/changelog', route => {
    checks++;
    return route.fulfill({ json: [{ version: newest, date: '2026-11-30', changes: ['Release details'] }] });
  });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.clock.install();
  const initialCheck = page.waitForResponse('**/api/changelog');
  await page.goto(`${app.origin}/free-time`);
  await initialCheck;
  await page.getByRole('button', { name: 'Add a Date and Time' }).click();
  const update = page.getByRole('dialog', { name: 'A new version is available' });
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.clock.fastForward(3 * 60_000);
  expect(checks).toBe(1);

  const visibilityCheck = page.waitForResponse('**/api/changelog');
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'visibilityState');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await visibilityCheck;
  await expect(update).toBeHidden();

  newest = next;
  const intervalCheck = page.waitForResponse('**/api/changelog');
  await page.clock.fastForward(3 * 60_000);
  await intervalCheck;
  await expect(update).toBeHidden();
  await page.getByRole('button', { name: 'Remove window 1' }).click();
  await expect(update.getByRole('heading', { name: `v${next}` })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(update).toBeHidden();
  await expect(page).toHaveURL(`${app.origin}/free-time`);
});

app('signed-in members can read and dismiss the changelog from Profile on desktop and mobile', async ({ app, appBrowser: browser, page }) => {
  const admin = await browser.newPage();
  const url = `${app.origin}/profile`;
  const trigger = page.getByRole('button', { name: /^What’s New/ });
  await page.goto(url);
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(trigger).toHaveCount(0);
  try {
    await admin.goto(`${app.origin}/login`);
    await signIn(admin, username);
    await expect(admin.getByRole('link', { name: 'Virtue Crew' })).toBeVisible();
    await createViewer(admin, page, app.origin, 'header-release-reader');
    await admin.addStyleTag({ content: '.topbar .brand, .topbar .primary-nav a { letter-spacing: 2.4px; }' });
    for (const width of [561, 760, 1023, 1024, 1280]) {
      await admin.setViewportSize({ width, height: 425 });
      const nav = admin.getByRole('navigation', { name: 'Main navigation' });
      const rows = await nav.getByRole('link').evaluateAll(links => links.map(link => link.getBoundingClientRect().top));
      expect(new Set(rows).size, `Navigation at ${width}px`).toBe(width < 1024 ? 1 : 5);
      const lastLink = nav.getByRole('link', { name: 'Free Time' });
      const navBox = await boundingBox(nav);
      const avatar = await boundingBox(admin.getByRole('banner').getByRole('link', { name: 'Your Profile' }));
      expect(avatar.x + avatar.width).toBeLessThanOrEqual(width);
      expect(navBox.y >= avatar.y + avatar.height || avatar.y >= navBox.y + navBox.height,
        `Navigation and avatar overlap at ${width}px`).toBe(true);
      await nav.getByRole('link').first().focus();
      await lastLink.focus();
      await expect(lastLink, `Free Time navigation link is clipped at ${width}px`).toBeInViewport({ ratio: 0.99 });
    }
  } finally {
    await admin.close();
  }
  await page.goto(url);
  const logo = page.getByRole('link', { name: 'Virtue Crew', exact: true });
  await expect(trigger).toHaveAccessibleName(`What’s New ${version}`);

  const dialog = page.getByRole('dialog', { name: 'Changelog' });
  const heading = dialog.getByRole('heading', { name: 'Changelog', exact: true });
  const close = dialog.getByRole('button', { name: 'Close changelog' });
  const history = dialog.getByRole('region', { name: 'Release history' });
  const releases = history.getByRole('heading', { level: 3 });
  const response = await page.request.get(`${app.origin}/api/changelog`);
  await expect(response).toBeOK();
  const entries: { version: string; changes: string[] }[] = await response.json();
  const subjects = history.getByRole('listitem');
  for (const { width, height } of [
    { width: 320, height: 320 },
    { width: 760, height: 640 },
    { width: 1280, height: 320 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize({ width, height });
    await trigger.press('Enter');
    await expect(dialog).toBeVisible();
    await expect(close).toBeFocused();
    await expect(close).toHaveCSS('display', 'grid');
    await expect(releases.first()).toBeInViewport();
    const bounds = await boundingBox(dialog);
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
    if (width >= 760) {
      expect(bounds.width).toBeCloseTo(width * 0.88, 0);
      expect(bounds.height).toBeCloseTo(height * 0.86, 0);
      expect(bounds.x + bounds.width / 2).toBeCloseTo(width / 2, 0);
      expect(bounds.y + bounds.height / 2).toBeCloseTo(height / 2, 0);
    }
    await expect(releases.last()).toHaveText('v1.0.0');
    const versions = await releases.allTextContents();
    expect(versions.length).toBeGreaterThan(10);
    expect(versions).toEqual([...versions].sort((a, b) => b.localeCompare(a, 'en', { numeric: true })));
    expect(versions).toEqual(entries.map(({ version }) => `v${version}`));
    const changesByRelease = await history.getByRole('list').evaluateAll(lists =>
      lists.map(list => Array.from(list.querySelectorAll('li'), item => item.textContent)));
    expect(changesByRelease).toEqual(entries.map(({ changes }) => [...changes].reverse()));
    await expect(history.locator('time').first()).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}$/);
    await logo.evaluate(link => link.focus());
    await expect(close).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(history).toBeFocused();
    await page.keyboard.press('End');
    await expect(subjects.last()).toBeInViewport();
    await expect(heading).toBeInViewport();
    await expect(close).toBeInViewport();
    await expect(releases.first()).not.toBeInViewport();
    if (width === 320) await page.keyboard.press('Escape');
    else await close.click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    await expect(page).toHaveURL(url);
  }
  await trigger.click();
  await close.evaluate(button => {
    const versionButton = document.querySelector<HTMLButtonElement>('button.profile-row[aria-haspopup="dialog"]');
    const closed = new Promise(resolve => button.closest('dialog')!.addEventListener('close', resolve, { once: true }));
    (button as HTMLButtonElement).click();
    versionButton!.click();
    return closed;
  });
  await expect(releases.first()).toBeInViewport();
  await close.click();
  await logo.click();
  await expect(page).toHaveURL(`${app.origin}/`);
});

app('an admin creates a user directly from Developer', async ({ app, appBrowser: browser }) => {
  const admin = await browser.newPage();
  const user = await browser.newPage();
  try {
    await admin.goto(`${app.origin}/admin/developer`);
    await expect(admin.getByText('Ask a crew admin for an invitation or a password reset link.', { exact: true }))
      .toHaveCSS('text-align', 'center');
    const loginVersion = admin.getByText(version, { exact: true });
    await expect(loginVersion).toBeVisible();
    await expect(loginVersion).toHaveCSS('text-align', 'center');
    await expect(loginVersion).toHaveCSS('font-size', '12px');
    await expect(loginVersion).toHaveCSS('line-height', '20px');
    await expect(loginVersion).toHaveCSS('color', 'rgb(128, 128, 128)');
    await signIn(admin, username);
    await expect(admin.getByRole('banner').getByRole('link', { name: 'Your Profile' })).toBeVisible();
    await admin.setViewportSize({ width: 1280, height: 720 });
    const crewLink = admin.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Crew', exact: true });
    const main = admin.getByRole('main');
    await expect(admin.getByRole('banner')).not.toContainText(version);
    await expect(main.getByText(version, { exact: true })).toHaveCount(0);
    await crewLink.click();
    await expect(main.getByRole('button', { name: 'Everyone · 1', exact: true })).toBeVisible();
    await admin.goBack();
    const section = admin.getByRole('region', { name: 'Users' });
    const newName = section.getByLabel('Display name');
    await expect(newName).toHaveAttribute('required', '');
    await newName.fill('  Direct Member  ');
    await section.getByLabel('Username').fill('direct-user');
    await section.getByLabel('Password').fill('direct-test-password');
    await section.getByRole('button', { name: 'Create user' }).click();
    await expect(admin.locator('.save-toast').getByRole('status')).toHaveText('Created user direct-user.');
    await expect(newName).toBeEmpty();
    await expect(section.getByLabel('Username')).toBeEmpty();
    await expect(section.getByLabel('Password')).toBeEmpty();
    await crewLink.click();
    await expect(main.getByRole('button', { name: 'Everyone · 2', exact: true })).toBeVisible();
    await expect(main.getByRole('link', { name: 'Direct Member', exact: true })).toBeVisible();
    await expect(main.getByText('direct-user', { exact: true })).toHaveCount(0);
    await admin.goBack();
    await admin.setViewportSize({ width: 320, height: 800 });
    const tabs = admin.getByRole('navigation', { name: 'Admin sections' });
    for (const name of ['Invites', 'Actions', 'Users', 'Developer']) await expect(tabs.getByRole('link', { name })).toBeVisible();
    await tabs.getByRole('link', { name: 'Users' }).click();
    const table = admin.getByRole('table');
    const newUser = table.getByRole('row').filter({ hasText: 'direct-user' });
    await expect(table.getByRole('columnheader', { name: 'Last active' })).toBeVisible();
    await expect(newUser).toContainText('No activity recorded');
    await expect(newUser).toContainText('Member');
    await expect(table.getByRole('row').filter({ hasText: username })).toContainText('Admin');
    await expect(admin).toHaveURL(`${app.origin}/admin/users`);
    await expect(main.getByText(version, { exact: true })).toHaveCount(0);
    await tabs.getByRole('link', { name: 'Developer' }).click();
    await expect(admin).toHaveURL(`${app.origin}/admin/developer`);
    const signInUser = () => signIn(user, 'direct-user', 'direct-test-password');
    const resetUser = async () => {
      const member = admin.getByRole('listitem').filter({ hasText: '@direct-user' });
      await member.locator('summary').click();
      const link = admin.getByLabel('New password reset link');
      const previous = await link.count() ? await link.inputValue() : '';
      await member.getByRole('button', { name: 'Reset password' }).click();
      await expect(link).not.toHaveValue(previous);
      await user.goto(await link.inputValue());
      await user.getByLabel('Password').fill('direct-test-password');
      await user.getByRole('button', { name: 'Reset password', exact: true }).click();
    };
    await user.goto(app.origin);
    await signInUser();
    await expect(user.getByRole('heading', { level: 1 })).toHaveAccessibleDescription('Step 1 of 8');
    const next = user.getByRole('button', { name: 'Continue', exact: true });
    await next.click();
    await next.click();
    await expect(user.getByLabel('Display name')).toHaveValue('Direct Member');
    await next.click();
    await expect(user.getByRole('heading', { level: 1 })).toHaveAccessibleDescription('Step 4 of 8');
    await user.goto(app.origin);
    await expect(user.getByRole('heading', { level: 1 })).toHaveAccessibleDescription('Step 4 of 8');
    const weeklySchedule = user.getByRole('region', { name: 'Every Week' });
    const addWeekly = weeklySchedule.getByRole('button', { name: 'Add Another Time' });
    await weeklySchedule.getByRole('button', { name: 'Add a Weekly Time', exact: true }).click();
    const morning = weeklySchedule.getByRole('group', { name: 'Weekly window 1' });
    await morning.getByRole('checkbox', { name: 'Tuesday' }).check();
    await morning.getByLabel('From').fill('09:00');
    await morning.getByLabel('Until').fill('10:00');
    await addWeekly.click();
    const evening = weeklySchedule.getByRole('group', { name: 'Weekly window 2' });
    await evening.getByRole('checkbox', { name: 'Tuesday' }).check();
    await evening.getByLabel('From').fill('18:00');
    await evening.getByLabel('Until').fill('19:00');
    const singleDay = user.getByRole('region', { name: 'Just One Day' });
    const addDate = singleDay.getByRole('button', { name: 'Add a Date and Time' });
    const [firstDate, secondDate] = [3, 7].map(days => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10));
    await addDate.click();
    const firstWindow = singleDay.getByRole('group', { name: 'Window 1', exact: true });
    await firstWindow.getByLabel('Date', { exact: true }).fill(firstDate);
    await firstWindow.getByLabel('From', { exact: true }).fill('13:00');
    const overnight = singleDay.getByText('An earlier end time continues into the next day.', { exact: true });
    const endDate = singleDay.getByLabel('End date', { exact: true });
    await expect(overnight).toHaveCount(0);
    await firstWindow.getByLabel('Until', { exact: true }).fill('12:00');
    await expect(overnight).toBeVisible();
    await expect(endDate).toBeVisible();
    await firstWindow.getByLabel('Until', { exact: true }).fill('14:00');
    await expect(overnight).toHaveCount(0);
    await expect(endDate).toHaveCount(0);
    await addDate.click();
    const secondWindow = singleDay.getByRole('group', { name: 'Window 2', exact: true });
    await secondWindow.getByLabel('Date', { exact: true }).fill(secondDate);
    await secondWindow.getByLabel('From', { exact: true }).fill('18:00');
    await secondWindow.getByLabel('Until', { exact: true }).fill('19:00');
    await next.click();
    await expect(user.getByRole('heading', { level: 1 })).toHaveAccessibleDescription('Step 5 of 8');
    const freeTime: { weekly: unknown; windows: { start: string; end: string }[] } = await (await user.request.get(`${app.origin}/api/me/availability`)).json();
    expect(freeTime.weekly).toEqual([
      { days: [2], start: '09:00', end: '10:00', exceptions: [] },
      { days: [2], start: '18:00', end: '19:00', exceptions: [] },
    ]);
    const pacific = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'America/Los_Angeles', dateStyle: 'short', timeStyle: 'short',
    });
    expect(freeTime.windows.map(({ start, end }) => [pacific.format(new Date(start)), pacific.format(new Date(end))])).toEqual([
      [firstDate + ' 13:00', firstDate + ' 14:00'],
      [secondDate + ' 18:00', secondDate + ' 19:00'],
    ]);
    await user.getByRole('button', { name: 'Skip for Now', exact: true }).click();
    await expect(user.getByRole('combobox', { name: 'Who can see my phone number?', exact: true })).toHaveValue('onlyMe');
    await expect(user.getByRole('combobox', { name: 'Who can see my email?', exact: true })).toHaveValue('onlyMe');
    await expect(user.getByRole('switch', { name: 'Show when I’m available to call' })).not.toBeChecked();
    await user.getByRole('button', { name: 'Skip for Now', exact: true }).click();
    await next.click();
    await user.getByRole('button', { name: 'Finish Setup', exact: true }).click();
    await expect(user).toHaveURL(`${app.origin}/`);

    await user.getByRole('link', { name: 'Your Profile' }).click();
    await user.getByRole('button', { name: 'Sign Out', exact: true }).click();
    await expect(user).toHaveURL(`${app.origin}/login`);
    await signInUser();
    await expect(user.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
    await tabs.getByRole('link', { name: 'Actions' }).click();
    await resetUser();
    await expect(user.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
    await tabs.getByRole('link', { name: 'Users' }).click();
    await expect(admin.getByRole('row').filter({ hasText: 'direct-user' })).toContainText(/P[DS]T/);
  } finally {
    await admin.close();
    await user.close();
  }
});

app('admin Users pins display names while single-line rows scroll within the page', async ({ app, page }) => {
  const { origin } = app;
  const longUsername = 'W'.repeat(32);
  const displayName = 'A display name that stays on one line even in a narrow Users table';
  const membersUrl = `${origin}/api/admin/members`;
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${origin}/login`);
  await signIn(page, username);
  await expect(page.getByRole('link', { name: 'Virtue Crew' })).toBeVisible();
  const created = await page.request.post(membersUrl, { data: { username: longUsername, displayName, password } });
  await expect(created).toBeOK();
  type TableMember = { id: number; username: string };
  const members: TableMember[] = await (await page.request.get(membersUrl)).json();
  const inactive = members.find(member => member.username === longUsername);
  assert.ok(inactive);
  await expect(await page.request.patch(`${membersUrl}/${inactive.id}`, { data: { active: false } })).toBeOK();
  await expect(await page.request.put(`${origin}/api/me/availability`, {
    data: { windows: [], weekly: [{ days: [1], start: '09:00', end: '12:00', exceptions: [] }] },
  })).toBeOK();
  await page.route(membersUrl, async route => {
    const response = await route.fetch();
    const members: TableMember[] = await response.json();
    const deactivated = members.find(member => member.username === longUsername);
    assert.ok(deactivated);
    await route.fulfill({ json: [...members.map(member => ({
      ...member, hasSobrietyDate: member.id === deactivated.id, hasPhone: member.id === deactivated.id, hasEmail: member.id === deactivated.id,
      lastActiveAt: member.id === deactivated.id ? '2026-02-02T12:00:00Z' : '2026-10-02T12:00:00Z',
      pushDeviceCount: member.id === deactivated.id ? 10 : 2,
      notificationCategories: member.id === deactivated.id ? ['checkin'] : [],
    })), ...Array.from({ length: 30 }, (_, index) => ({
      ...deactivated, hasSobrietyDate: true, hasPhone: true, hasEmail: true,
      lastActiveAt: null, pushDeviceCount: 0,
      id: 10_000 + index, username: `scroll-test-${index}`, displayName: `scroll-test-${index}`,
    }))] });
  });

  await page.goto(`${origin}/admin/users`);
  const table = page.getByRole('table');
  const headers = table.getByRole('columnheader');
  await expect(headers).toHaveText([
    'Display name', 'Username', 'Last active', 'Role', 'Deactivated', 'TOS', 'Push devices', 'Schedule set',
    'Sobriety date', 'Phone number', 'Email', 'DMs', 'Crew chat', 'Announce.', 'Mentions', 'Reactions', 'Invites', 'Time votes', 'Updates', 'RSVPs', 'Reminders', 'Check-ins',
  ]);
  const rowNames = table.getByRole('rowheader');
  await expect(rowNames.first()).toHaveText(username);
  await expect(table.locator('th[aria-sort]')).toHaveCount(0);
  await expect(headers.getByRole('button')).toHaveCount(22);
  expect(await headers.evaluateAll(elements => elements.slice(11).map(element => element.getAttribute('title')))).toEqual([
    'Direct messages', 'Crew chat', 'Announcements', 'Chat mentions', 'Chat reactions', 'Meetup invitations',
    'Meetup times to vote on', 'Confirmed meetup updates', 'RSVPs for meetups I organize', 'Starting-soon reminders',
    'Daily check-in reminders',
  ]);
  async function expectNotificationWidths() {
    const metrics = await table.evaluate((element: HTMLTableElement) => {
      const header = [...element.tHead!.rows[0].cells];
      const row = [...element.tBodies[0].rows[0].cells];
      const notifications = [...header.slice(11), ...row.slice(11)];
      return {
        widths: notifications.map(cell => cell.offsetWidth),
        renderedWidths: notifications.map(cell => cell.getBoundingClientRect().width),
        headerFont: Number.parseFloat(getComputedStyle(header[11]).fontSize),
        bodyFont: Number.parseFloat(getComputedStyle(row[11]).fontSize),
      };
    });
    expect(metrics.widths).toEqual(Array(22).fill(112));
    expect(Math.max(...metrics.renderedWidths) - Math.min(...metrics.renderedWidths)).toBeLessThan(0.5);
    expect(metrics.headerFont).toBeLessThan(metrics.bodyFont);
  }
  await expectNotificationWidths();
  const cells = (name: string) => table.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) }).getByRole('cell');
  const deactivatedCell = cells(displayName).nth(3);
  await expect(deactivatedCell).toHaveAccessibleName('Yes');
  await expect(deactivatedCell.locator('svg')).toBeVisible();
  await expect(cells(username).nth(3)).toHaveAccessibleName('No');
  await expect(cells(username).nth(3).locator('svg')).toHaveCount(0);
  const terms = headers.filter({ hasText: 'TOS' });
  await expect(terms).toHaveAttribute('title', 'Accepted current Terms of Service');
  await expect(cells(username).nth(4)).toHaveAccessibleName('Yes');
  await expect(cells(username).nth(4).locator('svg')).toBeVisible();
  await expect(cells(displayName).nth(4)).toHaveAccessibleName('No');
  await expect(cells(displayName).nth(4).locator('svg')).toHaveCount(0);
  await terms.getByRole('button').click();
  await expect(terms).toHaveAttribute('aria-sort', 'ascending');
  await expect(rowNames.last()).toHaveText(username);
  await terms.getByRole('button').click();
  await expect(terms).toHaveAttribute('aria-sort', 'descending');
  await expect(rowNames.first()).toHaveText(username);
  const schedule = (name: string) => cells(name).nth(6);
  await expect(schedule(username)).toHaveAccessibleName('Yes');
  await expect(schedule(username).locator('svg')).toBeVisible();
  for (const index of [7, 8, 9]) {
    await expect(cells(displayName).nth(index)).toHaveAccessibleName('Yes');
    await expect(cells(displayName).nth(index).locator('svg')).toBeVisible();
  }
  async function expectCenteredChecks() {
    for (const cell of [deactivatedCell, schedule(username)]) {
      const bounds = await boundingBox(cell);
      const icon = await boundingBox(cell.locator('svg'));
      expect(Math.abs(icon.x + icon.width / 2 - (bounds.x + bounds.width / 2))).toBeLessThanOrEqual(1);
      expect(Math.abs(icon.y + icon.height / 2 - (bounds.y + bounds.height / 2))).toBeLessThanOrEqual(1);
    }
  }
  await expectCenteredChecks();
  expect((await schedule(username).getByText('Yes', { exact: true }).boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
  await expect(schedule(displayName)).toHaveAccessibleName('No');
  await expect(schedule(displayName).locator('svg')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);

  const scroller = page.getByRole('region', { name: 'Users table' });
  const displayNameHeader = headers.first();
  const headerButtons = headers.getByRole('button');
  await headerButtons.last().focus();
  for (const index of [20, 19, 18]) {
    await page.keyboard.press('Shift+Tab');
    const button = headerButtons.nth(index);
    await expect(button).toBeFocused();
    expect(await button.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(true);
  }
  await scroller.evaluate(element => element.scrollTo(0, 0));
  const rowHeader = table.getByRole('rowheader', { name: displayName });
  for (const cell of [displayNameHeader, rowHeader, headers.nth(1), cells(displayName).first()]) {
    await expect(cell).toHaveCSS('border-right-width', '1px');
    await expect(cell).toHaveCSS('border-right-color', 'rgb(59, 59, 59)');
  }
  await expect(headers.last()).toHaveCSS('border-right-width', '0px');
  await expect(rowHeader).toHaveText(displayName);
  await expect(rowHeader.getByText(displayName)).toHaveAttribute('title', displayName);
  for (const cell of [rowHeader, cells(displayName).first(), headers.last()]) {
    await expect(cell).toHaveCSS('white-space', 'nowrap');
  }
  const pinned = await boundingBox(rowHeader);
  const last = await boundingBox(headers.last());
  await expect(cells(displayName).first()).toHaveText(longUsername);
  expect(pinned.width).toBeLessThan(160);
  await scroller.press('ArrowRight');
  await expect.poll(() => scroller.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
  const scrollerTop = (await boundingBox(scroller)).y;
  const scroll = await scroller.evaluate(element => {
    element.scrollLeft = element.scrollWidth;
    element.scrollTop = element.scrollHeight;
    return { left: element.scrollLeft, top: element.scrollTop };
  });
  expect(scroll.left).toBeGreaterThan(0);
  expect(scroll.top).toBeGreaterThan(0);
  expect((await boundingBox(headers.last())).x).toBeLessThan(last.x);
  expect((await boundingBox(headers.last())).y).toBeCloseTo(scrollerTop);
  expect((await boundingBox(displayNameHeader)).x).toBeCloseTo(pinned.x);
  expect((await boundingBox(displayNameHeader)).y).toBeCloseTo(scrollerTop);
  expect((await boundingBox(table.getByRole('rowheader', { name: 'scroll-test-29' }))).x).toBeCloseTo(pinned.x);

  const mobileNav = page.getByRole('navigation', { name: 'Main navigation' });
  const lastRowHeader = table.getByRole('rowheader', { name: 'scroll-test-29' });
  async function expectMobileTableClear(pagePosition: number) {
    const mobileScroll = await scroller.evaluate((element, pagePosition) => {
      const { scrollHeight, clientHeight } = document.documentElement;
      const requestedPageTop = scrollHeight * pagePosition;
      window.scrollTo(0, requestedPageTop);
      element.scrollLeft = element.scrollWidth;
      element.scrollTop = element.scrollHeight;
      return {
        left: element.scrollLeft, top: element.scrollTop, page: window.scrollY,
        expectedPageTop: Math.min(requestedPageTop, scrollHeight - clientHeight),
      };
    }, pagePosition);
    expect(mobileScroll.left).toBeGreaterThan(0);
    expect(mobileScroll.top).toBeGreaterThan(0);
    expect(mobileScroll.page).toBe(mobileScroll.expectedPageTop);
    const tableBounds = await boundingBox(scroller);
    expect(tableBounds.y + tableBounds.height).toBeLessThanOrEqual((await boundingBox(mobileNav)).y);
    expect(await lastRowHeader.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    })).toBe(true);
  }
  for (const { width, height, pagePositions } of [
    { width: 320, height: 800, pagePositions: [0, 1] },
    { width: 390, height: 844, pagePositions: [0, 1] },
    { width: 375, height: 667, pagePositions: [0, 1] },
    { width: 540, height: 360, pagePositions: [1] },
  ]) {
    await page.setViewportSize({ width, height });
    for (const pagePosition of pagePositions) await expectMobileTableClear(pagePosition);
  }
  await page.setViewportSize({ width: 320, height: 800 });
  const freeTimeLabel = mobileNav.locator('a[href="/free-time"] span');
  const originalLabel = await freeTimeLabel.textContent();
  await freeTimeLabel.evaluate(element => { element.textContent = 'Long Free Time'; });
  const wrappedLabel = await page.addStyleTag({ content: '.mobile-tabbar a[href="/free-time"] span { max-width: 28px; }' });
  expect((await boundingBox(mobileNav)).height).toBeGreaterThan(70);
  await expectMobileTableClear(0);
  await wrappedLabel.evaluate(element => { element.parentNode?.removeChild(element); });
  await freeTimeLabel.evaluate((element, label) => { element.textContent = label; }, originalLabel);

  for (const [width, height] of [[2000, 1157], [1024, 600], [1024, 500]]) {
    await page.setViewportSize({ width, height });
    await expectNotificationWidths();
    await expectCenteredChecks();
    const desktopScroll = await scroller.evaluate(element => {
      element.scrollLeft = element.scrollWidth;
      element.scrollTop = element.scrollHeight;
      window.scrollTo(0, document.documentElement.scrollHeight);
      const { scrollHeight, clientHeight } = document.documentElement;
      return { left: element.scrollLeft, top: element.scrollTop, page: window.scrollY, end: scrollHeight - clientHeight };
    });
    expect(desktopScroll.left).toBeGreaterThan(0);
    expect(desktopScroll.top).toBeGreaterThan(0);
    expect(desktopScroll.page).toBeCloseTo(desktopScroll.end, 0);
    const topbar = await boundingBox(page.getByRole('banner'));
    for (const header of [displayNameHeader, headers.last()]) {
      const bounds = await boundingBox(header);
      expect(bounds.x).toBeGreaterThanOrEqual(topbar.x + topbar.width);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(height);
      expect(await header.evaluate(element => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      })).toBe(true);
    }
  }

  const checkIns = headers.last();
  await checkIns.getByRole('button', { name: 'Check-ins' }).click();
  await expect(checkIns).toHaveAttribute('aria-sort', 'ascending');
  await expect(rowNames.last()).toHaveText(displayName);

  await page.setViewportSize({ width: 2000, height: 1157 });
  await scroller.evaluate(element => element.scrollTo(0, 0));
  await displayNameHeader.getByRole('button').click();
  await expect(displayNameHeader).toHaveAttribute('aria-sort', 'ascending');
  await expect(checkIns).not.toHaveAttribute('aria-sort');
  await expect(rowNames.first()).toHaveText(displayName);
  await page.keyboard.press('Space');
  await expect(displayNameHeader).toHaveAttribute('aria-sort', 'descending');
  await expect(rowNames.last()).toHaveText(displayName);

  const lastActive = headers.filter({ hasText: 'Last active' });
  await lastActive.getByRole('button').click();
  await expect(rowNames.first()).toHaveText(displayName);
  await expect(rowNames.nth(1)).toHaveText(username);
  await expect(rowNames.last()).toHaveText('scroll-test-29');
  await page.keyboard.press('Enter');
  await expect(rowNames.first()).toHaveText(username);
  await expect(rowNames.nth(1)).toHaveText(displayName);
  await expect(rowNames.last()).toHaveText('scroll-test-29');

  await headers.getByRole('button', { name: 'Push devices' }).click();
  await expect(rowNames.last()).toHaveText(displayName);
});

app('an admin can check notification status and queue a test from a member card', async ({ app, page }) => {
  const { origin } = app;
  await page.goto(`${origin}/login`);
  await signIn(page, username);
  await expect(page.getByRole('link', { name: 'Virtue Crew' })).toBeVisible();
  const list = `${origin}/api/admin/members`;
  await expect(await page.request.post(list, { data: {
    username: 'test-target', password, displayName: 'Test Target',
  } })).toBeOK();
  const members: { id: number; username: string }[] = await (await page.request.get(list)).json();
  const target = members.find(member => member.username === 'test-target');
  assert.ok(target);
  let enabled = true;
  await page.route(list, route => route.fulfill({ json: members.map(member => ({
    ...member, notificationsEnabled: member.id === target.id && enabled,
    notificationCategories: member.id === target.id && enabled ? ['direct', 'checkin'] : [],
    pushDeviceCount: member.id === target.id && enabled ? 2 : 0,
  })) }));

  await page.goto(`${origin}/admin/users`);
  const targetCells = page.getByRole('row', { name: /test-target/ }).getByRole('cell');
  await expect(targetCells.nth(5)).toHaveText('2');
  await expect(targetCells.nth(10)).toHaveAccessibleName('Yes');
  const checked = targetCells.nth(10).locator('svg');
  await expect(checked).toBeVisible();
  await expect(checked).toHaveClass(/(?:^|\s)lucide-check(?:\s|$)/);
  await expect(checked).toHaveCSS('color', 'rgb(143, 215, 163)');
  await expect(checked).toHaveAttribute('aria-hidden', 'true');
  await expect(targetCells.nth(10)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(targetCells.nth(11)).toHaveAccessibleName('No');
  await expect(targetCells.nth(11).locator('svg')).toHaveCount(0);
  await expect(targetCells.last()).toHaveAccessibleName('Yes');
  await expect(page.getByText('Gray means yes. Blank means no.', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/Each notification column reflects/)).toHaveCount(0);
  await expect(page.getByRole('row', { name: /e2e-admin/ }).getByRole('cell', { name: 'Yes', exact: true })).toHaveCount(1);

  await page.getByRole('link', { name: 'Actions', exact: true }).click();
  const card = (name: string) => page.getByRole('listitem').filter({ hasText: `@${name}` });
  await card(username).locator('summary').click();
  await card('test-target').locator('summary').click();
  const send = (name: string) => card(name).getByRole('button', { name: 'Test notification' });
  await expect(send(username)).toBeDisabled();
  const targetButton = send('test-target');
  let requests = 0;
  const waitForRelease = Promise.withResolvers<void>();
  await page.route(`${list}/${target.id}/test-notification`, async route => {
    expect(route.request().method()).toBe('POST');
    requests++;
    if (requests === 1) await waitForRelease.promise;
    await route.fulfill({ json: { queued: enabled ? 2 : 0 } });
  });
  await targetButton.click();
  await expect(targetButton).toBeDisabled();
  waitForRelease.resolve();
  const status = card('test-target').getByRole('status').filter({ hasText: /No eligible devices/ });
  await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Test notification for Test Target queued on 2 devices.');
  await expect(targetButton).toBeEnabled();

  enabled = false;
  await targetButton.click();
  await expect(status).toHaveText('No eligible devices for Test Target.');
  await expect(targetButton).toBeDisabled();
  expect(requests).toBe(2);
});

app('a reactivated crew member can sign in with their existing admin access', async ({ app, page, appBrowser: browser }) => {
  const login = 'returning-member';
  const user = await browser.newPage();
  try {
    await page.goto(`${app.origin}/admin/developer`);
    await signIn(page, username);
    const users = page.getByRole('region', { name: 'Users' });
    await users.getByLabel('Display name').fill('Returning Member');
    await users.getByLabel('Username').fill(login);
    await users.getByLabel('Password').fill(password);
    await users.getByRole('button', { name: 'Create user' }).click();
    await expect(page.locator('.save-toast').getByRole('status')).toHaveText(`Created user ${login}.`);
    await page.getByRole('link', { name: 'Actions', exact: true }).click();
    const member = page.getByRole('listitem').filter({ hasText: `@${login}` });
    await member.locator('summary').click();
    const dialog = page.getByRole('alertdialog');
    await member.getByRole('button', { name: 'Make admin' }).click();
    await dialog.getByRole('button', { name: 'Grant admin access' }).click();
    await expect(member.getByText('Admin', { exact: true })).toBeVisible();
    await member.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await dialog.getByRole('button', { name: 'Deactivate member' }).click();
    await expect(member.getByText('Deactivated', { exact: true })).toBeVisible();

    const reactivate = member.getByRole('button', { name: 'Reactivate', exact: true });
    await expect(reactivate).toBeVisible();
    await reactivate.click();
    await expect(dialog.getByText(/admin access/i)).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(member.getByText('Deactivated', { exact: true })).toBeVisible();
    await reactivate.click();
    await dialog.getByRole('button', { name: 'Reactivate member' }).click();
    await expect(page.getByText('Member reactivated.', { exact: true })).toBeVisible();
    await expect(member.getByText('Admin', { exact: true })).toBeVisible();

    await page.getByRole('link', { name: 'Crew', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Everyone · 2', exact: true })).toBeVisible();
    await user.goto(`${app.origin}/admin/actions`);
    await signIn(user, login);
    await expect(user.getByRole('heading', { level: 1 })).toHaveAccessibleDescription('Step 1 of 8');
    await user.getByRole('link', { name: 'Close setup', exact: true }).click();
    await openProfileSection(user, 'Account');
    await user.getByRole('link', { name: 'Resume setup', exact: true }).click();
    await skipOptionalSetup(user);
    await expect(user).toHaveURL(`${app.origin}/`);
  } finally {
    await user.close();
  }
});

app('admin Actions opens from legacy links and lets admins search and filter collapsed member rows', async ({ app, page }) => {
  const origin = await app.configureRoot();
  await signInOperator(page, origin);
  const membersPath = `${origin}/api/admin/members`;
  for (const [username, displayName] of [['harbor-active', 'Sam Harbor'], ['ridge-inactive', 'Pat Ridge']]) {
    await expect(await page.request.post(membersPath, {
      data: { username, password, displayName },
    })).toBeOK();
  }
  const members: { id: number; username: string }[] = await (await page.request.get(membersPath)).json();
  const inactive = members.find(member => member.username === 'ridge-inactive');
  assert.ok(inactive);
  await expect(await page.request.patch(`${membersPath}/${inactive.id}`, { data: { active: false } })).toBeOK();

  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${origin}/admin/members?from=bookmark#content`);
  await expect(page).toHaveURL(`${origin}/admin/actions?from=bookmark#content`);
  const actions = page.getByRole('region', { name: 'Actions' });
  const search = actions.getByRole('searchbox', { name: 'Search members' });
  const row = (username: string) => actions.getByRole('listitem').filter({ hasText: `@${username}` });
  const count = actions.getByRole('status').filter({ hasText: /\d+ of \d+ members/ });
  const active = row('harbor-active');
  const reset = active.getByRole('button', { name: 'Reset password' });
  await expect(count).toHaveText('4 of 4 members');
  await expect(active).toBeVisible();
  await expect(reset).toBeHidden();
  await search.fill('  sAm HaR  ');
  await expect(count).toHaveText('1 of 4 members');
  await expect(active).toBeVisible();
  await active.locator('summary').press('Enter');
  await expect(reset).toBeVisible();
  await expect(active.getByRole('heading')).toHaveText(['Account & access', 'Reminders & notifications', 'Account status']);
  const groups = active.locator('.member-actions');
  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const layout = await groups.evaluateAll(rows => rows.map(row => ({
      ...row.getBoundingClientRect().toJSON(),
      overflow: row.scrollWidth - row.clientWidth,
      controls: Array.from(row.querySelectorAll('button'), button => ({
        ...button.getBoundingClientRect().toJSON(),
        fits: button.scrollWidth <= button.clientWidth,
        icon: Boolean(button.querySelector('svg[aria-hidden="true"]')),
      })),
    })));
    expect(layout.map(group => group.controls.length)).toEqual([3, 4, 2]);
    for (const { controls, left, right, overflow } of layout) {
      expect(controls[0].left).toBeCloseTo(left);
      expect(controls[controls.length - 1].right).toBeCloseTo(right, 1);
      expect(overflow).toBe(0);
      for (const control of controls) {
        expect(control.top).toBeCloseTo(controls[0].top);
        expect(control.width).toBeCloseTo(controls[0].width, 1);
        expect(control.height).toBeCloseTo(controls[0].height);
        expect(control.height).toBeGreaterThanOrEqual(44);
        expect(control.fits).toBe(true);
        expect(control.icon).toBe(true);
      }
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  }
  await active.locator('summary').click();
  await expect(reset).toBeHidden();

  await search.fill('  @RIDGE  ');
  await expect(row('ridge-inactive')).toBeVisible();
  await actions.getByRole('button', { name: 'Active', exact: true }).click();
  await expect(count).toHaveText('0 of 4 members');
  await expect(actions.getByText('No members match your search or filter.')).toBeVisible();
  await actions.getByRole('button', { name: 'Deactivated', exact: true }).click();
  await expect(row('ridge-inactive')).toBeVisible();
  await search.clear();
  await actions.getByRole('button', { name: 'Admins', exact: true }).click();
  await expect(count).toHaveText('2 of 4 members');
  await expect(active).toHaveCount(0);
  const root = row('dylanh');
  await expect(root.getByText('Operator', { exact: true })).toBeVisible();
  await root.locator('summary').click();
  await expect(root.getByText('Account access is managed by the operator.')).toBeVisible();
  await expect(root.getByRole('button', { name: 'Reset password' })).toHaveCount(0);
  await expect(root.getByRole('button', { name: 'Delete account…' })).toHaveCount(0);
  await actions.getByRole('button', { name: 'All', exact: true }).click();
  await expect(count).toHaveText('4 of 4 members');
});

app('only root can permanently delete a member after confirmation', async ({ app, page, appBrowser: browser }) => {
  const origin = await app.configureRoot();
  const ordinary = await browser.newPage();
  const author = await browser.newContext();
  const offlineViewer = await browser.newPage();
  const memberRow = (current: Page) => current.getByRole('listitem').filter({ hasText: '@alexr' });
  const deleteAccount = (row: Locator) => row.getByRole('button', { name: 'Delete account…', exact: true });
  try {
    await ordinary.goto(`${origin}/admin/actions`);
    await signIn(ordinary, username);
    await expect(ordinary.getByRole('heading', { name: 'Actions' })).toBeVisible();
    await expect(await ordinary.request.post(`${origin}/api/admin/members`, {
      data: { username: 'alexr', password, displayName: 'Alex' },
    })).toBeOK();
    await ordinary.reload();
    await expect(memberRow(ordinary)).toBeVisible();
    await memberRow(ordinary).locator('summary').click();
    await expect(deleteAccount(memberRow(ordinary))).toHaveCount(0);
    await expect(await author.request.post(`${origin}/api/auth/login`, { data: { username: 'alexr', password } })).toBeOK();
    await acceptTerms(author, origin);
    const messages = `${origin}/api/chat/crew/messages`;
    await expect(await author.request.post(messages, {
      data: { body: 'Alex’s group message', clientId: 'alex-message' },
    })).toBeOK();
    await expect(await ordinary.request.post(messages, {
      data: { body: 'Another group message', clientId: 'other-message' },
    })).toBeOK();
    await ordinary.goto(`${origin}/chat`);
    const history = ordinary.getByRole('log');
    await expect(history.getByText('Alex’s group message')).toBeVisible();
    await expect(ordinary.getByText('Reconnecting to chat…')).toHaveCount(0);
    const draft = ordinary.getByRole('textbox', { name: 'Message', exact: true });
    await draft.fill('I am still writing');
    await expect(await offlineViewer.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await offlineViewer.goto(`${origin}/chat`);
    const offlineHistory = offlineViewer.getByRole('log');
    await expect(offlineHistory.getByText('Alex’s group message')).toBeVisible();
    await offlineViewer.context().setOffline(true);
    await expect(offlineViewer.getByText('Reconnecting to chat…')).toBeVisible();

    await page.goto(`${origin}/admin/actions`);
    await signIn(page, 'dylanh');
    const alex = memberRow(page);
    const self = page.getByRole('listitem').filter({ hasText: '@dylanh' });
    await self.locator('summary').click();
    await expect(deleteAccount(self)).toHaveCount(0);
    await alex.locator('summary').click();
    await alex.getByRole('button', { name: 'Reset password' }).click();
    await expect(page.getByRole('region', { name: 'New password reset' })).toBeVisible();
    await expect(page.getByText('Password reset link generated.', { exact: true })).toBeVisible();
    const historyHeading = page.getByRole('heading', { name: 'Password reset link #1' });
    await expect(historyHeading).toBeHidden();
    await page.locator('summary').filter({ hasText: 'All password reset links' }).click();
    await expect(historyHeading).toBeVisible();

    await deleteAccount(alex).click();
    const dialog = page.getByRole('alertdialog', { name: 'Permanently delete @alexr?' });
    await expect(dialog.getByText('Meetups Alex organized will also be deleted', { exact: false })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(alex).toBeVisible();
    await expect(deleteAccount(alex)).toBeFocused();

    await alex.getByRole('button', { name: 'Deactivate', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Deactivate member' }).click();
    await expect(alex.getByText('Deactivated', { exact: true })).toBeVisible();
    await deleteAccount(alex).click();
    await dialog.getByRole('button', { name: 'Permanently delete account' }).click();
    await expect(page.getByText('Member account permanently deleted.')).toBeVisible();
    await expect(alex).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'New password reset' })).toHaveCount(0);
    await expect(page.getByText('Password reset link generated.')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Password reset link #1' })).toHaveCount(0);
    await expect(history.getByText('Alex’s group message')).toHaveCount(0);
    await expect(history.getByText('Another group message')).toBeVisible();
    await expect(draft).toHaveText('I am still writing');
    await offlineViewer.context().setOffline(false);
    await expect(offlineViewer.getByText('Reconnecting to chat…')).toHaveCount(0);
    await expect(offlineHistory.getByText('Another group message')).toBeVisible();
    await expect(offlineHistory.getByText('Alex’s group message')).toHaveCount(0);
    await page.getByRole('link', { name: 'Crew', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Everyone · 2', exact: true })).toBeVisible();
    await expect(page.getByText('Alex', { exact: true })).toHaveCount(0);
  } finally {
    await Promise.all([ordinary.close(), author.close(), offlineViewer.close()]);
  }
});

app('developer reset is restricted to the configured operator', async ({ app, appBrowser: browser }) => {
  const ordinary = await browser.newPage();
  await ordinary.goto(`${app.origin}/admin/developer`);
  await signIn(ordinary, username);
  await expect(ordinary.getByRole('button', { name: 'Reset database' })).toBeDisabled();
  await expect(ordinary.getByRole('button', { name: 'Load Crew demo' })).toHaveCount(0);
  await expect(ordinary.getByRole('button', { name: 'Remove seeded data' })).toHaveCount(0);
  await expect(ordinary.getByText(/Only the Operator can manage the database/)).toBeVisible();
  await ordinary.close();
  const origin = await app.configureRoot();
  const page = await browser.newPage();
  await page.goto(`${origin}/admin/developer`);
  await signIn(page, 'dylanh');
  await page.getByRole('button', { name: 'Reset database' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByText(/permanently deletes all crew data and sessions/i)).toBeVisible();
  await dialog.getByLabel('Your current password').fill('incorrect-password');
  await dialog.getByRole('button', { name: 'Reset database' }).click();
  await expect(dialog.getByText('Current password is incorrect.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await page.getByRole('button', { name: 'Reset database' }).click();
  await expect(dialog.getByText('Current password is incorrect.')).toBeHidden();
  await expect(dialog.getByLabel('Your current password')).toBeEmpty();
  await dialog.getByLabel('Your current password').fill(password);
  await dialog.getByRole('button', { name: 'Reset database' }).click();
  await expect(page).toHaveURL(/\/login\?next=/);
  await signIn(page, 'dylanh');
  await expect(page).toHaveURL(`${origin}/admin/developer`);
  await expect(page.getByRole('heading', { name: 'Database' })).toBeVisible();

  const demoPassword = 'private-e2e-demo-password';
  await page.getByRole('button', { name: 'Load Crew demo' }).click();
  const currentField = dialog.getByLabel('Your current password');
  const demoField = dialog.getByLabel('Demo password', { exact: true });
  const loadDemo = dialog.getByRole('button', { name: 'Load Crew demo' });
  await expect(currentField).toHaveAttribute('type', 'password');
  await expect(demoField).toHaveAttribute('type', 'password');
  await currentField.fill(password);
  await demoField.fill(password);
  const showDemo = dialog.getByRole('button', { name: 'Show demo password', exact: true });
  await expect(showDemo).toBeVisible();
  await showDemo.press('Space');
  await expect(demoField).toHaveAttribute('type', 'text');
  await expect(demoField).toHaveValue(password);
  await expect(currentField).toHaveAttribute('type', 'password');
  await dialog.getByRole('button', { name: 'Hide demo password', exact: true }).click();
  await expect(demoField).toHaveAttribute('type', 'password');
  await expect(demoField).toHaveValue(password);
  await expect(dialog.getByText(/choose a demo password different/i)).toBeHidden();
  await loadDemo.click();
  await expect(dialog.getByText(/choose a demo password different/i)).toBeVisible();
  await demoField.fill(demoPassword);
  const [reset] = await Promise.all([
    page.waitForResponse(response => response.url() === `${origin}/api/admin/database/reset` &&
      response.request().method() === 'POST'),
    loadDemo.click(),
  ]);
  expect(reset.status()).toBe(204);
  await expect(page).toHaveURL(`${origin}/login`);
  await signIn(page, 'demo02', demoPassword);
  await expect(page.getByRole('heading', { name: 'Home', exact: true })).toBeVisible();
  await expect(await page.request.patch(`${origin}/api/me`, {
    headers: { Origin: origin }, data: { displayName: 'Retained profile' },
  })).toBeOK();
  await page.close();

  const cleanup = await browser.newPage();
  await cleanup.goto(`${origin}/admin/developer`);
  await signIn(cleanup, 'dylanh');
  const removeSeededData = cleanup.getByRole('button', { name: 'Remove seeded data' });
  const cleanupDialog = cleanup.getByRole('alertdialog');
  await removeSeededData.click();
  await cleanupDialog.getByLabel('Your current password').fill('incorrect-password');
  await cleanupDialog.getByRole('button', { name: 'Remove seeded data' }).click();
  await expect(cleanupDialog.getByText('Current password is incorrect.')).toBeVisible();
  await cleanupDialog.getByRole('button', { name: 'Cancel' }).click();
  await removeSeededData.click();
  await expect(cleanupDialog.getByLabel('Your current password')).toBeEmpty();
  await cleanupDialog.getByLabel('Your current password').fill(password);
  await cleanupDialog.getByRole('button', { name: 'Remove seeded data' }).click();
  await expect(cleanupDialog).toBeHidden();
  await expect(cleanup.getByRole('status').filter({ hasText: 'Removed 19 members and 5 meetups' })).toBeVisible();
  await expect(cleanup.getByText('Kept @demo02 to preserve profile edits.')).toBeVisible();
  await expect(cleanup.getByText(/need a password reset/)).toBeVisible();
  await expect(cleanup).toHaveURL(`${origin}/admin/developer`);
  await cleanup.close();
});

app('an admin can name an invite recipient and copy an invitation with or without the message', async ({ app, page, context }) => {
  const recipient = 'Maya Chen';
  const message = 'You’re invited to join Virtue Crew! It’s a private, invite-only group for those of us in recovery who are at Virtue now or have spent time there.\n\nIt’s a place to stay in touch, plan get-togethers, and keep showing up for each other. We’d love to have you!';
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.origin });
  const readClipboard = () => page.evaluate(async () => (await navigator.clipboard.readText()).replace(/\r\n/g, '\n'));
  await page.goto(`${app.origin}/admin/invites`);
  await signIn(page, username);
  const name = page.getByRole('textbox', { name: 'Recipient name' });
  const generate = page.getByRole('button', { name: 'Generate invite' });
  const invitation = page.getByRole('region', { name: 'New invitation' });
  await expect(name).toHaveAttribute('required', '');
  await name.fill('   ');
  await generate.click();
  await expect(page.getByText('No invitations yet.')).toBeVisible();
  expect(await name.evaluate(input => (input as HTMLInputElement).validity.valid)).toBe(false);
  await name.fill(`  ${recipient}  `);
  await generate.click();

  const includeMessage = invitation.getByRole('checkbox', { name: 'Include invitation message' });
  const preview = invitation.getByRole('textbox');
  await expect(includeMessage).toBeChecked();
  const url = (await preview.inputValue()).split('\n').at(-1);
  assert.ok(url);
  expect(new URL(url).origin).toBe(app.origin);
  expect(new URL(url).pathname).toMatch(/^\/join\/[^/]+$/);
  const fullInvite = `Hey, ${recipient}!\n\n${message}\n\n${url}`;
  await expect(preview).toHaveValue(fullInvite);
  const toast = page.locator('.save-toast').getByRole('status');
  await invitation.getByRole('button', { name: 'Copy invitation' }).click();
  await expect(toast).toHaveText('Invitation copied.');
  await expect.poll(readClipboard).toBe(fullInvite);

  await includeMessage.uncheck();
  await expect(preview).toHaveValue(url);
  await invitation.getByRole('button', { name: 'Copy link' }).click();
  await expect(toast).toHaveText('Link copied.');
  await expect.poll(readClipboard).toBe(url);

  await includeMessage.check();
  await expect(preview).toHaveValue(fullInvite);
  await page.reload();
  const historyEntry = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: /^Invitation #/ }) });
  await expect(historyEntry.getByText(recipient, { exact: true })).toBeVisible();
});

async function expectMeetupToolsLayout(card: Locator, stacked: boolean) {
  const calendar = card.getByRole('group', { name: 'Calendar', exact: true });
  const share = card.getByRole('group', { name: 'Share', exact: true });
  const actions = [
    calendar.getByRole('link', { name: 'Add to Google Calendar' }),
    calendar.getByRole('link', { name: 'Download for Apple Calendar' }),
    share.getByRole('button', { name: 'Share to Chat' }),
    share.getByRole('button', { name: 'Copy link' }),
  ];
  for (const action of actions) {
    await expect(action).toBeVisible();
    await expect(action.locator('svg[aria-hidden="true"]')).toBeVisible();
    expect(await action.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    const centerOffset = await action.evaluate(element => {
      const content = document.createRange();
      content.selectNodeContents(element);
      const { left, right } = content.getBoundingClientRect();
      const button = element.getBoundingClientRect();
      return (left + right - button.left - button.right) / 2;
    });
    expect(Math.abs(centerOffset), 'The icon and label are centered together').toBeLessThan(1);
  }
  const [google, apple, chat, copy] = await Promise.all(actions.map(boundingBox));
  for (const box of [google, apple, chat, copy]) expect(box.height).toBeGreaterThanOrEqual(44);
  expect(chat.y).toBeCloseTo(google.y, 0);
  expect(chat.x).toBeGreaterThan(google.x + google.width);
  for (const [first, second] of [[google, apple], [chat, copy]]) {
    if (stacked) {
      expect(second.x).toBeCloseTo(first.x, 0);
      expect(second.y).toBeGreaterThan(first.y + first.height);
    } else {
      expect(second.y).toBeCloseTo(first.y, 0);
      expect(second.x).toBeGreaterThan(first.x + first.width);
    }
  }
  expect(await card.page().evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

app('mobile meetup rows show the saved RSVP and open details to reply', async ({ app, page, appBrowser }) => {
  const viewer = await appBrowser.newPage({ viewport: { width: 320, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const api = `${app.origin}/api`;
    await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
    await createViewer(page, viewer, app.origin, 'no-free-time', 'No Free Time');
    const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const start = `${date}T20:00:00.000Z`;
    const title = 'Open to the crew for a long afternoon together';
    await expect(await page.request.put(`${api}/me/availability`, {
      data: { weekly: [], windows: [{ start, end: `${date}T22:00:00.000Z` }] },
    })).toBeOK();
    const created = await page.request.post(`${api}/meetups`, {
      data: { title, startDate: date, endDate: date, durationMinutes: 60, start },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    await viewer.goto(`${app.origin}/meetups`);
    const link = viewer.getByRole('link', { name: new RegExp(title) });
    const row = viewer.getByRole('listitem').filter({ has: link });
    const chip = link.locator('.meetup-chip');
    await expect(row).toBeVisible();
    await expect(chip).toHaveText('Reply needed');
    await expect(row.getByRole('button')).toHaveCount(0);
    await viewer.getByRole('button', { name: 'Reply Needed 1' }).click();
    await expect(row.getByText('No saved availability')).toBeVisible();
    await expect(row.getByRole('button')).toHaveCount(3);
    await viewer.getByRole('button', { name: 'All', exact: true }).click();
    const rowBox = await boundingBox(row);
    const linkBox = await boundingBox(link);
    expect(rowBox.width - linkBox.width).toBeLessThanOrEqual(32);
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(320);

    await link.click();
    await expect(viewer.getByText(`In Person · 1 hour · organized by ${username}`)).toBeVisible();
    const replyGroup = viewer.getByRole('group', { name: 'Can you make it?' });
    const card = viewer.getByRole('region').filter({ has: replyGroup });
    await expect(card).toHaveCSS('border-top-color', 'rgb(59, 59, 59)');
    const cardBox = await boundingBox(card);
    const responsesBox = await boundingBox(viewer.getByRole('region', { name: 'Who’s Coming' }));
    const freeTime = viewer.getByRole('main').getByRole('link', { name: 'Free Time', exact: true });
    const freeTimeBox = await boundingBox(freeTime);
    expect(freeTimeBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
    expect(freeTimeBox.y + freeTimeBox.height).toBeLessThanOrEqual(responsesBox.y);
    expect(freeTimeBox.height).toBeGreaterThanOrEqual(44);
    // Without a reply, sharing waits in the ⋯ menu.
    await expect(card.getByRole('button', { name: 'Share to Chat' })).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Calendar', exact: true })).toHaveCount(0);
    const more = viewer.getByRole('button', { name: 'More actions' });
    await more.click();
    const shareToChat = viewer.getByRole('button', { name: 'Share to Chat' });
    await expect(shareToChat).toBeVisible();
    expect((await boundingBox(shareToChat)).height).toBeGreaterThanOrEqual(44);
    await expect(shareToChat.locator('svg[aria-hidden="true"]')).toBeVisible();
    await shareToChat.click();
    const dialog = viewer.getByRole('dialog', { name: 'Share to Chat' });
    await expect(dialog.getByRole('combobox', { name: 'Conversation' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(more).toBeFocused();
    await more.click();
    const copy = viewer.getByRole('button', { name: 'Copy Link' });
    await expect(copy.locator('svg[aria-hidden="true"]')).toBeVisible();
    await viewer.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.origin });
    await copy.click();
    const toast = viewer.locator('.save-toast');
    await expect(toast).toContainText('Meetup link copied.');
    expect(await viewer.evaluate(() => navigator.clipboard.readText())).toBe(`${app.origin}/meetups/${id}`);
    await toast.getByRole('button', { name: 'Dismiss notification' }).click();
    await viewer.evaluate(() => {
      navigator.clipboard.writeText = async () => { throw new DOMException('Permission denied', 'NotAllowedError'); };
    });
    await more.click();
    await copy.click();
    await expect(viewer.getByText(/Copy the URL from your browser’s address bar/)).toBeVisible();
    await viewer.keyboard.press('Escape');
    await expect(more).toBeFocused();
    const groupBox = await boundingBox(replyGroup);
    let previousRight = groupBox.x;
    let buttonWidth: number | undefined;
    const replies = ['Yes', 'Maybe', 'No'];
    const neutralBackground = 'rgb(28, 28, 28)';
    const neutralText = 'rgb(240, 240, 240)';
    for (const label of replies) {
      const button = replyGroup.getByRole('button', { name: label, exact: true });
      await expect(button.getByText(label, { exact: true })).toBeVisible();
      await expect(button.locator('svg')).toBeVisible();
      await expect(button).toHaveCSS('background-color', neutralBackground);
      await expect(button).toHaveCSS('color', neutralText);
      const box = await boundingBox(button);
      if (buttonWidth === undefined) expect(box.x).toBeCloseTo(groupBox.x, 1);
      buttonWidth ??= box.width;
      expect(box.width).toBeCloseTo(buttonWidth, 1);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeCloseTo(groupBox.y, 1);
      expect(box.x).toBeGreaterThanOrEqual(previousRight);
      expect(await button.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
      previousRight = box.x + box.width;
    }
    expect(previousRight).toBeCloseTo(groupBox.x + groupBox.width, 1);
    await viewer.getByRole('link', { name: '← Meetups', exact: true }).click();

    for (const label of replies) {
      await link.click();
      const reply = viewer.getByRole('button', { name: label, exact: true });
      await expect(reply).toHaveAttribute('aria-pressed', 'false');
      await reply.click();
      await expect(reply).toHaveAttribute('aria-pressed', 'true');
      await expect(reply).toHaveCSS('background-color', label === 'Yes' ? 'rgb(143, 215, 163)'
        : label === 'Maybe' ? 'rgb(246, 202, 122)' : 'rgb(255, 171, 159)');
      await expect(reply).toHaveCSS('color', 'rgb(16, 16, 16)');
      const unselected = replyGroup.getByRole('button', { pressed: false });
      await expect(unselected).toHaveCount(2);
      for (const button of await unselected.all()) {
        await expect(button).toHaveCSS('background-color', neutralBackground);
        await expect(button).toHaveCSS('color', neutralText);
      }
      await viewer.getByRole('link', { name: '← Meetups', exact: true }).click();
      await expect(chip).toHaveText(label === 'Yes' ? 'Going' : label === 'Maybe' ? 'Maybe' : 'Can’t make it');
      await expect(row.getByRole('button')).toHaveCount(0);
    }
    await link.click();
    await expect(viewer.getByText('No saved availability')).toBeVisible();
    await expect(viewer.getByRole('link', { name: 'Duplicate meetup' })).toHaveCount(0);
    const source = new URL(viewer.url()).pathname.split('/').pop();
    const no = viewer.getByRole('button', { name: 'No', exact: true });
    await expect(no).toHaveAttribute('aria-pressed', 'true');
    const size = await controlSize(no);
    const releaseReply = Promise.withResolvers<void>();
    await viewer.route(`${api}/meetups/${id}/rsvp`, async route => {
      await releaseReply.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await no.press('Space');
      await expect(no.locator('.pending-spinner')).toBeVisible();
      await expect(no).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
      await expect(replyGroup.getByRole('button', { name: 'Yes' })).toBeDisabled();
      expect(await controlSize(no)).toEqual(size);
    } finally {
      releaseReply.resolve();
    }
    await expect(no).toHaveAttribute('aria-pressed', 'false');
    for (const button of await replyGroup.getByRole('button').all()) {
      await expect(button).toHaveCSS('background-color', neutralBackground);
      await expect(button).toHaveCSS('color', neutralText);
    }
    await viewer.getByRole('link', { name: '← Meetups', exact: true }).click();
    await expect(row).toBeVisible();
    await expect(chip).toHaveText('Reply needed');
    await viewer.goto(`${app.origin}/meetups/new?duplicate=${source}`);
    await expect(viewer.getByRole('alert')).toContainText('Only the organizer or an administrator can duplicate this meetup');
    await viewer.goto(`${app.origin}/meetups/new?duplicate=${source}&again=1`);
    await expect(viewer.getByRole('alert')).toContainText('Only the organizer or an administrator can duplicate this meetup');

    await expect(await page.request.post(`${api}/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
    await viewer.goto(`${app.origin}/meetups/${id}`);
    // The viewer's last reply was taken back, so Calendar is in the menu too.
    await openMeetupMenu(viewer);
    await expect(viewer.getByRole('link', { name: 'Add to Google Calendar' })).toBeVisible();
    await viewer.keyboard.press('Escape');
    await replyGroup.getByRole('button', { name: 'Yes' }).click();
    const calendarButton = card.getByRole('button', { name: 'Calendar', exact: true });
    await calendarButton.click();
    const dateHeading = await boundingBox(card.getByRole('heading', { level: 2 }));
    expect(dateHeading.y).toBeLessThan((await boundingBox(replyGroup)).y);
    expect((await boundingBox(replyGroup)).y).toBeLessThan((await boundingBox(calendarButton)).y);
    const google = card.getByRole('link', { name: 'Add to Google Calendar' });
    const apple = card.getByRole('link', { name: 'Download for Apple Calendar' });
    for (const control of [calendarButton, google, apple, card.getByRole('button', { name: 'Share to Chat' })]) {
      await expect(control.locator('svg[aria-hidden="true"]')).toBeVisible();
      expect((await boundingBox(control)).height).toBeGreaterThanOrEqual(44);
    }
    await expect(google).toHaveText('Google');
    await expect(apple).toHaveText('Apple / .ics');
    await expect(google).toHaveAttribute('href', /^https:\/\/calendar\.google\.com\/calendar\/render\?/);
    const file = viewer.waitForEvent('download');
    await apple.click();
    const download = await file;
    expect(download.suggestedFilename()).toBe('meetup.ics');
    expect(await readFile(await download.path(), 'utf8')).toContain(`SUMMARY:${title}`);
    const organizerUrl = `${app.origin}/meetups/${id}`;
    await page.goto(organizerUrl);
    const organizer = page.getByRole('main');
    await expect(organizer.getByRole('button', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(organizer.getByRole('button', { name: 'Share to Chat' })).toHaveCount(1);
    await expect(organizer.getByRole('group', { name: 'Can you make it?' }).getByRole('button', { name: 'Yes' }))
      .toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Reschedule meetup' })).toBeVisible();

    app.completeMeetup(id);
    await viewer.reload();
    await expect(viewer.getByRole('heading', { name: title })).toBeVisible();
    await expect(replyGroup).toHaveCount(0);
    await expect(viewer.getByRole('button', { name: 'Calendar', exact: true })).toBeVisible();
    await expect(viewer.getByText(/· Completed/)).toBeVisible();
  } finally {
    await viewer.close();
  }
});

// One in-person meetup with no place, seen by its organizer and by an invitee.
async function meetupPagePair(app: AppFixture, page: Page, viewer: Page, options: Record<string, unknown> = {}) {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await createViewer(page, viewer, app.origin, 'page-invitee', 'Page Invitee');
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const created = await page.request.post(`${api}/meetups`, {
    data: { title: 'Plain plan', startDate: date, endDate: date, durationMinutes: 60, ...options },
  });
  await expect(created).toBeOK();
  const { id }: { id: number } = await created.json();
  return { api, date, id, path: `${app.origin}/meetups/${id}` };
}

app('a meetup page answers when and where through no time, a proposal, a No, confirmation, and completion', async ({ app, page, appBrowser }) => {
  const viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const { api, date, id, path } = await meetupPagePair(app, page, viewer);
  const nowhere = (tab: Page) => tab.getByText('Place to be decided', { exact: true });
  const card = (tab: Page) => tab.getByRole('region', { name: 'When and Where' });
  await page.goto(path);
  await viewer.goto(path);

  // No time yet.
  await expect(viewer.getByText(`In Person · 1 hour · organized by ${username}`)).toBeVisible();
  await expect(card(viewer)).toContainText(`Time to come from ${username}`);
  await expect(nowhere(viewer)).toBeVisible();
  await expect(card(viewer)).toContainText(`${username} hasn’t added one yet`);
  const help = viewer.getByRole('region', { name: 'Help Find a Time' });
  await expect(help).toContainText(`${username} sees how many people can come, not your hours.`);
  await expect(help.getByRole('link', { name: 'Add My Free Time' })).toHaveAttribute('href', '/free-time');
  await expect(viewer.getByRole('group', { name: 'Can you make it?' })).toHaveCount(0);
  await expect(viewer.getByRole('heading', { name: 'Who’s Coming' })).toHaveCount(0);
  await expect(card(viewer).getByRole('button', { name: 'Share to Chat' })).toHaveCount(0);
  await expect(card(page)).toContainText('Time to come');
  await expect(nowhere(page)).toBeVisible();
  await expect(card(page)).toContainText('You haven’t added one yet');
  await expect(card(page).getByRole('button', { name: 'Share to Chat' })).toBeVisible();
  await expect(card(page).getByRole('button', { name: 'Calendar', exact: true })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Time together, found' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Help Find a Time' })).toHaveCount(0);

  // The organizer's time chooser fits a phone with text at 200%.
  await page.setViewportSize({ width: 320, height: 700 });
  // A wide font, as on Linux and Android, leaves the fields the least room.
  const large = await page.addStyleTag({ content: 'html { font-size: 200% !important; } * { font-family: Verdana, "DejaVu Sans" !important; }' });
  await expect(page.getByRole('region', { name: 'Time together, found' }).getByLabel('Start time')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await large.evaluate(style => (style as HTMLStyleElement).remove());
  await page.setViewportSize({ width: 1280, height: 720 });

  // The invitee saves free time on that date.
  await expect(await viewer.request.put(`${api}/me/availability`, {
    data: { weekly: [], windows: [{ start: `${date}T20:00:00.000Z`, end: `${date}T22:00:00.000Z` }] },
  })).toBeOK();
  await viewer.reload();
  await expect(viewer.getByRole('region', { name: 'Your Free Time Is Counted' })).toBeVisible();

  // A time is proposed while both pages are open.
  const counted = viewer.getByRole('region', { name: 'Your Free Time Is Counted' });
  await counted.getByRole('link', { name: 'Free Time', exact: true }).focus();
  await expect(await page.request.post(`${api}/meetups/${id}/proposal`, { data: {
    start: `${date}T20:00:00.000Z`, startDate: date, endDate: date, durationMinutes: 60, proposalVersion: 0, acknowledgeAvailability: true,
  } })).toBeOK();
  await expect(card(viewer)).toContainText('proposed');
  await expect(counted).toHaveCount(0);
  await expect(viewer.getByRole('heading', { level: 1, name: 'Plain plan' })).toBeFocused();
  await expect(card(page)).toContainText('proposed');
  await expect(nowhere(viewer)).toBeVisible();
  await expect(nowhere(page)).toBeVisible();
  const coming = (tab: Page) => tab.getByRole('region', { name: 'Who’s Coming' });
  await expect(coming(viewer).getByRole('heading', { level: 3 })).toHaveText([/^Going · 1$/]);
  await expect(coming(viewer)).not.toContainText('replied');
  await expect(coming(page)).toContainText('1 member hasn’t replied.');
  await expect(page.getByRole('button', { name: 'Confirm this time' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Propose another time' })).toBeVisible();

  // A No is confirmed in words, and keeps Calendar and Share in the menu.
  const reply = (name: string) => viewer.getByRole('button', { name, exact: true });
  await reply('No').click();
  await expect(card(viewer).getByRole('status').filter({ hasText: 'You can’t make it. The crew can see your reply.' })).toBeVisible();
  await expect(card(viewer).getByRole('button', { name: 'Share to Chat' })).toHaveCount(0);
  await expect(coming(viewer).getByRole('heading', { level: 3 })).toHaveText([/^Going · 1$/, /^Can’t Make It · 1$/]);
  await expect(coming(page)).toContainText('Everyone has replied.');

  // Calendar and Share move without taking focus from the pressed reply.
  await reply('Maybe').focus();
  await reply('Maybe').press('Enter');
  await expect(card(viewer).getByRole('button', { name: 'Share to Chat' })).toBeVisible();
  await expect(reply('Maybe')).toBeFocused();
  await reply('No').press('Enter');
  await expect(card(viewer).getByRole('button', { name: 'Share to Chat' })).toHaveCount(0);
  await expect(reply('No')).toBeFocused();

  // A hidden name is said so.
  await expect(await viewer.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
  await viewer.reload();
  await reply('Yes').click();
  await expect(card(viewer)).toContainText('You’re going. You appear as “Crew member” in response lists.');
  await expect(coming(viewer)).toContainText('Crew member');

  // Confirmed while open.
  await reply('Yes').focus();
  await expect(await page.request.post(`${api}/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await expect(card(viewer)).not.toContainText('proposed');
  await expect(card(page)).not.toContainText('proposed');
  await expect(reply('Yes')).toBeFocused();
  await expect(card(viewer).getByRole('button', { name: 'Calendar', exact: true })).toBeVisible();
  await expect(card(page).getByRole('button', { name: 'Calendar', exact: true })).toBeVisible();
  await expect(nowhere(viewer)).toBeVisible();
  await expect(nowhere(page)).toBeVisible();

  // It starts while the invitee is on a reply, which goes away.
  app.setMeetupStart(id, Date.now() + 4_000);
  await viewer.reload();
  await reply('Yes').focus();
  await expect(viewer.getByRole('group', { name: 'Can you make it?' })).toHaveCount(0, { timeout: 15_000 });
  await expect(viewer.getByRole('heading', { level: 1, name: 'Plain plan' })).toBeFocused();

  app.completeMeetup(id);
  await viewer.reload();
  await page.reload();
  for (const tab of [viewer, page]) {
    await expect(card(tab)).toContainText('Completed');
    await expect(nowhere(tab)).toBeVisible();
    await expect(tab.getByRole('link', { name: 'Meet Again' })).toBeVisible();
  }
});

app('a virtual meetup page says Online and offers Join only while the call can be joined', async ({ app, page, appBrowser }) => {
  const viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const { api, id, path } = await meetupPagePair(app, page, viewer, {
    meetupType: 'virtual', start: `${date}T20:00:00.000Z`, acknowledgeAvailability: true,
  });
  // Confirming needs a video call service, which this server has none of, so both pages are sent the confirmed time.
  const tabs = [viewer, page];
  for (const tab of tabs) {
    await tab.route(`${api}/meetups/${id}`, async route => {
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), confirmedStart: `${date}T20:00:00.000Z` } });
    });
    await tab.clock.install({ time: new Date(`${date}T12:00:00.000Z`) });
    await tab.goto(path);
    const card = tab.getByRole('region', { name: 'When and Where' });
    await expect(card.getByText('Online', { exact: true })).toBeVisible();
    await expect(card).not.toContainText('proposed');
    await expect(card).toContainText('The call opens 15 minutes before the meetup and closes one hour after it ends.');
    await expect(tab.getByText('Place to be decided')).toHaveCount(0);
    await expect(tab.getByRole('button', { name: 'Join video call' })).toHaveCount(0);
  }
  // The pages stay open while the call opens at 19:45 and closes at 22:00.
  for (const tab of tabs) {
    const join = tab.getByRole('button', { name: 'Join video call' });
    await tab.clock.fastForward('07:50:00');
    await expect(join).toBeEnabled();
    await tab.clock.fastForward('02:05:00');
    await expect(join).toBeEnabled();
    await tab.clock.fastForward('10:00');
    await expect(join).toHaveCount(0);
    await expect(tab.getByRole('region', { name: 'When and Where' })).toContainText('The video call has ended.');
  }
});

app('a series date uses the same page layout before and after it has replies', async ({ app, page, appBrowser }) => {
  const viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const { api, id } = await meetupPagePair(app, page, viewer, {
    start: `${date}T20:00:00.000Z`, startDate: date, endDate: date, acknowledgeAvailability: true,
    recurrence: { key: 'page-series', frequency: 'weekly', endDate: null, acknowledgeDst: true },
  });
  const { seriesId }: { seriesId: number } = await (await page.request.get(`${api}/meetups/${id}`)).json();
  for (const tab of [viewer, page]) {
    await tab.goto(`${app.origin}/meetups?series=${seriesId}&date=1`);
    const detail = tab.getByRole('region', { name: 'Plain plan' });
    await expect(detail).toContainText(`In Person · 1 hour · organized by ${username}`);
    await expect(detail).toContainText('proposed');
    await expect(detail.getByText('Place to be decided', { exact: true })).toBeVisible();
    await expect(detail.getByRole('heading', { level: 3 })).toHaveText(['Plain plan']);
    const inside = detail.getByRole('heading', { level: 4 });
    await expect(inside).toHaveCount(2);
    await expect(inside.last()).toHaveText('Can you make it?');
    for (const width of [390, 1280]) {
      await tab.setViewportSize({ width, height: 844 });
      const sizes = await inside.evaluateAll(headings => headings.map(heading => getComputedStyle(heading).fontSize));
      expect(new Set(sizes).size).toBe(1);
    }
  }
  await viewer.getByRole('region', { name: 'Plain plan' }).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(viewer.getByRole('button', { name: 'Yes', exact: true }).first()).toHaveAttribute('aria-pressed', 'true');
  const [, second] = await (async () => {
    const rows: { id: number; seriesOrdinal: number }[] = await (await page.request.get(`${api}/meetups?series=${seriesId}`)).json();
    return rows.sort((a, b) => a.seriesOrdinal - b.seriesOrdinal);
  })();
  for (const tab of [viewer, page]) {
    await tab.goto(`${app.origin}/meetups/${second.id}`);
    await expect(tab.getByRole('region', { name: 'When and Where' })).toContainText('proposed');
    await expect(tab.getByText('Place to be decided', { exact: true })).toBeVisible();
    await expect(tab.getByRole('region', { name: 'Who’s Coming' })).toContainText('Page Invitee');
    await expect(tab.getByRole('link', { name: 'View series dates' })).toBeVisible();
  }
});

app('the meetup menu and reply buttons work at 320px and with text at 200%', async ({ app, page, appBrowser }) => {
  const viewer = await appBrowser.newPage({ viewport: { width: 320, height: 700 }, isMobile: true, hasTouch: true });
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const { api, id, path } = await meetupPagePair(app, page, viewer, {
    start: `${date}T20:00:00.000Z`, acknowledgeAvailability: true,
  });
  await expect(await page.request.post(`${api}/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await viewer.goto(path);

  // Every label sits on one line inside its button.
  const labelsFit = () => viewer.getByRole('group', { name: 'Can you make it?' }).getByRole('button').evaluateAll(buttons =>
    buttons.map(button => {
      const text = [...button.childNodes].find(node => node.nodeType === Node.TEXT_NODE && node.textContent?.trim())!;
      const range = document.createRange();
      range.selectNodeContents(text);
      const lines = range.getClientRects();
      const box = button.getBoundingClientRect();
      return lines.length === 1 && lines[0].left >= box.left && lines[0].right <= box.right;
    }));
  const noSideScroll = () => viewer.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
  await expect(viewer.getByRole('group', { name: 'Can you make it?' }).getByRole('button')).toHaveCount(3);
  expect(await labelsFit()).toEqual([true, true, true]);
  expect(await noSideScroll()).toBe(true);

  const more = viewer.getByRole('button', { name: 'More actions' });
  const share = viewer.getByRole('button', { name: 'Share to Chat' });
  async function insideScreen() {
    for (const item of [share, viewer.getByRole('button', { name: 'Copy Link' }), viewer.getByRole('link', { name: 'Add to Google Calendar' })]) {
      const box = await boundingBox(item);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(320);
    }
  }
  await more.focus();
  await more.press('Enter');
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await insideScreen();
  await viewer.keyboard.press('Tab');
  await expect(viewer.getByRole('button', { name: 'Copy Link' })).toBeFocused();
  await viewer.keyboard.press('Escape');
  await expect(share).toHaveCount(0);
  await expect(more).toBeFocused();
  await more.tap();
  await viewer.touchscreen.tap(20, 600);
  await expect(share).toHaveCount(0);
  await expect(more).toBeFocused();

  // A reply from elsewhere moves Share out of an open menu without losing focus.
  await more.press('Enter');
  await share.focus();
  await expect(await viewer.request.post(`${api}/meetups/${id}/rsvp`, { data: { proposalVersion: 1, answer: 'yes' } })).toBeOK();
  await expect(viewer.getByRole('region', { name: 'When and Where' }).getByRole('button', { name: 'Share to Chat' })).toBeVisible();
  await expect(more).toBeFocused();
  await viewer.keyboard.press('Escape');

  // An open dialog stays through a change.
  await viewer.getByRole('button', { name: 'Share to Chat' }).click();
  const dialog = viewer.getByRole('dialog', { name: 'Share to Chat' });
  await expect(dialog).toBeVisible();
  await expect(await page.request.patch(`${api}/meetups/${id}`, { data: { meetingSpot: 'North door' } })).toBeOK();
  await expect(viewer.getByRole('region', { name: 'When and Where' })).toContainText('North door');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  // A Copy Link error goes when focus tabs out of the menu.
  await viewer.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: () => Promise.reject(new Error('Copying is blocked')) } }));
  await more.click();
  await viewer.getByRole('button', { name: 'Copy Link' }).click();
  const copyError = viewer.locator('.meetup-menu').getByText('Could not copy the link', { exact: false });
  await expect(copyError).toBeVisible();
  await more.focus();
  await viewer.keyboard.press('Shift+Tab');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await more.click();
  await expect(copyError).toHaveCount(0);
  await viewer.keyboard.press('Escape');

  // A long name with no spaces wraps under the title.
  await expect(await page.request.patch(`${api}/me`, { data: { displayName: 'Maximiliana'.repeat(7) } })).toBeOK();
  await viewer.reload();
  await expect(viewer.getByText(/organized by Maximiliana/)).toBeVisible();
  expect(await noSideScroll()).toBe(true);

  await viewer.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  expect(await labelsFit()).toEqual([true, true, true]);
  expect(await noSideScroll()).toBe(true);
  const size = (name: string | RegExp, level: number) => viewer.getByRole('heading', { name, level })
    .evaluate(heading => parseFloat(getComputedStyle(heading).fontSize));
  expect(await size('Who’s Coming', 2)).toBe(await size(/^[A-Z][a-z]+day, /, 2));
  expect(await size('Who’s Coming', 2)).toBeGreaterThanOrEqual(await size('Can you make it?', 3));
  // After a Yes, Calendar and Share are buttons, and the menu keeps Copy Link.
  await more.click();
  const copyBox = await boundingBox(viewer.getByRole('button', { name: 'Copy Link' }));
  expect(copyBox.x).toBeGreaterThanOrEqual(0);
  expect(copyBox.x + copyBox.width).toBeLessThanOrEqual(320);
});

app('duplicating a meetup opens a fresh editable draft and requires a date', async ({ app, page }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const newDate = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);
  const start = `${date}T20:00:00.000Z`;
  const newStart = `${newDate}T20:00:00.000Z`;
  const title = 'Weekend coffee';
  await expect(await page.request.put(`${api}/me/availability`, {
    data: { weekly: [], windows: [{ start, end: `${date}T22:00:00.000Z` },
      { start: newStart, end: `${newDate}T21:15:00.000Z` }] },
  })).toBeOK();
  const created = await page.request.post(`${api}/meetups`, {
    data: { title, description: 'Bring a book', welcomeNote: 'Use the side door', meetingSpot: 'Library',
      meetingAddress: '10 Park Avenue', meetupType: 'inPerson',
      startDate: date, endDate: date, durationMinutes: 75, start },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  await expect(await page.request.post(`${api}/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await page.goto(`${app.origin}/meetups/${id}`);
  await openMeetupMenu(page);
  await expect(page.getByRole('link', { name: 'Duplicate meetup' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('link', { name: 'Meet Again' })).toHaveCount(0);
  const reschedule = page.getByRole('button', { name: 'Reschedule meetup' });
  await expect(reschedule).toBeVisible();
  const currentTime = new Date();
  await page.clock.setFixedTime(new Date(Date.parse(start) + 75 * 60_000));
  await page.reload();
  const meetAgain = page.getByRole('link', { name: 'Meet Again', exact: true });
  await expect(meetAgain).toBeVisible();
  await expect(reschedule).toHaveCount(0);
  await openMeetupMenu(page);
  await page.getByRole('button', { name: 'Edit meetup' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Meetup' });
  await expect(edit.getByText(/under Reschedule meetup/)).toHaveCount(0);
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await meetAgain.click();
  await expect(page.getByRole('heading', { name: 'Meet Again', exact: true })).toBeVisible();
  await page.clock.setFixedTime(currentTime);
  await expect(page.getByLabel('What are we doing?', { exact: true })).toHaveValue(title);
  await expect(page.getByLabel('Description', { exact: true })).toHaveValue('Bring a book');
  await expect(page.getByLabel('What to expect / how to find us', { exact: true })).toHaveValue('');
  await expect(page.getByRole('radio', { name: 'In Person' })).toBeChecked();
  await expect(page.getByLabel('Location name', { exact: true })).toHaveValue('Library');
  await expect(page.getByLabel('Location address', { exact: true })).toHaveValue('10 Park Avenue');
  await expect(page.getByRole('radio', { name: 'Other', exact: true })).toBeChecked();
  await expect(page.getByLabel('Duration (minutes)')).toHaveValue('75');
  const draftDate = page.getByLabel('What day?', { exact: true });
  await expect(draftDate).toHaveValue('');
  const nearby = page.getByRole('region', { name: 'Nearby Dates' });
  const times = page.getByRole('region', { name: 'Selected dates' }).getByRole('radio');
  await expect(times).toHaveCount(0);
  await expect(nearby).toHaveCount(0);
  await expect(planButton(page)).toHaveText('Pick a Time to Continue');
  await planButton(page).click();
  await expect(draftDate).toBeFocused();
  expect(await (await page.request.get(`${api}/meetups`)).json()).toHaveLength(1);
  await draftDate.fill(newDate);
  await pickListedTime(page);
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await expect(nearby.getByRole('radio').first()).toBeEnabled();
  await page.getByLabel('What are we doing?', { exact: true }).fill('Another coffee');
  await page.getByLabel('Location name', { exact: true }).fill('  Library  ');
  await page.getByLabel('Location address', { exact: true }).fill('  12 Park Avenue  ');
  const submitted = page.waitForRequest(request => request.url() === `${api}/meetups` && request.method() === 'POST');
  await expect(planButton(page)).toHaveText('Review Meetup');
  await planButton(page).click();
  const review = page.getByRole('region', { name: 'Review Meetup' });
  await expect(review.getByRole('heading')).toBeFocused();
  await review.getByRole('button', { name: 'Propose this time' }).click();
  expect((await submitted).postDataJSON()).toEqual({ title: 'Another coffee', description: 'Bring a book', welcomeNote: null,
    meetingSpot: 'Library', meetingAddress: '12 Park Avenue', meetupType: 'inPerson', startDate: newDate, endDate: newDate,
    durationMinutes: 75, planningTimeZone: pacificZone, start: newStart });
  await expect(page).toHaveURL(`${app.origin}/meetups`);
  await expect(page.getByRole('link', { name: /Another coffee/ })).toBeVisible();
  const meetups = await (await page.request.get(`${api}/meetups`)).json();
  expect(meetups).toHaveLength(2);
  expect(meetups[0]).toMatchObject({ id, title, confirmedStart: start });
  expect(meetups[1]).toMatchObject({ title: 'Another coffee', startDate: newDate, meetingSpot: 'Library', meetingAddress: '12 Park Avenue',
    meetupType: 'inPerson', durationMinutes: 75, proposedStart: newStart, confirmedStart: null, proposalVersion: 1, rsvp: 'yes' });
  await page.goto(`${app.origin}/meetups/new?duplicate=9007199254740992`);
  await expect(page.getByRole('alert')).toContainText('Invalid meetup to duplicate');
  await expect(page.getByRole('group', { name: 'What time?' })).toHaveCount(0);
});

app('activity ideas lead from private interest to a separate meetup RSVP on mobile', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const api = origin + '/api';
  const title = 'Saturday board games';
  await page.setViewportSize({ width: 320, height: 720 });
  await expect(await page.request.post(api + '/auth/login', { data: { username, password } })).toBeOK();
  await using volunteer = await appBrowser.newPage({ viewport: { width: 320, height: 720 } });
  await createViewer(page, volunteer, origin, 'idea-volunteer', 'Game Host');
  await page.goto(origin + '/meetups');
  await page.getByRole('navigation', { name: 'Meetup sections' }).getByRole('link', { name: 'Activity Ideas' }).press('Enter');
  await page.getByRole('link', { name: 'Suggest an Activity' }).press('Enter');
  await page.getByLabel('Activity', { exact: true }).fill(title);
  await page.getByLabel('Description', { exact: true }).fill('Bring a favorite game.');
  await page.getByRole('button', { name: 'Post Idea' }).press('Enter');

  const card = page.getByRole('article', { name: title });
  const interest = card.getByRole('button', { name: 'I’m Interested' });
  await expect(interest).toHaveAttribute('aria-pressed', 'false');
  await expect(card.getByText('0 interested', { exact: true })).toBeVisible();
  await interest.press('Space');
  await expect(interest).toHaveAttribute('aria-pressed', 'true');
  await expect(card.getByText('1 interested', { exact: true })).toBeVisible();
  const close = card.getByRole('button', { name: 'Close Idea' });
  await close.press('Enter');
  const confirmation = page.getByRole('alertdialog', { name: 'Close Idea' });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(close).toBeFocused();
  expect((await boundingBox(card)).x + (await boundingBox(card)).width).toBeLessThanOrEqual(320);

  await volunteer.goto(origin + '/meetups/ideas');
  const volunteerCard = volunteer.getByRole('article', { name: title });
  await expect(volunteerCard.getByRole('button', { name: 'I’m Interested' })).toHaveAttribute('aria-pressed', 'false');
  await volunteerCard.getByRole('button', { name: 'I Can Organize' }).press('Enter');
  await expect(volunteerCard.getByText('Game Host offered to organize.')).toBeVisible();
  const convert = volunteerCard.getByRole('link', { name: 'Create Meetup from Idea' });
  await convert.click();
  await expect(volunteer.getByLabel('What are we doing?', { exact: true })).toHaveValue(title);
  await expect(volunteer.getByLabel('Description', { exact: true })).toHaveValue('Bring a favorite game.');
  await expect(volunteer.getByLabel('What to expect / how to find us')).toHaveValue('');
  await expect(volunteer.getByText(/Members reply to your proposed time separately/)).toBeVisible();
  await volunteer.getByRole('link', { name: /Activity Ideas/ }).click();
  await expect(convert).toBeVisible();
  await convert.click();

  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const start = date + 'T20:00:00.000Z';
  await expect(await volunteer.request.put(api + '/me/availability', {
    data: { windows: [{ start, end: date + 'T21:00:00.000Z' }], weekly: [] },
  })).toBeOK();
  const welcomeNote = 'Look for the game table by the door.';
  await openMoreDetails(volunteer);
  await volunteer.getByLabel('What to expect / how to find us').fill(welcomeNote);
  await volunteer.getByLabel('What day?', { exact: true }).fill(date);
  await pickListedTime(volunteer);
  await planButton(volunteer).click();
  await expect(volunteer).toHaveURL(/\/meetups\/\d+$/);
  await expect(volunteer.getByRole('heading', { name: title })).toBeVisible();

  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card).toHaveCount(0);
  await page.getByRole('link', { name: 'Closed Ideas' }).click();
  await expect(card.getByText('Meetup Created', { exact: true })).toBeVisible();
  await card.getByRole('link', { name: 'View Meetup' }).click();
  await expect(page.getByText(welcomeNote, { exact: true })).toBeVisible();
  const yes = page.getByRole('group', { name: 'Can you make it?' }).getByRole('button', { name: 'Yes', exact: true });
  await expect(yes).toHaveAttribute('aria-pressed', 'false');
  await expect(yes).toBeEnabled();
  await yes.press('Enter');
  await expect(yes).toHaveAttribute('aria-pressed', 'true');
});

app('a crew member can meet again without managing the original meetup', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const endpoint = `${origin}/api/meetups`;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using member = await appBrowser.newPage();
  await createViewer(page, member, origin, 'repeat-guest', 'Repeat Guest');
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const nextDate = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);
  const start = `${date}T20:00:00.000Z`;
  const nextStart = `${nextDate}T20:00:00.000Z`;
  for (const [account, availableStart] of [[page, start], [member, nextStart]] as const) {
    await expect(await account.request.put(`${origin}/api/me/availability`, {
      data: { weekly: [], windows: [{ start: availableStart, end: new Date(Date.parse(availableStart) + 75 * 60_000).toISOString() }] },
    })).toBeOK();
  }
  const original = { title: 'Crew coffee', description: 'Bring a book', meetingSpot: 'Library', meetupType: 'inPerson',
    startDate: date, endDate: date, durationMinutes: 75 };
  const created = await page.request.post(endpoint, { data: { ...original, start } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const detail = `${endpoint}/${id}`;
  await expect(await member.request.post(`${detail}/rsvp`, { data: { answer: 'no', proposalVersion: 1 } })).toBeOK();
  await expect(await page.request.post(`${detail}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  const originalDetails = await (await member.request.get(detail)).json();
  expect(originalDetails).toMatchObject({ ...original, confirmedStart: start, rsvp: 'no', canManage: false });

  const currentTime = new Date();
  await member.clock.setFixedTime(new Date(Date.parse(start) + 75 * 60_000));
  await member.goto(`${origin}/meetups/${id}`);
  await expect(member.getByRole('heading', { name: original.title })).toBeVisible();
  const meetAgain = member.getByRole('link', { name: 'Meet Again', exact: true });
  await expect(meetAgain).toBeVisible();
  await expect(member.getByRole('button', { name: /^(Edit|Delete|Reschedule) meetup$/ })).toHaveCount(0);
  await meetAgain.click();
  await expect(member.getByRole('heading', { name: 'Meet Again', exact: true })).toBeVisible();
  await expect(member.getByLabel('What are we doing?', { exact: true })).toHaveValue(original.title);
  await expect(member.getByLabel('Description', { exact: true })).toHaveValue('Bring a book');
  await expect(member.getByLabel('Location name', { exact: true })).toHaveValue('Library');
  await expect(member.getByRole('radio', { name: 'In Person' })).toBeChecked();
  await expect(member.getByLabel('Duration (minutes)')).toHaveValue('75');
  const draftDate = member.getByLabel('What day?', { exact: true });
  await expect(draftDate).toHaveValue('');

  await member.clock.setFixedTime(currentTime);
  await draftDate.fill(nextDate);
  await pickListedTime(member);
  await planButton(member).click();
  await member.getByRole('region', { name: 'Review Meetup' }).getByRole('button', { name: 'Propose this time' }).click();
  await expect(member).toHaveURL(`${origin}/meetups`);
  const meetups = await (await member.request.get(endpoint)).json();
  expect(meetups).toHaveLength(2);
  const copy = meetups.find((meetup: { id: number }) => meetup.id !== id);
  expect(copy).toMatchObject({ title: original.title, organizerName: 'Repeat Guest', startDate: nextDate, endDate: nextDate,
    proposedStart: nextStart, proposalVersion: 1, confirmedStart: null, rsvp: 'yes' });
  const copyDetails = await (await member.request.get(`${endpoint}/${copy.id}`)).json();
  expect(copyDetails).toMatchObject({ canManage: true, rsvpTally: { canMakeIt: 1, maybe: 0, cantMakeIt: 0, awaitingReply: 1 } });
  expect(await (await member.request.get(detail)).json()).toEqual(originalDetails);
});

app('exact meetup time uses the latest full-duration count and returns to the list after proposing', async ({ app, page }) => {
  const api = app.origin + '/api';
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const title = 'Exact time meetup';
  await page.goto(`${app.origin}/meetups/new`);
  await signIn(page, username);
  const titleField = page.getByLabel('What are we doing?', { exact: true });
  await titleField.fill(title);
  await expect(page.locator('input[type="date"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /Create without a time|choose time later/i })).toHaveCount(0);
  await titleField.press('Enter');
  await expect(page).toHaveURL(`${app.origin}/meetups/new`);
  expect(await (await page.request.get(`${api}/meetups`)).json()).toEqual([]);
  const start = new Date(`${date}T13:00:00-08:00`);
  const offset = new Intl.DateTimeFormat('en-US', { timeZone: pacificZone, timeZoneName: 'longOffset' })
    .formatToParts(start).find(part => part.type === 'timeZoneName')!.value.slice(3);
  await expect(await page.request.put(`${api}/me/availability`, {
    data: { weekly: [], windows: [{ start: new Date(`${date}T13:00:00${offset}`).toISOString(),
      end: new Date(`${date}T15:00:00${offset}`).toISOString() }] },
  })).toBeOK();
  await page.getByLabel('What day?', { exact: true }).fill(date);
  const propose = planButton(page);
  const listed = page.getByRole('region', { name: 'Selected dates' }).getByRole('radio');
  await expect(listed.first()).toBeVisible();
  await expect(propose).toHaveText('Pick a Time to Continue');
  await propose.click();
  await expect(listed.first()).toBeFocused();
  await expect(listed.first()).not.toBeChecked();
  await page.getByRole('radio', { name: 'Pick another time' }).check();
  const time = page.getByLabel('Start time', { exact: true });
  const pending = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  const oldResponseFinished = Promise.withResolvers<void>();
  await page.route('**/api/meetups/time-options', async route => {
    const replacement = route.request().postDataJSON();
    if (replacement.start === new Date(`${date}T13:00:00${offset}`).toISOString()) {
      const response = await route.fetch();
      requested.resolve();
      await pending.promise;
      await route.fulfill({ response }).catch(() => {});
      oldResponseFinished.resolve();
    } else {
      await route.continue();
    }
  });
  try {
    await time.fill('13:00');
    await requested.promise;
    await time.fill('14:30');
    await expect(page.getByText('0 of 1 available for the full 1 hour')).toBeVisible();
  } finally {
    pending.resolve();
  }
  await oldResponseFinished.promise;
  await expect(page.getByText('0 of 1 available for the full 1 hour')).toBeVisible();
  const acknowledgment = page.getByRole('checkbox', { name: 'I’m available for this meetup. Keep my saved free time as is.' });
  await expect(propose).toHaveText(/^Propose .+ 2:30 PM$/);
  await propose.click();
  await expect(acknowledgment).toBeFocused();
  await expect(page).toHaveURL(`${app.origin}/meetups/new`);
  await acknowledgment.check();
  const exactPanel = page.locator('.time-option', { hasText: 'Pick another time' });
  const priorSummary = exactPanel.getByRole('status').filter({ hasText: '0 of 1 available for the full 1 hour' });
  const priorSummaryText = await priorSummary.innerText();
  const priorHeight = (await boundingBox(exactPanel)).height;
  const refreshed = Promise.withResolvers<void>();
  const returned = Promise.withResolvers<void>();
  const releaseRefresh = Promise.withResolvers<void>();
  await page.route('**/api/meetups/time-options', async route => {
    const { start } = route.request().postDataJSON();
    if (start === new Date(`${date}T15:00:00${offset}`).toISOString()) refreshed.resolve();
    else if (start === new Date(`${date}T14:30:00${offset}`).toISOString()) returned.resolve();
    else return route.fallback();
    await releaseRefresh.promise;
    await route.fallback();
  });
  try {
    await time.fill('15:00');
    await refreshed.promise;
    await expect(priorSummary).toHaveText(priorSummaryText, { useInnerText: true });
    await expect(propose).toBeDisabled();
    await expect(acknowledgment).toBeDisabled();
    expect((await boundingBox(exactPanel)).height).toBe(priorHeight);
    await time.fill('14:30');
    await returned.promise;
    await expect(priorSummary).toHaveText(priorSummaryText, { useInnerText: true });
    await expect(propose).toBeDisabled();
    await expect(acknowledgment).toBeDisabled();
    expect((await boundingBox(exactPanel)).height).toBe(priorHeight);
  } finally {
    releaseRefresh.resolve();
  }
  await expect(acknowledgment).toBeEnabled();
  await expect(acknowledgment).not.toBeChecked();
  await expect(propose).toBeEnabled();
  await time.fill('14:00');
  await expect(page.getByText('1 of 1 available for the full 1 hour')).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const button = await boundingBox(propose);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.y + button.height).toBeLessThanOrEqual(844);
  }
  await propose.click();
  await expect(page).toHaveURL(`${app.origin}/meetups`);
  await expect(page.getByText('Meetup proposed. Give everyone a day or two to reply before confirming.')).toBeVisible();
  const row = page.getByRole('listitem').filter({ has: page.getByRole('link', { name: new RegExp(title) }) });
  const awaiting = row.getByText(/· proposed$/);
  await expect(awaiting).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect((await boundingBox(awaiting)).x).toBeCloseTo((await boundingBox(row.getByText(title, { exact: true }))).x, 1);
  }
  await row.getByRole('link').click();
  await expect(page.getByRole('heading', { name: 'Who’s Coming', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm this time' })).toHaveClass(/primary/);
  const saved = await (await page.request.get(`${api}/me/availability`)).json();
  await page.getByRole('button', { name: 'Propose another time' }).click();
  await typeTime(page, '14:30');
  await acknowledgment.check();
  await propose.click();
  await expect(page).toHaveURL(`${app.origin}/meetups`);
  expect(await (await page.request.get(`${api}/me/availability`)).json()).toEqual(saved);
});

app('daily dates materialize for advance replies, date-bound chat shares, and explicit management', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const date = new Date(Date.now() + 3 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: pacificZone });
  const end = new Date(Date.now() + 7 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: pacificZone });
  await page.goto(`${origin}/meetups/new`);
  await signIn(page, username);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Daily coffee');
  await page.getByLabel('What day?', { exact: true }).fill(date);
  await openMoreDetails(page);
  await page.getByLabel('Repeat', { exact: true }).selectOption('daily');
  await page.getByLabel('Ends', { exact: true }).selectOption('date');
  await page.getByLabel('Series end date').fill(end);
  await typeTime(page, '09:00');
  await expect(planButton(page)).toHaveText('Review Dates');
  await planButton(page).click();
  const review = page.getByRole('region', { name: 'Review Daily Dates' });
  await expect(review.getByText(/Every day at 9 AM/)).toBeVisible();
  await expect(review.getByRole('listitem')).toHaveCount(3);
  await expect(review.getByText('5 dates are outside your saved availability.')).toBeVisible();
  await review.getByRole('button', { name: 'Show all 5 dates' }).click();
  await expect(review.getByRole('listitem')).toHaveCount(5);
  await expect(review.getByRole('checkbox')).toHaveCount(1);
  await review.getByRole('checkbox', { name: /clock changes/ }).check();
  await review.getByRole('button', { name: 'Propose daily meetups' }).click();
  await expect(page).toHaveURL(/\/meetups\?series=\d+$/);

  const seriesPage = page.url();
  const materialized = async () => (await (await page.request.get(`${origin}/api/meetups`)).json()) as
    { id: number; rsvp: string | null }[];
  const initial = await materialized();
  expect(initial.map(row => row.rsvp)).toEqual([null]);
  const upcoming = page.getByRole('region', { name: 'Upcoming Dates' });
  const rows = upcoming.getByRole('listitem');
  await expect(rows).toHaveCount(3);
  await upcoming.getByRole('button', { name: 'Show more dates' }).click();
  await expect(rows).toHaveCount(5);
  expect(await materialized()).toEqual(initial);

  const advanceMaybe = rows.nth(1).getByRole('button', { name: 'Maybe', exact: true });
  await expect(advanceMaybe).toHaveAttribute('aria-pressed', 'false');
  await advanceMaybe.click();
  await expect(advanceMaybe).toHaveAttribute('aria-pressed', 'true');
  expect((await materialized()).map(row => row.rsvp)).toEqual([null, 'maybe']);

  await rows.nth(2).getByRole('link', { name: /Daily coffee/ }).click();
  await expect(page).toHaveURL(/&date=2$/);
  await page.getByRole('button', { name: 'Share to Chat', exact: true }).click();
  const share = page.getByRole('dialog', { name: 'Share to Chat' });
  await share.getByRole('button', { name: 'Cancel' }).click();
  expect((await materialized()).map(row => row.rsvp)).toEqual([null, 'maybe']);
  await page.getByRole('button', { name: 'Share to Chat', exact: true }).click();
  const send = share.getByRole('button', { name: 'Share', exact: true });
  const releaseShare = Promise.withResolvers<void>();
  let rejectShare = true;
  await page.route(`${origin}/api/chat/crew/messages`, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    if (rejectShare) {
      rejectShare = false;
      return route.fulfill({ status: 503, json: { message: 'Chat is temporarily unavailable.' } });
    }
    const response = await route.fetch();
    await releaseShare.promise;
    await route.fulfill({ response });
  });
  await send.click();
  await expect(share.getByRole('alert')).toHaveText('Chat is temporarily unavailable.');
  await expect(page).toHaveURL(/&date=2$/);
  await expect(page.getByRole('button', { name: 'Manage this date', exact: true, includeHidden: true })).toHaveCount(0);
  await share.evaluate((dialog: HTMLDialogElement) => {
    const close = dialog.close.bind(dialog);
    dialog.close = () => {
      sessionStorage.setItem('dialog-closed-on-projected-date', String(new URLSearchParams(location.search).has('date')));
      close();
    };
  });
  try {
    await send.click();
    await expect(share.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(share).toBeVisible();
    await expect(page).toHaveURL(/&date=2$/);
  } finally {
    releaseShare.resolve();
  }
  await expect(page).toHaveURL(`${origin}/chat`);
  expect(await page.evaluate(() => sessionStorage.getItem('dialog-closed-on-projected-date'))).not.toBe('true');

  const rowsAfterShare = await materialized();
  expect(rowsAfterShare.map(row => row.rsvp)).toEqual([null, 'maybe', null]);
  const chat = page.getByRole('log');
  const sharedDate = chat.getByRole('link', { name: 'Daily coffee', exact: true });
  await expect(sharedDate).toHaveAttribute('href', `/meetups/${rowsAfterShare[2].id}`);
  const recurrence = chat.getByText('Recurs daily', { exact: true });
  const browseDates = chat.getByRole('link', { name: 'Browse all dates', exact: true });
  await expect(recurrence).toBeVisible();
  await expect(browseDates).toBeVisible();
  const recurrenceBounds = await boundingBox(recurrence);
  const browseBounds = await boundingBox(browseDates);
  const titleBounds = await boundingBox(sharedDate.getByText('Daily coffee', { exact: true }));
  const dateBounds = await boundingBox(sharedDate);
  expect(Math.abs(recurrenceBounds.y - browseBounds.y), 'recurrence and link share a row').toBeLessThan(1);
  expect(Math.abs(recurrenceBounds.x - titleBounds.x), 'recurrence aligns with the title').toBeLessThan(1);
  expect(Math.abs(browseBounds.x + browseBounds.width - dateBounds.x - dateBounds.width), 'link aligns with the card content edge').toBeLessThan(1);
  const chatReply = chat.getByRole('group', { name: 'Reply to Daily coffee' });
  await expect(chatReply.getByRole('button', { name: 'Maybe' })).toHaveAccessibleDescription('0 RSVPs');
  const yes = chatReply.getByRole('button', { name: 'Yes' });
  await yes.click();
  await expect(yes).toHaveAttribute('aria-pressed', 'true');
  expect((await materialized()).map(row => row.rsvp)).toEqual([null, 'maybe', 'yes']);
  await browseDates.click();
  await expect(page).toHaveURL(seriesPage);

  const managePath = seriesPage + '&date=4';
  await using peer = await appBrowser.newContext();
  await createViewer(page, peer, origin, 'daily-date-viewer');
  const peerPage = await peer.newPage();
  await peerPage.goto(managePath);
  await expect(peerPage.getByRole('button', { name: 'Share to Chat' })).toBeVisible();
  await expect(peerPage.getByRole('button', { name: 'Manage this date' })).toHaveCount(0);

  await page.goto(managePath);
  await expect(page.getByRole('button', { name: 'Manage this date' })).toBeVisible();
  expect((await materialized()).map(row => row.rsvp)).toEqual([null, 'maybe', 'yes']);
  await page.getByRole('button', { name: 'Manage this date' }).click();
  await openMeetupMenu(page);
  await expect(page.getByRole('button', { name: 'Edit meetup' })).toBeVisible();
  const managed = await materialized();
  expect(managed.map(row => row.rsvp)).toEqual([null, 'maybe', 'yes', null]);
  await expect(page).toHaveURL(`${origin}/meetups/${managed[3].id}`);
  await page.goto(`${origin}/chat`);
  await expect(chat.getByRole('link', { name: 'Daily coffee', exact: true })).toHaveCount(1);

  const photoStart = Date.now() - 2 * 3_600_000;
  const photoDate = new Intl.DateTimeFormat('en-US', {
    timeZone: pacificZone, weekday: 'long', month: 'long', day: 'numeric',
  }).format(photoStart);
  app.setMeetupStart(rowsAfterShare[2].id, photoStart);
  await page.goto(`${origin}/meetups/${rowsAfterShare[2].id}#meetup-photos`);
  await expect(page.getByRole('region', { name: `Meetup Photos · ${photoDate}` })).toBeVisible();
});

app('weekly meetup preview, independent replies, scoped changes, and stopping the remaining dates', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const date = new Date(Date.now() + 3 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: pacificZone });
  const end = new Date(Date.now() + 17 * 86_400_000).toLocaleDateString('sv-SE', { timeZone: pacificZone });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/meetups/new`);
  await signIn(page, username);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Weekly coffee');
  await expect(await page.request.post(`${origin}/api/spontaneous`, {
    data: { clientId: 'quick-invite-in-series-test', title: 'Quick coffee', startsAt: Date.now() + 3_600_000 },
  })).toBeOK();
  await page.getByLabel('What day?', { exact: true }).fill(date);
  await openMoreDetails(page);
  await expect(page.getByLabel('Repeat', { exact: true })).toHaveValue('none', { timeout: 3000 });
  await page.getByLabel('Repeat', { exact: true }).selectOption('weekly');
  await page.getByLabel('Ends', { exact: true }).selectOption('date');
  await page.getByLabel('Series end date').fill(end);
  await typeTime(page, '09:00');
  await planButton(page).click();
  const review = page.getByRole('region', { name: 'Review Weekly Dates' });
  await expect(review.getByText(/Every .* at 9 AM/)).toBeVisible();
  await expect(review.getByRole('listitem')).toHaveCount(3);
  const save = review.getByRole('button', { name: 'Propose weekly meetups' });
  await expect(save).toBeDisabled();
  await review.getByRole('checkbox', { name: /clock changes/ }).check();
  await save.click();
  await expect(page).toHaveURL(/\/meetups\?series=\d+$/);
  const planned = page.getByRole('region', { name: 'Planned Meetups', exact: true });
  await expect(planned.getByRole('link', { name: 'Show all meetups' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Quick Invites', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Anyone Free?', exact: true })).toBeVisible();
  const seriesId = new URL(page.url()).searchParams.get('series');
  const projections = await (await page.request.get(`${origin}/api/meetups/series/${seriesId}/dates`)).json() as
    { seriesOrdinal: number; proposedStart: string; proposalVersion: number; durationMinutes: number }[];
  expect(projections).toHaveLength(2);
  for (const date of projections) {
    await expect(await page.request.post(`${origin}/api/meetups/series/${seriesId}/dates/${date.seriesOrdinal}`, {
      data: { start: date.proposedStart, proposalVersion: date.proposalVersion, durationMinutes: date.durationMinutes },
    })).toBeOK();
  }
  const occurrences = await (await page.request.get(`${origin}/api/meetups`)).json() as { id: number; title: string }[];
  expect(occurrences.map(row => row.title)).toEqual(Array(3).fill('Weekly coffee'));
  const [first, second] = occurrences;
  const peerContext = await appBrowser.newContext();
  try {
    const peer = await peerContext.newPage();
    await createViewer(page, peer, origin, 'weekly-test-peer', 'Weekly Test Peer');
    await peer.goto(`${origin}/meetups/${first.id}`);
    const yes = peer.getByRole('button', { name: /\bYes\b/ });
    await expect(yes).toBeVisible();
    await yes.click();
    await expect(yes).toHaveAttribute('aria-pressed', 'true');
    await peer.goto(`${origin}/meetups/${second.id}`);
    await expect(yes).toHaveAttribute('aria-pressed', 'false');
  } finally {
    await peerContext.close();
  }
  await page.goto(`${origin}/meetups/${first.id}`);
  const editButton = page.getByRole('button', { name: 'Edit meetup' });
  const more = page.getByRole('button', { name: 'More actions' });
  await more.click();
  await editButton.click();
  const edit = page.getByRole('dialog', { name: 'Edit Meetup' });
  await expect(edit.getByRole('radio', { name: 'Only this meetup' })).toBeChecked();
  await edit.getByLabel('Title', { exact: true }).fill('Old draft must not overwrite');
  const otherEditor = await appBrowser.newContext();
  try {
    await expect(await otherEditor.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    const latest = await (await otherEditor.request.get(`${origin}/api/meetups/${first.id}`)).json();
    await expect(await otherEditor.request.patch(`${origin}/api/meetups/${first.id}`, { data: {
      title: 'Changed in another session', proposalVersion: latest.proposalVersion, seriesRevision: latest.series.revision,
    } })).toBeOK();
    await expect(page.getByRole('heading', { name: 'Changed in another session' })).toBeVisible();
    await expect(edit.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await expect(edit.getByText(/Close and reopen this dialog/)).toBeVisible();
    await expect(edit.getByLabel('Title', { exact: true })).toHaveValue('Old draft must not overwrite');
    await edit.getByRole('button', { name: 'Cancel', exact: true }).click();
    await more.click();
    await editButton.click();
    await expect(edit.getByLabel('Title', { exact: true })).toHaveValue('Changed in another session');
  } finally {
    await otherEditor.close();
  }
  await edit.getByLabel('Title', { exact: true }).fill('Just this coffee');
  await edit.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Just this coffee' })).toBeVisible();
  await expect(more).toBeFocused();
  await page.getByRole('link', { name: 'View series dates' }).click();
  await expect(page.getByRole('link', { name: /Weekly coffee/ })).toHaveCount(2);
  await page.goto(`${origin}/meetups/${second.id}`);
  await page.getByRole('button', { name: 'Propose another time' }).click();
  const replacement = page.getByRole('region', { name: 'Replace the Proposal' });
  await replacement.getByRole('radio', { name: 'This and following meetups' }).check();
  await typeTime(replacement, '10:00');
  await planButton(replacement).click();
  const impact = replacement.getByRole('region', { name: 'Review Date and Reply Changes' });
  await expect(impact.getByText('2 upcoming dates and future weekly meetups')).toBeVisible();
  await expect(impact.getByText(/0 Yes replies kept/)).toHaveCount(2);
  await impact.getByRole('checkbox', { name: /clock changes/ }).check();
  await impact.getByRole('button', { name: 'Propose new weekly times' }).click();
  await expect(page).toHaveURL(/\/meetups\?series=\d+$/);
  await page.goto(`${origin}/meetups/${second.id}`);
  await openMeetupMenu(page);
  await page.getByRole('button', { name: 'Delete meetup' }).click();
  const cancel = page.getByRole('dialog', { name: 'Cancel Meetups' });
  await cancel.getByRole('radio', { name: 'This and following meetups' }).check();
  await expect(cancel.getByText('2 upcoming dates and future weekly meetups')).toBeVisible();
  await expect(cancel.getByText(/permanently.*stop/i)).toBeVisible();
  await cancel.getByRole('button', { name: 'Cancel dates and stop repeating' }).click();
  await expect(page).toHaveURL(/\/meetups\?series=\d+$/);
  const remaining = await (await page.request.get(`${origin}/api/meetups`)).json() as { id: number }[];
  expect(remaining.map(row => row.id)).toEqual([first.id]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

app('virtual meetup fields, confirmation errors, and join retry', async ({ app, page }) => {
  const { origin } = app;
  await page.goto(`${origin}/meetups/new`);
  await signIn(page, username);
  await expect(page.getByRole('heading', { name: 'Plan a Meetup' })).toBeVisible();
  const start = new Date(Date.now() + 24 * 60 * 60_000);
  start.setUTCHours(20, 0, 0, 0);
  const end = new Date(start.getTime() + 30 * 60_000);
  const date = start.toLocaleDateString('sv-SE', { timeZone: 'America/Los_Angeles' });
  const options = page.getByRole('group', { name: 'Where?' });
  const inPerson = options.getByRole('radio', { name: 'In Person' });
  const virtual = options.getByRole('radio', { name: 'Virtual' });
  await expect(inPerson).toBeChecked();
  await expect(page.getByLabel('Location name')).toBeVisible();
  await expect(page.getByLabel('Location address')).toBeVisible();
  await inPerson.focus();
  await inPerson.press('ArrowRight');
  await expect(virtual).toBeChecked();
  await expect(page.getByLabel('Location')).toHaveCount(0);
  await expect(page.getByText('A private video link is created when you confirm a time.')).toBeVisible();
  await page.getByLabel('What are we doing?', { exact: true }).fill('Virtual crew meetup');
  await expect(await page.request.put(`${origin}/api/me/availability`, {
    data: { weekly: [], windows: [{ start: start.toISOString(), end: end.toISOString() }] },
  })).toBeOK();
  await page.getByLabel('What day?', { exact: true }).fill(date);
  await page.locator('.plan-length', { hasText: '30 min' }).click();
  await pickListedTime(page);
  await planButton(page).click();
  await expect(page).toHaveURL(`${origin}/meetups`);
  await page.getByRole('link', { name: /Virtual crew meetup/ }).click();
  await expect(page).toHaveURL(/\/meetups\/\d+$/);
  const meetupUrl = page.url();
  const meetupApi = meetupUrl.replace('/meetups/', '/api/meetups/');
  await openMeetupMenu(page);
  await page.getByRole('button', { name: 'Edit meetup' }).click();
  const edit = page.getByRole('dialog', { name: 'Edit Meetup' });
  await expectKeyboardDialog(page, edit, edit.getByLabel('Title', { exact: true }));
  await expect(edit.getByRole('radio', { name: 'Virtual' })).toBeChecked();
  await expect(edit.getByLabel('Location')).toHaveCount(0);
  await edit.getByRole('button', { name: 'Cancel' }).click();

  const confirm = page.getByRole('button', { name: 'Confirm this time' });
  await confirm.click();
  const confirmation = page.getByRole('alertdialog', { name: 'Confirm this time' });
  await expect(confirmation.getByLabel('Location')).toHaveCount(0);
  await confirmation.getByRole('button', { name: 'Confirm this time' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Daily video is not configured' })).toBeVisible();
  await expect(confirm).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Join video call' })).toHaveCount(0);

  await page.route(meetupApi, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), confirmedStart: start.toISOString() } });
  });
  const callUrl = 'https://crew-test.daily.co/room?t=mock-token';
  let attempts = 0;
  await page.route(meetupApi + '/join', route => {
    attempts++;
    return attempts === 1
      ? route.fulfill({ status: 503, json: { message: 'Daily video is temporarily unavailable. Try again.' } })
      : route.fulfill({ json: { url: callUrl } });
  });
  await page.route(callUrl, route => route.fulfill({ body: 'Mocked Daily Prebuilt' }));
  await page.clock.setFixedTime(new Date(start.getTime() - 20 * 60_000));
  await page.reload();
  const join = page.getByRole('button', { name: 'Join video call' });
  await expect(page.getByText('Online', { exact: true })).toBeVisible();
  await expect(page.getByText(/The call opens 15 minutes before/)).toBeVisible();
  await expect(join).toHaveCount(0);
  await page.clock.setFixedTime(new Date(start.getTime() - 15 * 60_000));
  await page.reload();
  await expect(join).toBeEnabled();
  const googleLink = page.getByRole('link', { name: 'Add to Google Calendar' });
  const appleLink = page.getByRole('link', { name: 'Download for Apple Calendar' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Calendar', exact: true }).click();
  await expect(googleLink).toBeVisible();
  const google = new URL((await googleLink.getAttribute('href'))!);
  expect(google.searchParams.get('location')).toBe('Virtual');
  expect(google.searchParams.get('details')).toBe(meetupUrl);
  const calendar = decodeURIComponent((await appleLink.getAttribute('href'))!);
  expect(calendar).toContain('LOCATION:Virtual');
  expect(calendar).toContain('URL:' + meetupUrl);
  expect(calendar).not.toMatch(/daily\.co|mock-token/);
  await join.click();
  await expect(page.getByRole('status').filter({ hasText: 'Daily video is temporarily unavailable' })).toBeVisible();
  await join.click();
  await expect(page).toHaveURL(callUrl);
});

app('two devices coordinate a meetup and keep their data after replacement', async ({ app, appBrowser: browser }) => {
  const adminDevice = await browser.newContext();
  const memberOptions = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };
  let memberDevice = await browser.newContext(memberOptions);
  adminDevice.setDefaultTimeout(10_000);
  memberDevice.setDefaultTimeout(10_000);
  const admin = await adminDevice.newPage();
  let member = await memberDevice.newPage();
  const meetup = 'Coffee and catch-up';
  const description = 'Bring a mug.\n\nMeet by the <b>patio</b>.';
  const displayName = 'Coffee Friend';
  const future = new Date(Date.now() + 3 * 86_400_000);
  future.setUTCDate(future.getUTCDate() + (3 - future.getUTCDay() + 7) % 7);
  const date = future.toISOString().slice(0, 10);
  const resumeStream = Promise.withResolvers<void>();

  try {
    await admin.goto(`${app.origin}/admin/invites`);
    await signIn(admin, username);
    await expect(admin).toHaveURL(`${app.origin}/admin/invites`);
    await admin.getByRole('textbox', { name: 'Recipient name' }).fill(displayName);
    await admin.getByRole('button', { name: 'Generate invite' }).click();
    await admin.getByRole('checkbox', { name: 'Include invitation message' }).uncheck();
    const invite = admin.getByLabel('New invitation link');
    await expect(invite).toHaveValue(/\/join\//);

    await member.goto(await invite.inputValue());
    await admin.getByRole('link', { name: 'Chat', exact: true }).click();
    await expect(admin.getByText('No messages yet.', { exact: true })).toBeVisible();
    await expect(member.getByText(version, { exact: true })).toHaveCount(0);
    await expect(member.getByLabel('Display name')).toHaveCount(0);
    await expect(member.locator('form input').first()).toHaveAccessibleName('Username');
    await member.getByLabel('Username').fill('e2e-member');
    await member.getByLabel('Password').fill(password);
    await member.getByRole('button', { name: 'Agree and create account' }).click();
    const setupHeading = member.getByRole('heading', { level: 1 });
    const continueSetup = member.getByRole('button', { name: 'Continue', exact: true });
    await expect(setupHeading).toHaveAccessibleDescription('Step 1 of 8');
    await continueSetup.click();
    await expect(setupHeading).toHaveText('The Crew Code');
    await continueSetup.click();
    await expect(setupHeading).toHaveAccessibleDescription('Step 3 of 8');
    const nameField = member.getByLabel('Display name');
    await expect(nameField).toHaveAttribute('required', '');
    await expect(nameField).toHaveValue('');
    await expect(nameField).toHaveAccessibleDescription('This is the name the crew will see. A first name or nickname is fine.');
    await continueSetup.click();
    await expect(setupHeading).toHaveAccessibleDescription('Step 3 of 8');
    await expect(nameField).toBeFocused();
    await member.getByRole('link', { name: 'Close setup', exact: true }).click();
    await expect(nameField).toHaveValue('Crew member');
    await member.getByRole('button', { name: 'Save changes' }).click();
    await expect(member.getByText('Profile saved.', { exact: true })).toBeVisible();
    await expect(admin.getByText('No messages yet.', { exact: true })).toBeVisible();
    await openProfileSection(member, 'Account');
    await member.getByRole('link', { name: 'Resume setup', exact: true }).click();
    await expect(setupHeading).toHaveAccessibleDescription('Step 3 of 8');
    await expect(nameField).toHaveValue('');
    await nameField.fill(displayName);
    await continueSetup.click();
    await expect(setupHeading).toHaveAccessibleDescription('Step 4 of 8');
    await expect(admin.getByRole('log').getByRole('listitem')).toHaveText([`${displayName} joined the crew.`]);
    await skipOptionalSetup(member, 4);
    await expect(member).toHaveURL(`${app.origin}/`);
    await member.getByRole('link', { name: 'Your Profile' }).click();
    await openProfileSection(member, 'About You');
    await expect(member).toHaveURL(`${app.origin}/profile#about`);
    await expect(nameField).toHaveValue(displayName);
    await member.getByRole('checkbox', { name: 'Northwest' }).check();
    await member.getByRole('checkbox', { name: 'Summerlin' }).check();
    await member.getByRole('checkbox', { name: 'Virtual' }).check();
    await member.getByRole('button', { name: 'Save changes' }).click();
    await expect(member.getByText('Profile saved.', { exact: true })).toBeVisible();
    await openProfileSection(member, 'Account');
    await expect(member.getByRole('link', { name: 'Rerun Setup Wizard', exact: true })).toBeVisible();
    await openProfileSection(member, 'Sharing and Privacy');
    await member.getByLabel('Phone number', { exact: true }).fill('(415) 555-0106');
    const sharing = member.getByRole('combobox', { name: 'Who can see my phone number?', exact: true });
    await expect(sharing).toHaveValue('onlyMe');
    await sharing.selectOption('everyone');
    await member.getByRole('button', { name: 'Save changes' }).click();
    await expect(member.getByText('Profile saved.', { exact: true })).toBeVisible();
    await expect(member.getByLabel('Phone number', { exact: true })).toHaveValue('415-555-0106');
    await member.reload();
    await expect(member.getByLabel('Phone number', { exact: true })).toHaveValue('415-555-0106');
    await openProfileSection(member, 'About You');
    await expect(member.getByRole('checkbox', { name: 'Summerlin' })).toBeChecked();
    await expect(member.getByRole('checkbox', { name: 'Virtual' })).toBeChecked();
    await admin.goto(`${app.origin}/crew`);
    await admin.getByRole('link', { name: displayName, exact: true }).click();
    await expect(admin.getByRole('link', { name: '415-555-0106' })).toHaveAttribute('href', 'tel:+14155550106');
    await openProfileSection(member, 'Sharing and Privacy');
    await sharing.selectOption('onlyMe');
    await member.getByRole('button', { name: 'Save changes' }).click();
    await expect(member.getByText('Profile saved.', { exact: true })).toBeVisible();

    await admin.goto(`${app.origin}/crew`);
    await expect(admin.getByText(displayName, { exact: true })).toBeVisible();
    await expect(admin.getByRole('main').getByText('e2e-member', { exact: true })).toHaveCount(0);
    await expect(admin.getByRole('button', { name: 'Free to Call 0', exact: true })).toBeVisible();
    await expect(admin.getByRole('main').getByRole('list', { name: 'Free to Call Now' })).toHaveCount(0);
    const crew: { displayName: string }[] = await (await adminDevice.request.get(`${app.origin}/api/crew`)).json();
    expect(crew.find(person => person.displayName === displayName)).toMatchObject({ phone: null, availableToChat: false });
    expect(JSON.stringify(crew)).not.toContain('Northwest');

    await member.getByRole('navigation').getByRole('link', { name: 'Free Time', exact: true }).click();
    const availabilityWrite = () => member.waitForRequest(request =>
      request.url() === `${app.origin}/api/me/availability` && request.method() !== 'GET');
    const firstWrite = availabilityWrite();
    await saveWindow(member, date, '13:00', '14:30');
    const firstRequest = await firstWrite;
    expect(firstRequest.method()).toBe('PATCH');
    const initialWindow = firstRequest.postDataJSON().add[0];
    expect(firstRequest.postDataJSON()).toEqual({ add: [initialWindow], remove: [] });

    await member.getByRole('navigation').getByRole('link', { name: 'Meetups', exact: true }).click();
    await expect(member.getByRole('region', { name: 'No Upcoming Meetups' })).toBeVisible();
    const created = await adminDevice.request.post(`${app.origin}/api/meetups`, {
      data: { title: meetup, description, meetingSpot: 'Coffee shop counter',
        startDate: date, endDate: date, durationMinutes: 60 },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    const path = `/meetups/${id}`;
    const liveMeetup = member.getByRole('link', { name: new RegExp(meetup) });
    await expect(liveMeetup).toBeVisible();
    const createdMeetup = await (await adminDevice.request.get(`${app.origin}/api${path}`)).json();
    expect(createdMeetup).toMatchObject({ startDate: date, endDate: date, meetingSpot: 'Coffee shop counter' });
    await admin.goto(`${app.origin}${path}`);
    await openFreeTime(admin);
    await admin.getByRole('button', { name: 'Add a Weekly Time' }).click();
    const weekly = admin.getByRole('group', { name: 'Weekly window 1', exact: true });
    const days = weekly.getByRole('group', { name: 'Days of week', exact: true });
    await expect(days.getByRole('checkbox', { name: 'Monday', exact: true })).toBeFocused();
    await expect(weekly.getByRole('button', { name: 'Weekdays', exact: true })).toHaveCount(0);
    for (const name of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
      await days.getByRole('checkbox', { name, exact: true }).check();
    }
    await expect(weekly.getByRole('button', { name: 'Change one date', exact: true })).toHaveCount(0);
    await weekly.getByLabel('From', { exact: true }).fill('12:00');
    await weekly.getByLabel('Until', { exact: true }).fill('14:00');
    await saveFreeTime(admin);
    const stored = await (await adminDevice.request.get(`${app.origin}/api/me/availability`)).json();
    expect(stored.weekly).toEqual([{ days: [1, 2, 3, 4, 5], start: '12:00', end: '14:00', exceptions: [] }]);
    await admin.goto(`${app.origin}${path}`);
    const selectedDates = admin.getByRole('region', { name: 'Selected dates' });
    await expect(selectedDates.getByRole('radio')).toHaveCount(2);
    await expect(admin.getByRole('button', { name: 'Share meetup', exact: true })).toHaveCount(0);

    await member.goto(`${app.origin}/meetups`);
    const meetupLink = member.getByRole('link', { name: new RegExp(meetup) });
    const meetupRow = member.getByRole('listitem').filter({ has: meetupLink });
    await expect(meetupRow).toContainText('Time to come');
    await expect(meetupRow.locator('.meetup-chip')).toHaveText('Finding a time');
    await expect(meetupRow.getByRole('button')).toHaveCount(0);
    await meetupLink.click();
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    const meetupDescription = member.getByText(description, { exact: true });
    await expect(meetupDescription).toBeVisible();
    await expect(meetupDescription).toHaveCSS('white-space', 'pre-wrap');
    await expect(member.getByText('Coffee shop counter', { exact: true })).toBeVisible();
    await expect(member.getByRole('region', { name: 'Nearby Dates' })).toHaveCount(0);
    await expect(planButton(member)).toHaveCount(0);
    await expect(member.getByRole('button', { name: 'Yes', exact: true })).toHaveCount(0);
    await openFreeTime(member);
    const nextWrite = availabilityWrite();
    await member.getByRole('group', { name: 'Window 1', exact: true }).getByLabel('Until', { exact: true }).fill('14:45');
    await saveFreeTime(member);
    expect((await nextWrite).postDataJSON()).toEqual({
      add: [{ start: initialWindow.start, end: new Date(Date.parse(initialWindow.end) + 15 * 60_000).toISOString() }],
      remove: [initialWindow],
    });
    await member.goto(`${app.origin}${path}`);
    const memberView = await (await memberDevice.request.get(`${app.origin}/api${path}`)).json();
    expect(memberView).not.toHaveProperty('windows');
    expect(memberView.suggestions).toEqual([]);
    expect(memberView.rsvp).toBeNull();

    await expect(await adminDevice.request.patch(`${app.origin}/api/me/availability`, {
      data: { add: [], remove: [], weekly: [{ ...stored.weekly[0], exceptions: [{ date, start: null, end: null }] }] },
    })).toBeOK();
    await admin.reload();
    await openFreeTime(admin);
    for (const name of ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']) {
      await expect(days.getByRole('checkbox', { name, exact: true })).toBeChecked();
    }
    await expect(days.getByRole('checkbox', { name: 'Saturday', exact: true })).not.toBeChecked();
    await days.getByRole('checkbox', { name: 'Saturday', exact: true }).check();
    const change = weekly.getByRole('group', { name: 'Date change 1' });
    await expect(change.getByLabel('Date', { exact: true })).toHaveValue(date);
    const sunday = new Date(future.getTime() + 4 * 86_400_000).toISOString().slice(0, 10);
    await change.getByLabel('Date', { exact: true }).fill(sunday);
    await admin.getByRole('button', { name: 'Save free time' }).click();
    await expect(admin.getByText('must fall on a selected day', { exact: false })).toBeVisible();
    await change.getByLabel('Date', { exact: true }).fill(date);
    await change.getByRole('combobox', { name: 'Change', exact: true }).selectOption('replace');
    await change.getByLabel('From', { exact: true }).fill('17:00');
    await change.getByLabel('Until', { exact: true }).fill('18:00');
    await saveFreeTime(admin);
    await admin.goto(`${app.origin}${path}`);
    await expect(admin.getByText('2 of 2 have free time', { exact: false })).toBeVisible();
    await expect(admin.getByText('2 of 2 free', { exact: true })).toHaveCount(0);

    await openFreeTime(admin);
    await expect(days.getByRole('checkbox', { name: 'Saturday', exact: true })).toBeChecked();
    await change.getByRole('combobox', { name: 'Change', exact: true }).selectOption('skip');
    await saveFreeTime(admin);
    await admin.goto(`${app.origin}${path}`);
    await expect(admin.getByText('1 of 2 have free time', { exact: false })).toBeVisible();
    await expect(admin.getByText('Your saved free time has no room for 1 hour on this date', { exact: false })).toBeVisible();
    await expect(selectedDates.getByRole('radio')).toHaveCount(0);

    await openFreeTime(admin);
    await change.getByRole('button', { name: 'Remove date change 1' }).click();
    await saveFreeTime(admin);

    await admin.goto(`${app.origin}${path}`);
    await expect(selectedDates.getByText('2 of 2 free', { exact: true }).first()).toBeVisible();
    await pickListedTime(admin);
    await planButton(admin).click();

    await expect(admin).toHaveURL(`${app.origin}/meetups`);
    const organizerRow = admin.getByRole('listitem').filter({ has: admin.getByRole('link', { name: new RegExp(meetup) }) });
    await expect(organizerRow).toContainText('proposed');
    await expect(organizerRow.locator('.meetup-chip')).toHaveText('Going');
    const replyNeeded = (page: Page) => page.getByRole('button', { name: /^Reply Needed/ }).click();

    async function expectCompactReplies(page: Page, minimum: number, maximum: number) {
      const options = page.getByRole('group', { name: `Reply to ${meetup}` }).getByRole('button');
      await expect(options).toHaveCount(3);
      const boxes = await options.evaluateAll(buttons => buttons.map(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height };
      }));
      for (const box of boxes) {
        expect(box.width).toBeGreaterThanOrEqual(minimum);
        expect(box.height).toBeGreaterThanOrEqual(minimum);
      }
      for (const [left, right] of [[boxes[0], boxes[1]], [boxes[1], boxes[2]]]) {
        const spacing = right.x + right.width / 2 - left.x - left.width / 2;
        expect(spacing).toBeGreaterThanOrEqual(minimum);
        expect(spacing).toBeLessThanOrEqual(maximum);
        expect(right.x).toBeCloseTo(left.x + left.width, 1);
        expect(right.y).toBeCloseTo(left.y, 1);
      }
    }

    const desktop = await browser.newContext({
      storageState: await memberDevice.storageState(), viewport: { width: 1280, height: 844 },
    });
    try {
      const desktopMember = await desktop.newPage();
      await desktopMember.goto(`${app.origin}/meetups`);
      await replyNeeded(desktopMember);
      await expectCompactReplies(desktopMember, 30, 37);
    } finally {
      await desktop.close();
    }

    await member.setViewportSize({ width: 1280, height: 844 });
    await member.goto(`${app.origin}/meetups`);
    await replyNeeded(member);
    await expectCompactReplies(member, 44, 46);
    const meetupTitle = meetupLink.getByText(meetup, { exact: true });
    const fit = meetupRow.getByText('Fits your schedule', { exact: true });
    await expect(fit).toBeVisible();
    await expect(fit).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    const replies = [
      meetupRow.getByRole('button', { name: 'Yes', exact: true }),
      meetupRow.getByRole('button', { name: 'Maybe' }),
      meetupRow.getByRole('button', { name: 'No', exact: true }),
    ];
    const linkBox = await boundingBox(meetupLink);
    const rowBounds = await boundingBox(meetupRow);
    for (const [index, reply] of replies.entries()) {
      await expect(reply).toHaveAttribute('aria-pressed', 'false');
      await expect(reply).toHaveAttribute('title', ['Yes', 'Maybe', 'No'][index]);
      const box = await boundingBox(reply);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.y).toBeGreaterThanOrEqual(linkBox.y + linkBox.height);
      expect(box.x + box.width).toBeLessThan(rowBounds.x + rowBounds.width);
    }
    const neutralColor = await replies[0].evaluate(element => getComputedStyle(element).color);
    for (const reply of replies) await expect(reply).toHaveCSS('color', neutralColor);
    await replies[0].focus();
    await replies[0].press('Enter');
    const replyToast = member.locator('.save-toast').getByRole('status');
    await expect(replyToast).toHaveText('Reply saved.');
    await expect(replies[0]).toBeFocused();
    await expect(member).toHaveURL(`${app.origin}/meetups`);
    await expect(replies[0]).toHaveAttribute('aria-pressed', 'true');
    await expect(replies[0]).not.toHaveCSS('color', neutralColor);
    await expect(replies[1]).toHaveCSS('color', neutralColor);
    await expect(replies[2]).toHaveCSS('color', neutralColor);
    const { promise: refreshGate, resolve: releaseRefresh } = Promise.withResolvers<void>();
    await member.route('**/api/meetups', async route => {
      await refreshGate;
      await route.continue();
    });
    const refreshRequested = member.waitForRequest(`${app.origin}/api/meetups`);
    // Let the SSE refresh start before the POST response triggers a competing refresh.
    await member.route(`${app.origin}/api${path}/rsvp`, async route => {
      const response = await route.fetch();
      await refreshRequested;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await replies[0].click();
      await refreshRequested;
      await expect(replyToast).toHaveText('Reply cleared.');
      await expect(replies[1]).toHaveAttribute('aria-disabled', 'true');
      await replies[1].press('Space');
    } finally {
      releaseRefresh();
    }
    await expect(member).toHaveURL(`${app.origin}/meetups`);
    await expect(replies[0]).toHaveAttribute('aria-pressed', 'false');
    await member.reload();
    await replyNeeded(member);
    for (const reply of replies) {
      await expect(reply).toHaveAttribute('aria-pressed', 'false');
      await expect(reply).toHaveCSS('color', neutralColor);
      await expect(reply).toHaveCSS('border-top-width', '0px');
      await expect(reply).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      expect(parseFloat(await reply.locator('svg').evaluate(node => getComputedStyle(node).width))).toBeCloseTo(18, 1);
    }
    await replies[1].click();
    await expect(replies[0]).toHaveAttribute('aria-pressed', 'false');
    await expect(replies[1]).toHaveAttribute('aria-pressed', 'true');
    await expect(meetupRow.locator('.meetup-chip')).toHaveText('Maybe');

    await admin.goto(`${app.origin}${path}`);
    await expect(admin.getByText('Everyone has replied.')).toBeVisible();
    await expect(admin.getByRole('heading', { name: 'Maybe · 1' })).toBeVisible();
    await admin.getByRole('button', { name: 'Propose another time' }).click();
    const alternatives = admin.getByRole('region', { name: 'Selected dates' }).getByRole('radio');
    await expect(alternatives).toHaveCount(1);
    await admin.getByRole('button', { name: 'See nearby dates' }).click();
    await expect(admin.getByRole('region', { name: 'Nearby Dates' }).getByRole('radio')).not.toHaveCount(0);
    const staleReplyStarted = Promise.withResolvers<void>();
    const releaseStaleReply = Promise.withResolvers<void>();
    await member.route(`${app.origin}/api${path}/rsvp`, async route => {
      staleReplyStarted.resolve();
      await releaseStaleReply.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await replies[0].click();
      await staleReplyStarted.promise;
      await alternatives.check();
      await planButton(admin).click();
      await expect(admin).toHaveURL(`${app.origin}/meetups`);
      await organizerRow.getByRole('link').click();
      await expect(admin.getByRole('button', { name: 'Propose another time' })).toBeVisible();
    } finally {
      releaseStaleReply.resolve();
    }
    await expect(meetupRow.getByRole('status')).toHaveText('The proposed time changed. Refresh and try again.');
    const mismatch = meetupRow.getByText('Doesn’t fit your schedule', { exact: true });
    await expect(mismatch).toBeVisible();
    const mismatchBox = await boundingBox(mismatch);
    const rowBox = await boundingBox(meetupRow);
    expect(mismatchBox.x + mismatchBox.width).toBeLessThan(rowBox.x + rowBox.width);
    await expect(mismatch).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    for (const name of ['Yes', 'Maybe', 'No']) {
      await expect(member.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'false');
    }
    await replies[0].click();
    await expect(replies[0]).toHaveAttribute('aria-pressed', 'true');
    await meetupRow.getByRole('button', { name: 'No', exact: true }).click();
    await expect(member).toHaveURL(`${app.origin}/meetups`);
    await expect(replies[2]).toHaveAttribute('aria-pressed', 'true');
    await member.reload();
    await expect(meetupRow.locator('.meetup-chip')).toHaveText('Can’t make it');
    await member.setViewportSize({ width: 390, height: 844 });
    await meetupLink.click();
    await expect(member).toHaveURL(`${app.origin}${path}`);
    const detailReply = member.getByRole('button', { name: 'No', exact: true });
    await expect(detailReply).toHaveAttribute('aria-pressed', 'true');
    await expect(detailReply).toHaveCSS('border-top-width', '1px');
    await expect(detailReply).toHaveText('No');
    await expect(detailReply.locator('svg')).toBeVisible();
    const selectedBorder = await detailReply.evaluate(element => getComputedStyle(element).borderTopColor);
    await detailReply.focus();
    await detailReply.press('Space');
    await expect(member.locator('.save-toast').getByRole('status')).toHaveText('Reply cleared.');
    await expect(detailReply).toHaveAttribute('aria-pressed', 'false');
    await expect(detailReply).not.toHaveCSS('border-top-color', selectedBorder);
    await expect(detailReply).toBeFocused();
    await expect(detailReply).toHaveCSS('outline-style', 'solid');
    await member.reload();
    await expect(detailReply).toHaveAttribute('aria-pressed', 'false');
    await admin.reload();
    await expect(admin.getByText('1 member hasn’t replied.')).toBeVisible();
    await detailReply.click();
    await expect(detailReply).toHaveAttribute('aria-pressed', 'true');

    await admin.reload();
    await expect(admin.getByText('Everyone has replied.')).toBeVisible();
    await expect(admin.getByRole('heading', { name: 'Can’t Make It · 1' })).toBeVisible();
    const proposed = await (await adminDevice.request.get(`${app.origin}/api${path}`)).json();
    const memberList = await memberDevice.newPage();
    await memberList.goto(`${app.origin}/meetups`);
    const listRow = (page: Page) => page.getByRole('listitem').filter({ has: page.getByRole('link', { name: new RegExp(meetup) }) });
    await expect(listRow(memberList)).toContainText('proposed');
    const reconnectingList = await memberDevice.newPage();
    const reconnectRequested = Promise.withResolvers<void>();
    let firstConnection = true;
    await reconnectingList.route('**/api/meetups/events', async route => {
      if (firstConnection) {
        firstConnection = false;
        // End the first stream and hold the reconnect until after the meetup changes.
        await route.fulfill({ contentType: 'text/event-stream', body: 'retry: 100\n\n' });
      } else {
        reconnectRequested.resolve();
        await resumeStream.promise;
        await route.continue();
      }
    });
    await reconnectingList.goto(`${app.origin}/meetups`);
    await expect(listRow(reconnectingList)).toContainText('proposed');
    await reconnectRequested.promise;
    await admin.getByRole('button', { name: 'Confirm this time' }).click();
    const confirmation = admin.getByRole('alertdialog');
    const location = confirmation.getByRole('textbox', { name: 'Location name' });
    await expect(location).toHaveValue('Coffee shop counter');
    await location.fill('  Coffee shop patio  ');
    await confirmation.getByRole('button', { name: 'Confirm this time', exact: true }).click();
    await expect(member.getByText('Coffee shop patio', { exact: true })).toBeVisible();
    await expect(meetupDescription).toBeVisible();
    // The member said No, so their Calendar is in the menu.
    await openMeetupMenu(member);
    await expect(member.getByRole('link', { name: 'Add to Google Calendar', exact: true })).toBeVisible();
    await member.keyboard.press('Escape');
    await expect(listRow(memberList)).not.toContainText('proposed');
    await expect(listRow(reconnectingList)).toContainText('proposed');
    resumeStream.resolve();
    await expect(listRow(reconnectingList)).not.toContainText('proposed');
    await admin.getByRole('button', { name: 'Calendar', exact: true }).click();
    await expect(admin.getByRole('link', { name: 'Add to Google Calendar', exact: true })).toBeVisible();
    await expect(admin.getByLabel('Meetup link')).toHaveCount(0);
    await expect(admin.getByText('Coffee shop patio', { exact: true })).toBeVisible();
    const calendarLink = await admin.getByRole('link', { name: 'Add to Google Calendar', exact: true }).getAttribute('href');
    assert.ok(calendarLink);
    const googleCalendar = new URL(calendarLink);
    expect(googleCalendar.origin + googleCalendar.pathname).toBe('https://calendar.google.com/calendar/render');
    expect(googleCalendar.searchParams.get('action')).toBe('TEMPLATE');
    expect(googleCalendar.searchParams.get('text')).toBe(meetup);
    expect(googleCalendar.searchParams.get('location')).toBe('Coffee shop patio');
    expect(googleCalendar.searchParams.get('details')).toBe(`${app.origin}${path}`);
    const calendarFile = admin.waitForEvent('download');
    await admin.getByRole('link', { name: /download for apple calendar/i }).click();
    const download = await calendarFile;
    expect(download.suggestedFilename()).toBe('meetup.ics');
    const calendar = await readFile(await download.path(), 'utf8');
    expect(googleCalendar.searchParams.get('dates')).toBe(`${calendar.match(/\r\nDTSTART:([^\r\n]+)/)![1]}/${calendar.match(/\r\nDTEND:([^\r\n]+)/)![1]}`);
    expect(calendar).toContain(`SUMMARY:${meetup}`);
    expect(calendar).toContain('LOCATION:Coffee shop patio');
    expect(calendar).toContain(`URL:${app.origin}${path}`);
    await expect.poll(async () => {
      const details = await (await memberDevice.request.get(`${app.origin}/api${path}`)).json();
      return details.confirmedStart;
    }).toBe(proposed.proposedStart);

    await member.goto(`${app.origin}/meetups`);
    await expect(meetupLink).toBeVisible();
    await expect(meetupRow.getByRole('button')).toHaveCount(0);
    await expect(meetupRow.getByText(/your schedule/)).toHaveCount(0);

    const storageState = await memberDevice.storageState();
    // Chromium can hold an unused connection open and stall graceful HTTP shutdown.
    await Promise.all([adminDevice.close(), memberDevice.close()]);
    const restarted = await app.restart();
    memberDevice = await browser.newContext({ ...memberOptions, storageState });
    memberDevice.setDefaultTimeout(10_000);
    member = await memberDevice.newPage();
    await member.goto(`${restarted}${path}`);
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    await expect(member.getByText('Coffee shop patio', { exact: true })).toBeVisible();
    const saved = await (await memberDevice.request.get(`${restarted}/api${path}`)).json();
    expect(saved.confirmedStart).toBe(proposed.proposedStart);

    await memberDevice.clearCookies();
    await member.goto(`${restarted}${path}`);
    await signIn(member, 'e2e-member');
    await expect(member).toHaveURL(`${restarted}${path}`);
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    await member.getByRole('link', { name: 'Your Profile' }).click();
    await openProfileSection(member, 'About You');
    await expect(member.getByLabel('Display name')).toHaveValue(displayName);
    await expect(member.getByRole('checkbox', { name: 'Northwest' })).toBeChecked();
    await openProfileSection(member, 'Sharing and Privacy');
    await expect(member.getByRole('combobox', { name: 'Who can see my phone number?', exact: true })).toHaveValue('onlyMe');
    await member.goBack();
    await expect(member.getByRole('heading', { level: 1, name: displayName, exact: true })).toBeVisible();
    await member.goBack();
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    await member.goForward();
    await expect(member.getByRole('heading', { level: 1, name: displayName, exact: true })).toBeVisible();
  } finally {
    resumeStream.resolve();
    await Promise.all([adminDevice.close(), memberDevice.close()]);
  }
});

app('meetup photos appear on an open detail page when the confirmed start arrives', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Photo start', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const detail = `${app.origin}/meetups/${id}`;
  const gallery = page.getByRole('region', { name: 'Meetup Photos' });
  await page.goto(detail);
  await expect(page.getByRole('heading', { name: 'Photo start' })).toBeVisible();
  await expect(gallery).toHaveCount(0);
  const start = Date.now() - 60_000;
  app.setMeetupStart(id, start);
  await page.clock.install({ time: new Date(start - 3000) });
  await page.clock.pauseAt(new Date(start - 2000));
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Photo start' })).toBeVisible();
  const api = `${app.origin}/api/meetups/${id}/photos`;
  await expect(gallery).toHaveCount(0);
  await page.clock.runFor(1999);
  await expect(gallery).toHaveCount(0);
  const fetched = page.waitForResponse(response => response.url() === api && response.request().method() === 'GET');
  await page.clock.runFor(1);
  expect((await fetched).status()).toBe(200);
  await expect(gallery.getByRole('button', { name: 'Add photo' })).toBeEnabled();
  await expect(page.getByRole('heading', { name: /private feedback/i })).toHaveCount(0);
});

app('a meetup photo selected as browser focus returns is kept during gallery refresh', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Picker return', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  app.setMeetupStart(id, Date.now() - 60_000);
  const photos = `${app.origin}/api/meetups/${id}/photos`;
  await page.goto(`${app.origin}/meetups/${id}`);
  const gallery = page.getByRole('region', { name: 'Meetup Photos' });
  await gallery.getByRole('button', { name: 'Add photo' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add photos' });
  const choose = dialog.getByRole('button', { name: 'Choose photos' });
  const share = dialog.getByRole('button', { name: 'Share photos' });
  const consent = dialog.getByRole('checkbox');
  let release!: () => void;
  const pendingRefresh = new Promise<void>(resolve => { release = resolve; });
  await page.route(photos, async route => {
    if (route.request().method() === 'GET') await pendingRefresh;
    await route.continue();
  });
  const opened = page.waitForEvent('filechooser');
  await choose.click();
  const picker = await opened;
  try {
    const requested = page.waitForRequest(request => request.url() === photos && request.method() === 'GET');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await requested;
    const file = join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png');
    await picker.setFiles(file);
    await expect(dialog.getByAltText('Preview of virtue-crew-starburst-32.png')).toBeVisible();
    await expect(share).toBeDisabled();
    await expect(consent).toBeDisabled();
  } finally {
    release();
  }
  await expect(consent).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await expect(share).toBeDisabled();
  await consent.check();
  await share.click();
  await expect(gallery.getByRole('button', { name: /View photo/ })).toHaveCount(1);
});

app('shared meetup photos require consent and support crew viewing, retries, reporting and removal', async ({ app, page, appBrowser }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using organizer = await appBrowser.newPage();
  await using uploader = await appBrowser.newPage();
  await createViewer(page, organizer, app.origin, 'photos-organizer', 'Photo Organizer');
  await createViewer(page, uploader, app.origin, 'photos-uploader', 'Photo Uploader');
  const created = await organizer.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Trail photos', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  app.setMeetupStart(id, Date.now() - 60_000);
  const detail = `${app.origin}/meetups/${id}`;
  const endpoint = `${app.origin}/api/meetups/${id}/photos`;
  await expect(await organizer.request.patch(`${app.origin}/api/meetups/${id}`, { data: { photosOpen: false } })).toBeOK();
  await uploader.setViewportSize({ width: 390, height: 700 });
  await uploader.goto(detail);
  await expect(uploader.getByRole('heading', { name: 'Trail photos' })).toBeVisible();
  await expect(uploader.getByRole('region', { name: 'Meetup Photos' })).toHaveCount(0);
  await organizer.goto(detail);
  const enable = organizer.getByRole('button', { name: 'Enable photo sharing' });
  await expect(enable).toBeEnabled();
  await enable.click();
  await expect(organizer.locator('.save-toast')).toContainText('Photo sharing enabled.');

  const gallery = uploader.getByRole('region', { name: 'Meetup Photos' });
  await expect(gallery.getByText('Crew-wide · Includes non-attendees and future members')).toBeVisible();
  const add = gallery.getByRole('button', { name: 'Add photo' });
  await add.click();
  const upload = uploader.getByRole('dialog', { name: 'Add photos' });
  const file = { name: 'trail.png', mimeType: 'image/png', buffer: Buffer.from(await uploader.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    canvas.getContext('2d')!.fillRect(0, 0, 32, 32);
    return canvas.toDataURL().split(',')[1];
  }), 'base64') };
  await upload.locator('input[type=file]').setInputFiles(file);
  await expect(upload.getByAltText('Preview of trail.png')).toBeVisible();
  const consent = upload.getByRole('checkbox');
  const share = upload.getByRole('button', { name: 'Share photos' });
  await expect(consent).not.toBeChecked();
  await expect(share).toBeDisabled();
  await consent.check();
  await upload.getByRole('button', { name: 'Remove trail.png' }).click();
  await upload.locator('input[type=file]').setInputFiles({ ...file, name: 'replacement.png' });
  await expect(upload.getByText('replacement.png', { exact: false })).toBeVisible();
  await expect(consent).not.toBeChecked();
  await consent.check();
  const attempts: string[] = [];
  let acknowledge!: () => void;
  const release = new Promise<void>(resolve => { acknowledge = resolve; });
  let committed!: () => void;
  const saved = new Promise<void>(resolve => { committed = resolve; });
  const uploadRoute = async (route: Route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    attempts.push(route.request().postDataJSON().clientId);
    if (attempts.length > 1) return route.continue();
    try { await route.fetch(); } finally { committed(); }
    await release;
    await route.fulfill({ status: 503, json: { message: 'The upload response was interrupted.' } });
  };
  await uploader.route(endpoint, uploadRoute);
  await share.click();
  await saved;
  try {
    await expect(share).toBeDisabled();
    await expect(share).toHaveText('Share photos');
  } finally {
    acknowledge();
  }
  await expect(upload.getByRole('alert')).toHaveText('The upload response was interrupted.');
  await share.click();
  await expect(uploader.locator('.save-toast')).toContainText('Photo shared.');
  await expect(upload).toHaveCount(0);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toBe(attempts[0]);
  await uploader.unroute(endpoint, uploadRoute);
  const trigger = gallery.getByRole('button', { name: /View photo/ }).first();
  await trigger.click();
  const viewer = uploader.getByRole('dialog', { name: 'Photo viewer' });
  await expect(viewer.getByAltText('Meetup photo enlarged')).toBeVisible();
  await uploader.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await add.click();
  await upload.locator('input[type=file]').setInputFiles(file);
  await expect(consent).not.toBeChecked();
  await consent.check();
  await share.click();
  const secondPhoto = gallery.getByRole('button', { name: /View photo 2/ });
  await expect(secondPhoto).toBeVisible();
  await organizer.getByRole('button', { name: 'Close uploads' }).click();
  await expect(gallery.getByText('Uploads closed')).toBeVisible();
  await expect(add).toHaveCount(0);
  await expect(trigger).toBeVisible();
  const organizerGallery = organizer.getByRole('region', { name: 'Meetup Photos' });
  const organizerPhotos = organizerGallery.getByRole('button', { name: /View photo/ });
  await expect(organizerPhotos).toHaveCount(2);
  await secondPhoto.click();
  await viewer.getByRole('button', { name: 'Remove photo' }).click();
  const ownRemoval = uploader.getByRole('alertdialog', { name: 'Remove your photo?' });
  await ownRemoval.getByRole('button', { name: 'Keep photo' }).click();
  await expect(viewer).toBeVisible();
  await viewer.getByRole('button', { name: 'Remove photo' }).click();
  await ownRemoval.getByRole('button', { name: 'Remove photo' }).click();
  await expect(uploader.locator('.save-toast')).toContainText('Photo removed.');
  await expect(viewer).toHaveCount(0);
  await expect(secondPhoto).toHaveCount(0);

  await expect(organizerPhotos).toHaveCount(1);
  await expect(organizerGallery.getByRole('button', { name: 'Remove photo' })).toHaveCount(0);
  await organizerGallery.getByRole('button', { name: 'Report', exact: true }).click();
  const report = organizer.getByRole('dialog', { name: 'Report photo' });
  await report.getByRole('textbox', { name: 'Reason (optional)' }).fill('Please take this down.');
  await report.getByRole('button', { name: 'Submit report' }).click();
  await expect(organizer.locator('.save-toast')).toContainText('Report submitted.');

  await page.goto(`${app.origin}/admin/reports`);
  await page.getByRole('button', { name: /Meetup photo.*Photo Uploader/i }).click();
  await expect(page.getByRole('heading', { name: 'Trail photos' })).toBeVisible();
  await expect(page.getByText('Please take this down.')).toBeVisible();
  await page.getByRole('button', { name: 'Remove photo…' }).click();
  const removal = page.getByRole('alertdialog', { name: 'Remove photo?' });
  await removal.getByLabel('Removal reason').selectOption('account_request');
  await removal.getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.locator('.save-toast')).toContainText('Photo removed.');
  await expect(page.getByText('Photo removed', { exact: true })).toBeVisible();
  await expect(page.getByAltText('Reported meetup photo')).toBeVisible();
  await expect(gallery).toHaveCount(0);
  await page.getByRole('button', { name: 'Resolve report' }).click();
  await expect(page.locator('.save-toast')).toContainText('Report resolved.');
});

app('meetup photo uploads bound the queue and retry only failed files', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Batch album', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  app.setMeetupStart(id, Date.now() - 60_000);
  const path = `${app.origin}/meetups/${id}`;
  const endpoint = `${app.origin}/api/meetups/${id}/photos`;
  await expect(await page.request.patch(`${app.origin}/api/meetups/${id}`, { data: { photosOpen: true } })).toBeOK();
  const bytes = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]);
  for (let index = 0; index < 8; index++) {
    await expect(await page.request.post(endpoint, {
      data: { photo: bytes, consent: true, clientId: `saved-${index}` },
    })).toBeOK();
  }
  await page.goto(path);
  const gallery = page.getByRole('region', { name: 'Meetup Photos' });
  await gallery.getByRole('button', { name: 'Add photo' }).click();
  const fileInput = page.locator('dialog input[type=file]');
  await expect(fileInput).toHaveAttribute('multiple', '');
  const upload = page.getByRole('dialog', { name: 'Add photos' });
  const file = (name: string, buffer = Buffer.from(bytes, 'base64')) => ({ name, mimeType: 'image/png', buffer });
  const first = file('first.png');
  const second = file('second.png');
  const consent = upload.getByRole('checkbox', { name: 'Everyone identifiable in these photos agreed to sharing with the whole crew.' });
  const share = upload.getByRole('button', { name: 'Share photos' });
  await fileInput.setInputFiles([first, second, file('excess.png')]);
  await expect(upload.getByRole('alert')).toHaveText('Choose up to 2 more photos.');
  await expect(share).toBeDisabled();
  await fileInput.setInputFiles([first, file('invalid.png', Buffer.from('invalid'))]);
  await expect(upload.getByText(/This photo could not be opened/)).toBeVisible();
  await consent.check();
  await upload.getByRole('button', { name: 'Remove invalid.png' }).click();
  await expect(consent).not.toBeChecked();
  await consent.check();
  await fileInput.setInputFiles(second);
  await expect(upload.getByAltText('Preview of second.png')).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect(share).toBeDisabled();

  const attempts: { clientId: string; consent: boolean }[] = [];
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const { clientId, consent } = route.request().postDataJSON();
    attempts.push({ clientId, consent });
    if (attempts.length !== 2) return route.continue();
    const committed = await route.fetch();
    await expect(committed).toBeOK();
    await route.fulfill({ status: 503, json: { message: 'Response lost. Try again.' } });
  });
  await consent.check();
  await share.click();
  await expect(upload.getByRole('status')).toHaveText('1 photo shared.');
  await expect(upload.getByText('Response lost. Try again.')).toBeVisible();
  await expect(upload.getByAltText('Preview of first.png')).toHaveCount(0);
  await expect(upload.getByAltText('Preview of second.png')).toBeVisible();
  await expect(consent).not.toBeChecked();
  await expect.poll(async () => (await (await page.request.get(endpoint)).json()).ownCount).toBe(10);
  await consent.check();
  await share.click();
  await expect(upload).toHaveCount(0);
  await expect(page.locator('.save-toast')).toContainText('2 photos shared.');
  expect(attempts).toHaveLength(3);
  expect(attempts[0].clientId).not.toBe(attempts[1].clientId);
  expect(attempts[2]).toEqual(attempts[1]);
  expect(attempts.every(attempt => attempt.consent)).toBe(true);
  await expect(gallery.getByRole('button', { name: /View photo/ })).toHaveCount(10);
  await expect(gallery.getByRole('button', { name: 'Add photo' })).toBeDisabled();
});

app('rescheduling during a meetup photo batch keeps failed files available to retry', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Rescheduled album', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const meetup = `${app.origin}/api/meetups/${id}`;
  const photos = `${meetup}/photos`;
  app.setMeetupStart(id, Date.now() - 60_000);
  await expect(await page.request.patch(meetup, { data: { photosOpen: true } })).toBeOK();
  await page.goto(`${app.origin}/meetups/${id}`);
  const gallery = page.getByRole('region', { name: 'Meetup Photos' });
  await gallery.getByRole('button', { name: 'Add photo' }).click();
  const upload = page.getByRole('dialog', { name: 'Add photos' });
  const bytes = await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png'));
  await upload.locator('input[type=file]').setInputFiles(['one.png', 'two.png'].map(name => ({ name, mimeType: 'image/png', buffer: bytes })));
  const consent = upload.getByRole('checkbox');
  const share = upload.getByRole('button', { name: 'Share photos' });
  await consent.check();
  const attempts: string[] = [];
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let committed = false;
  await page.route(photos, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts.push(route.request().postDataJSON().clientId);
    if (attempts.length !== 1) return route.continue();
    const response = await route.fetch();
    await expect(response).toBeOK();
    committed = true;
    await held;
    await route.fulfill({ response });
  });
  await share.click();
  try {
    await expect.poll(() => committed).toBe(true);
    app.setMeetupStart(id, Date.now() + 60_000);
    await expect(await page.request.patch(meetup, { data: { title: 'Moved album' } })).toBeOK();
    await expect(gallery).toHaveCount(0);
    await expect(upload.getByRole('alert')).toHaveText('Photo sharing is available once the confirmed meetup starts.');
  } finally {
    release();
  }
  await expect(upload.getByRole('status')).toHaveText('1 photo shared.');
  await expect(upload.getByRole('listitem').filter({ hasText: 'two.png' }).getByRole('alert'))
    .toHaveText('Photo sharing is available once the confirmed meetup starts.');
  await expect(share).toBeDisabled();

  app.setMeetupStart(id, Date.now() - 60_000);
  await expect(await page.request.patch(meetup, { data: { title: 'Album started' } })).toBeOK();
  await consent.check();
  await share.click();
  await expect(upload).toHaveCount(0);
  expect(attempts).toHaveLength(3);
  expect(attempts[2]).toBe(attempts[1]);
  await expect(gallery.getByRole('button', { name: /View photo/ })).toHaveCount(2);
});

app('leaving a meetup stops the remaining photo uploads', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Leave upload', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  const { id } = await created.json();
  app.setMeetupStart(id, Date.now() - 60_000);
  const endpoint = `${app.origin}/api/meetups/${id}/photos`;
  await expect(await page.request.patch(`${app.origin}/api/meetups/${id}`, { data: { photosOpen: true } })).toBeOK();
  await page.goto(`${app.origin}/meetups/${id}`);
  await page.getByRole('button', { name: 'Add photo' }).click();
  const bytes = await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png'));
  await page.locator('dialog input[type=file]').setInputFiles(['one.png', 'two.png'].map(name => ({ name, mimeType: 'image/png', buffer: bytes })));
  const upload = page.getByRole('dialog', { name: 'Add photos' });
  await upload.getByRole('checkbox').check();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let attempts = 0;
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    attempts++;
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
  });
  await upload.getByRole('button', { name: 'Share photos' }).click();
  await expect(upload.getByRole('status')).toHaveText('Uploading 1 of 2…');
  await expect.poll(() => attempts).toBe(1);
  await page.evaluate(() => { history.pushState({}, '', '/meetups'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(upload).toHaveCount(0);
  const finished = page.waitForResponse(response => response.url() === endpoint && response.request().method() === 'POST');
  release();
  await finished;
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  expect(attempts).toBe(1);
  await expect.poll(async () => (await (await page.request.get(endpoint)).json()).ownCount).toBe(1);
});

app('a meetup photo shares to Crew and direct chat and follows source removal', async ({ app, page, appBrowser }) => {
  await expect(await page.request.post(app.origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const peer = await appBrowser.newPage();
  await createViewer(page, peer, app.origin, 'chat-photo-peer', 'Chat Photo Peer');
  const { id: peerId } = await (await peer.request.get(app.origin + '/api/me')).json();
  const created = await page.request.post(app.origin + '/api/meetups', { data: {
    title: 'Trail album', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
  } });
  await expect(created).toBeOK();
  const { id: meetupId } = await created.json();
  app.setMeetupStart(meetupId, Date.now() - 60_000);
  const path = '/meetups/' + meetupId;
  await expect(await page.request.patch(app.origin + '/api' + path, { data: { photosOpen: true } })).toBeOK();
  const bytes = await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png'));
  const uploaded = await page.request.post(app.origin + '/api' + path + '/photos', {
    data: { photo: bytes.toString('base64'), consent: true, clientId: 'chat-photo' },
  });
  await expect(uploaded).toBeOK();
  const { id: photoId } = await uploaded.json();
  await page.goto(app.origin + path);
  const gallery = page.getByRole('region', { name: 'Meetup Photos' });
  const share = gallery.getByRole('button', { name: 'Share to Chat' });
  const picker = page.getByRole('dialog', { name: 'Share to Chat' });
  await share.click();
  await expect(picker.getByLabel('Conversation')).toHaveValue('crew');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(share).toBeFocused();
  await share.click();
  const shareBodies: { clientId: string }[] = [];
  await page.route('**/api/chat/crew/messages', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    shareBodies.push(route.request().postDataJSON());
    if (shareBodies.length !== 1) return route.continue();
    await route.fetch();
    await route.fulfill({ status: 503, json: { message: 'Response lost. Try again.' } });
  });
  await picker.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(picker.getByRole('alert')).toHaveText('Response lost. Try again.');
  await picker.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page).toHaveURL(app.origin + '/chat');
  expect(shareBodies).toHaveLength(2);
  expect(shareBodies[0]).toEqual(shareBodies[1]);
  const card = (tab: Page) => tab.locator('.chat-meetup-card').filter({ hasText: 'Meetup photo' });
  await expect(card(page)).toHaveCount(1);
  await expect(card(page).getByText('Trail album')).toBeVisible();
  await expect(card(page).getByRole('group', { name: /RSVP/i })).toHaveCount(0);
  await page.route(`**/api${path}/photos/${photoId}/image`, route => route.abort(), { times: 1 });
  await page.reload();
  await expect(card(page).getByRole('button', { name: 'Retry photo' })).toBeVisible();
  await card(page).getByRole('button', { name: 'Retry photo' }).click();
  await expect.poll(() => card(page).getByRole('img').evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  const now = Date.now();
  await page.clock.install({ time: new Date(now) });
  app.setMeetupStart(meetupId, now + 60_000);
  await expect(await page.request.patch(app.origin + '/api' + path, { data: { title: 'Rescheduled trail album' } })).toBeOK();
  await expect(card(page).getByText('Photo unavailable')).toBeVisible();
  await expect(card(page).getByRole('img')).toHaveCount(0);
  app.setMeetupStart(meetupId, now - 60_000);
  await page.clock.fastForward(60_000);
  await expect(card(page).getByRole('img')).toBeVisible();
  const galleryLink = card(page).getByRole('link', { name: 'View meetup photos' });
  await expect(galleryLink).toHaveAttribute('href', path + '#meetup-photo-' + photoId);
  const imageLink = card(page).getByRole('link', { name: 'View shared meetup photo: Rescheduled trail album' });
  await expect(imageLink).toHaveAttribute('href', path + '#meetup-photo-' + photoId);
  await imageLink.focus();
  await expect(imageLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(app.origin + path + '#meetup-photo-' + photoId);
  await expect(gallery.getByRole('button', { name: /^View photo 1/ })).toBeFocused();
  await page.goto(app.origin + '/chat');
  await expect(card(page)).toBeVisible();
  const galleryLinkAgain = card(page).getByRole('link', { name: 'View meetup photos' });
  await galleryLinkAgain.click();
  const view = gallery.getByRole('button', { name: /^View photo 1/ });
  await expect(view).toBeFocused();
  await view.click();
  const viewer = page.getByRole('dialog', { name: 'Photo viewer' });
  const viewerShare = viewer.getByRole('button', { name: 'Share to Chat' });
  await viewerShare.click();
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await expect(viewer).toBeVisible();
  await expect(viewerShare).toBeFocused();
  await viewerShare.click();
  await picker.getByLabel('Conversation').selectOption(String(peerId));
  await picker.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page).toHaveURL(app.origin + '/chat/dm/' + peerId);
  await expect(card(page).getByRole('img')).toBeVisible();
  const { id: adminId } = await (await page.request.get(app.origin + '/api/me')).json();
  await peer.setViewportSize({ width: 390, height: 760 });
  await peer.goto(app.origin + '/chat/dm/' + adminId);
  await expect(card(peer).getByRole('img')).toBeVisible();
  const dimensions = await card(peer).getByRole('img').evaluate(image => {
    const style = getComputedStyle(image);
    return { fit: style.objectFit, radius: style.borderTopLeftRadius, right: image.getBoundingClientRect().right };
  });
  expect(dimensions).toMatchObject({ fit: 'contain' });
  expect(parseFloat(dimensions.radius)).toBeGreaterThan(0);
  expect(dimensions.right).toBeLessThanOrEqual(390);
  const message = peer.locator('.chat-message').filter({ has: card(peer) });
  await message.hover();
  await message.getByRole('button', { name: 'Message actions' }).click();
  await peer.getByRole('dialog', { name: 'Message Actions' }).getByRole('button', { name: 'Report' }).click();
  const report = peer.getByRole('dialog', { name: 'Report Message' });
  await report.getByRole('button', { name: 'Submit Report' }).click();
  await expect(peer.locator('.save-toast')).toContainText('Report submitted.');
  await page.goto(app.origin + '/admin/reports');
  await page.getByRole('button', { name: /Private Message/ }).click();
  await expect(page.getByAltText('Reported meetup photo')).toBeVisible();
  await page.getByRole('button', { name: 'Remove photo…' }).click();
  const removal = page.getByRole('alertdialog', { name: 'Remove photo?' });
  await removal.getByLabel('Removal reason').selectOption('account_request');
  await removal.getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.getByText('Photo removed', { exact: true })).toBeVisible();
  await expect(page.getByAltText('Reported meetup photo')).toBeVisible();
  await expect(card(peer).getByText('Photo unavailable')).toBeVisible();
  await expect(card(peer).getByRole('img')).toHaveCount(0);
  await card(peer).getByRole('link', { name: 'View meetup photos' }).click();
  const peerGallery = peer.getByRole('region', { name: 'Meetup Photos' });
  await expect(peerGallery).toBeVisible();
  await expect(peerGallery.getByRole('heading', { name: 'Meetup Photos' })).toBeFocused();
  await expect(await peer.request.post(app.origin + '/api' + path + '/photos', {
    data: { photo: bytes.toString('base64'), consent: true, clientId: 'before-account-deletion' },
  })).toBeOK();
  await page.goto(app.origin + path);
  await page.getByRole('button', { name: 'View photo 1 by Chat Photo Peer' }).click();
  await expect(page.getByRole('dialog', { name: 'Photo viewer' })).toBeVisible();
  await expect(await peer.request.delete(app.origin + '/api/me', { data: { currentPassword: password } })).toBeOK();
  await expect(page.getByRole('dialog', { name: 'Photo viewer' })).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Meetup Photos' }).getByRole('button', { name: /^View photo/ })).toHaveCount(0);
});

app('removing the final closed-collection photo restores focus outside the hidden gallery', async ({ app, page, appBrowser }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using uploader = await appBrowser.newPage();
  await createViewer(page, uploader, app.origin, 'last-photo-owner', 'Last Photo Owner');
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Final photo', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  app.setMeetupStart(id, Date.now() - 60_000);
  const endpoint = `${app.origin}/api/meetups/${id}`;
  await expect(await page.request.patch(endpoint, { data: { photosOpen: true } })).toBeOK();
  const photo = await uploader.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 2;
    return canvas.toDataURL().split(',')[1];
  });
  await expect(await uploader.request.post(`${endpoint}/photos`, { data: { photo, consent: true, clientId: 'last' } })).toBeOK();
  await expect(await page.request.patch(endpoint, { data: { photosOpen: false } })).toBeOK();
  await uploader.goto(`${app.origin}/meetups/${id}`);
  await uploader.getByRole('button', { name: 'View photo 1 by Last Photo Owner' }).click();
  await uploader.getByRole('dialog', { name: 'Photo viewer' }).getByRole('button', { name: 'Remove photo' }).click();
  await uploader.getByRole('alertdialog', { name: 'Remove your photo?' }).getByRole('button', { name: 'Remove photo' }).click();
  await expect(uploader.getByRole('region', { name: 'Meetup Photos' })).toHaveCount(0);
  await expect(uploader.getByRole('link', { name: '← Meetups', exact: true })).toBeFocused();
});

app('full meetup photo collections preserve the gallery and disable adding', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title: 'Full collection', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  app.setMeetupStart(id, Date.now() - 60_000);
  await page.route(`**/api/meetups/${id}/photos`, route => route.fulfill({ json: {
    photosOpen: true, ownCount: 10, items: Array.from({ length: 100 }, (_, index) => ({
      id: index + 1, uploaderId: 1, displayName: 'Crew member', createdAt: Date.now(), photoUrl: `/api/meetups/${id}/photos/${index + 1}/image`, canRemove: true,
    })),
  } }));
  await page.goto(`${app.origin}/meetups/${id}`);
  const gallery = page.getByRole('region', { name: 'Meetup Photos' });
  await expect(gallery.getByText('100 / 100', { exact: true })).toBeVisible();
  await expect(gallery.getByRole('button', { name: 'Add photo' })).toBeDisabled();
  await expect(gallery.getByText(/100-photo limit/)).toBeVisible();
  await expect(gallery.getByRole('button', { name: /View photo/ })).toHaveCount(100);
});

app('creators can reschedule confirmed meetups and admins can edit their details or delete them', async ({ app, page, appBrowser: browser }) => {
  const creator = await browser.newPage();
  const viewer = await browser.newPage();
  const title = 'Weekend games';
  const description = 'Bring a game to share.';
  const startDate = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const endDate = new Date(Date.now() + 8 * 86_400_000).toISOString().slice(0, 10);
  const thirdDate = new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10);
  try {
    await page.goto(`${app.origin}/meetups`);
    await signIn(page, username);
    await expect(page.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
    await createViewer(page, creator, app.origin, 'meetup-creator', 'Meetup Creator');
    await createViewer(page, viewer, app.origin, 'meetup-viewer', 'Meetup Viewer');
    for (const account of [page, viewer]) {
      await account.goto(`${app.origin}/free-time`);
      await saveWindow(account, startDate, '13:00', '14:00');
    }

    const created = await creator.request.post(`${app.origin}/api/meetups`, {
      data: { title, description, meetingSpot: 'The library', startDate, endDate, durationMinutes: 60 },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    const path = `/meetups/${id}`;
    const detail = `${app.origin}${path}`;
    const api = `${app.origin}/api${path}`;
    await creator.goto(detail);
    await expect(creator.getByRole('heading', { name: title })).toBeVisible();
    const creatorEdit = creator.getByRole('button', { name: 'Edit meetup' });
    await openMeetupMenu(creator);
    await expect(creatorEdit).toBeVisible();
    await creatorEdit.click();
    const edit = creator.getByRole('dialog', { name: 'Edit Meetup' });
    await expect(edit.getByLabel('Title')).toHaveValue(title);
    await expect(edit.getByLabel('Description')).toHaveValue(description);
    await expect(edit.getByLabel('Location name')).toHaveValue('The library');
    await edit.getByLabel('Location address').fill('10 Park Avenue');
    await expect(edit.getByLabel('Date')).toHaveValue(startDate);
    await expect(edit.getByLabel('Duration (minutes)')).toHaveValue('60');
    await edit.getByLabel('Title').fill('Weekend board games');
    await edit.getByLabel('Description').fill('  Bring your favorite board game.  ');
    await edit.getByRole('button', { name: 'Save changes' }).click();
    await expect(edit).toBeHidden();
    await expect(creator.getByRole('status').filter({ hasText: 'Meetup saved.' })).toBeVisible();
    await expect(creator.getByRole('heading', { name: 'Weekend board games' })).toBeVisible();
    const editedDescription = creator.getByRole('paragraph').filter({ hasText: /^Bring your favorite board game\.$/ });
    await expect(editedDescription).toBeVisible();
    expect(await (await creator.request.get(api)).json()).toMatchObject({
      startDate, endDate, description: 'Bring your favorite board game.', meetingAddress: '10 Park Avenue',
    });

    await viewer.goto(detail);
    await expect(viewer.getByRole('heading', { name: 'Weekend board games' })).toBeVisible();
    const managementButtons = viewer.getByRole('button', { name: /^(Edit|Delete) meetup$/i });
    await expect(managementButtons).toHaveCount(0);
    const { id: viewerId } = await (await viewer.request.get(`${app.origin}/api/me`)).json();
    for (const isAdmin of [true, false]) {
      await expect(await page.request.patch(`${app.origin}/api/admin/members/${viewerId}`, { data: { isAdmin } })).toBeOK();
      await viewer.getByRole('main').getByRole('link', { name: /Meetups/ }).click();
      await viewer.getByRole('link', { name: /Weekend board games/ }).click();
      await expect(viewer.getByRole('heading', { name: 'Weekend board games' })).toBeVisible();
      await openMeetupMenu(viewer);
      await expect(managementButtons).toHaveCount(isAdmin ? 2 : 0);
      await viewer.keyboard.press('Escape');
    }
    await openFreeTime(creator);
    await saveWindow(creator, startDate, '13:00', '14:00');
    const newWindow = await creator.evaluate(date => ({
      start: new Date(`${date}T13:00:00`).toISOString(), end: new Date(`${date}T14:00:00`).toISOString(),
    }), thirdDate);
    await expect(await creator.request.patch(`${app.origin}/api/me/availability`, {
      data: { add: [newWindow], remove: [] },
    })).toBeOK();
    await creator.goto(detail);
    await pickListedTime(creator);
    await planButton(creator).click();
    await expect(creator).toHaveURL(`${app.origin}/meetups`);
    await creator.getByRole('link', { name: /Weekend board games/ }).click();
    const confirm = creator.getByRole('button', { name: 'Confirm this time' });
    await expect(confirm).toBeVisible();
    await viewer.reload();
    const reply = viewer.getByRole('button', { name: 'Yes', exact: true });
    await reply.click();
    await expect(reply).toHaveAttribute('aria-pressed', 'true');
    await confirm.click();
    const confirmation = creator.getByRole('alertdialog');
    await expect(confirmation.getByLabel('Location name')).toHaveValue('The library');
    await expect(confirmation.getByLabel('Location address')).toHaveValue('10 Park Avenue');
    await confirmation.getByLabel('Location name').fill('Library north doors');
    await expect(await page.request.patch(api, { data: { meetingAddress: '11 Park Avenue' } })).toBeOK();
    await expect(confirmation.getByLabel('Location address')).toHaveValue('11 Park Avenue');
    await expect(confirmation.getByLabel('Location name')).toHaveValue('Library north doors');
    await creator.route(`${api}/confirm`, async route => {
      // Let the admin change the location after the creator submits confirmation.
      await expect(await page.request.patch(api, { data: { meetingSpot: 'Library north doors', meetingAddress: '12 Park Avenue' } })).toBeOK();
      await route.continue();
    }, { times: 1 });
    await confirmation.getByRole('button', { name: 'Confirm this time' }).click();
    await creator.getByRole('button', { name: 'Calendar', exact: true }).click();
    const calendar = creator.getByRole('link', { name: 'Add to Google Calendar' });
    await expect(calendar).toBeVisible();
    expect(await (await page.request.get(api)).json()).toMatchObject({ meetingSpot: 'Library north doors', meetingAddress: '12 Park Avenue' });
    expect(new URL((await calendar.getAttribute('href'))!).searchParams.get('location')).toBe('Library north doors, 12 Park Avenue');
    const download = await creator.getByRole('link', { name: 'Download for Apple Calendar' }).getAttribute('href');
    expect(decodeURIComponent(download!)).toContain('LOCATION:Library north doors\\, 12 Park Avenue\r\n');

    await page.goto(detail);
    await openMeetupMenu(page);
    await page.getByRole('link', { name: 'Duplicate meetup' }).click();
    await expect(page.getByRole('heading', { name: 'Duplicate Meetup', exact: true })).toBeVisible();

    // Another member's details edit updates the creator's confirmed view.
    await page.goto(detail);
    await openMeetupMenu(page);
    await page.getByRole('button', { name: 'Edit meetup' }).click();
    const adminEdit = page.getByRole('dialog', { name: 'Edit Meetup' });
    await adminEdit.getByLabel('Description').clear();
    await adminEdit.getByLabel('Location name').fill('The park');
    await adminEdit.getByRole('button', { name: 'Save changes' }).click();
    await expect(creator.getByText('The park', { exact: true })).toBeVisible();
    await expect(editedDescription).toHaveCount(0);
    await expect(calendar).toBeVisible();

    await openMeetupMenu(page);
    await page.getByRole('button', { name: 'Edit meetup' }).click();
    await expect(adminEdit.getByText(/under Reschedule meetup/)).toBeVisible();
    await expect(adminEdit.getByLabel('Date', { exact: true })).toHaveCount(0);
    await adminEdit.getByRole('button', { name: 'Cancel' }).click();
    await expect(adminEdit).toBeHidden();
    // The administrator has not replied, so their Calendar is in the menu.
    await openMeetupMenu(page);
    await expect(page.getByRole('link', { name: 'Add to Google Calendar' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Reschedule meetup' })).toHaveCount(0);
    await creator.getByRole('button', { name: 'Reschedule meetup' }).click();
    const reschedule = creator.getByRole('region', { name: 'Reschedule Meetup' });
    await reschedule.getByLabel('What day?', { exact: true }).fill(thirdDate);
    const suggestion = reschedule.getByRole('region', { name: 'Selected dates' }).locator('.time-option');
    await expect(suggestion.getByText('2 fewer people available')).toBeVisible();
    await suggestion.getByRole('radio').check();
    const suggestedPropose = planButton(reschedule);
    await expect(suggestedPropose).toHaveText(/^Propose .+ 1:00 PM$/);
    await expect(suggestedPropose).toBeEnabled();
    for (const width of [1280, 390]) {
      await creator.setViewportSize({ width, height: 844 });
      const button = await boundingBox(suggestedPropose);
      expect(button.height).toBeGreaterThanOrEqual(44);
    }
    await expect(suggestion.getByText('0 newly available · 2 no longer available')).toBeVisible();
    await expect(suggestion.getByText('Yes replies kept').locator('..').getByText('0', { exact: true })).toBeVisible();
    await expect(suggestion.getByText('Yes replies need reconfirmation').locator('..').getByText('1', { exact: true })).toBeVisible();
    await expect(suggestion.getByText('2 people will need to reply in total')).toBeVisible();
    await typeTime(reschedule, '13:00');
    const exactImpact = reschedule.getByRole('status').filter({ hasText: '1 of 3 available for the full 1 hour' });
    await expect(exactImpact.getByText('2 fewer people available')).toBeVisible();
    await expect(exactImpact.getByText('Yes replies need reconfirmation').locator('..').getByText('1', { exact: true })).toBeVisible();
    await expect(exactImpact.getByText('2 people will need to reply in total')).toBeVisible();
    await planButton(reschedule).click();
    await expect(creator).toHaveURL(`${app.origin}/meetups`);
    await expect(viewer.getByText('Awaiting your reply')).toBeVisible();
    await expect(viewer.getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const updated = await (await page.request.get(api)).json();
    expect(updated).toMatchObject({ startDate: thirdDate, endDate: thirdDate, confirmedStart: null, meetingSpot: 'The park' });
    expect(updated.proposedStart.slice(0, 10)).toBe(thirdDate);

    await openMeetupMenu(page);
    await page.getByRole('button', { name: 'Delete meetup' }).click();
    const deletion = page.getByRole('alertdialog', { name: 'Delete meetup' });
    await expect(deletion.getByText(/Weekend board games/)).toBeVisible();
    await deletion.getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('heading', { name: 'Weekend board games' })).toBeVisible();
    await openMeetupMenu(page);
    await page.getByRole('button', { name: 'Delete meetup' }).click();
    await deletion.getByRole('combobox', { name: 'Reason' }).selectOption('account_request');
    await deletion.getByRole('button', { name: 'Delete meetup' }).click();
    await expect(page).toHaveURL(`${app.origin}/meetups`);
    await expect(page.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
    await expect(page.getByRole('region', { name: 'No Upcoming Meetups' })).toBeVisible();
    await expect(viewer.getByRole('alert')).toHaveText(/meetup.*found/i);
    await page.goto(`${app.origin}/admin/activity`);
    const removal = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Meetup removed' }) });
    await expect(removal).toContainText('Account request');
    await expect(viewer.getByRole('heading', { name: 'Weekend board games' })).toHaveCount(0);
  } finally {
    await Promise.all([creator.close(), viewer.close()]);
  }
});

app('nearby dates keep previous choices visible and disabled while updating drafts', async ({ app, page }) => {
  const { origin } = app;
  const date = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const requested = date(7);
  const nearby = date(8);
  const changedDate = date(9);
  const title = 'Meet on a nearby date';
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/free-time`);
  await saveWindow(page, nearby, '13:00', '14:30');
  await page.goto(`${origin}/meetups/new`);
  await page.getByLabel('What are we doing?', { exact: true }).fill(title);
  await page.getByLabel('What day?', { exact: true }).fill(requested);
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  const results = page.getByRole('region', { name: 'Nearby Dates' });
  const nearbyTime = results.getByRole('radio');
  const propose = planButton(page);
  await page.getByRole('radio', { name: 'Other', exact: true }).check({ force: true });
  const duration = page.getByLabel('Duration (minutes)', { exact: true });
  await nearbyTime.check();
  const priorHeight = (await boundingBox(results)).height;

  const requestedLonger = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route(`${origin}/api/meetups/time-options`, async route => {
    const body = route.request().postDataJSON();
    if (body.nearby && body.durationMinutes === 100) {
      requestedLonger.resolve();
      await release.promise;
    }
    await route.continue();
  });
  try {
    await duration.fill('100');
    await requestedLonger.promise;
    await expect(nearbyTime).toBeVisible();
    await expect(nearbyTime).toBeDisabled();
    await expect(propose).toBeDisabled();
    expect((await boundingBox(results)).height).toBe(priorHeight);
  } finally {
    release.resolve();
  }
  await expect(results.getByText(/no nearby times/i)).toBeVisible();
  await expect(page.getByText('The time you picked no longer applies. Pick a time again.')).toBeVisible();
  await duration.fill('60');
  await nearbyTime.check();
  await propose.click();
  await expect(page).toHaveURL(`${origin}/meetups`);
  const meetup = page.getByRole('link', { name: new RegExp(title) });
  await meetup.click();
  const endpoint = page.url().replace('/meetups/', '/api/meetups/');
  const added = await (await page.request.get(endpoint)).json();
  expect(added).toMatchObject({ startDate: requested, endDate: requested, proposalVersion: 1 });
  expect(added.proposedStart.slice(0, 10)).toBe(nearby);

  await page.getByRole('button', { name: 'Propose another time' }).click();
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await expect(results.getByText(/no other nearby times/i)).toBeVisible();
  await page.getByLabel('What day?', { exact: true }).fill(changedDate);
  await page.getByRole('radio', { name: 'Other', exact: true }).check({ force: true });
  await duration.fill('75');
  await expect(results.getByText('1 of 1 free', { exact: true })).toBeVisible();
  await nearbyTime.check();
  await propose.click();
  await expect(page).toHaveURL(`${origin}/meetups`);
  expect(await (await page.request.get(endpoint)).json()).toMatchObject({ startDate: changedDate, endDate: changedDate,
    durationMinutes: 75, proposalVersion: 2, proposedStart: added.proposedStart });
});

app('nearby dates load with the organizer’s time chooser and can be proposed', async ({ app, page }) => {
  const title = 'A nearby meetup';
  const requested = new Date(Date.now() + 7 * 86_400_000);
  const date = requested.toISOString().slice(0, 10);
  const nearby = new Date(requested.getTime() + 86_400_000).toISOString().slice(0, 10);
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const created = await page.request.post(`${app.origin}/api/meetups`, {
    data: { title, meetingSpot: 'Library lobby', startDate: date, endDate: date, durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const { id } = await created.json();
  const path = `/meetups/${id}`;
  let unavailable = true;
  await page.route(`**/api${path}/time-options`, route => {
    if (!unavailable || !route.request().postDataJSON().nearby) return route.fallback();
    unavailable = false;
    return route.fulfill({ status: 503, json: { message: 'Nearby dates are temporarily unavailable.' } });
  });
  await page.goto(`${app.origin}${path}`);

  const results = page.getByRole('region', { name: 'Nearby Dates' });
  // With no saved free time there is nothing near to suggest, so the time field is open instead.
  await expect(page.getByLabel('Start time', { exact: true })).toBeVisible();
  await expect(results).toHaveCount(0);
  await openFreeTime(page);
  await saveWindow(page, new Date(requested.getTime() + 30 * 86_400_000).toISOString().slice(0, 10), '13:00', '14:00');
  await page.goto(`${app.origin}${path}`);
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await expect(results.getByRole('alert')).toHaveText(/Nearby dates are temporarily unavailable/);
  await results.getByRole('button', { name: 'Try again' }).click();
  await expect(results.getByText(/no nearby times/i)).toBeVisible();

  await expect(await page.request.patch(app.origin + '/api/me/availability', {
    data: { add: [{ start: `${nearby}T20:00:00.000Z`, end: `${nearby}T21:00:00.000Z` }], remove: [] },
  })).toBeOK();
  await page.goto(`${app.origin}${path}`);
  await expect(page.getByRole('region', { name: 'Selected dates' }).getByRole('radio')).toHaveCount(0);
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await expect(results.getByText('1 of 1 free', { exact: true })).toBeVisible();
  await results.getByRole('radio').check();
  await planButton(page).click();
  await expect(page).toHaveURL(`${app.origin}/meetups`);
  await page.getByRole('link', { name: new RegExp(title) }).click();
  const replace = page.getByRole('button', { name: 'Propose another time' });
  await expect(replace).toBeVisible();
  await expect(results).toHaveCount(0);
  await replace.click();
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await expect(results.getByText('No other nearby times fit your saved availability for the full meetup.')).toBeVisible();
  await expect(results.getByRole('radio')).toHaveCount(0);
  await page.getByRole('button', { name: 'Confirm this time' }).click();
  const confirmation = page.getByRole('alertdialog');
  const location = confirmation.getByRole('textbox', { name: 'Location name' });
  await expect(location).toHaveValue('Library lobby');
  await location.clear();
  await confirmation.getByRole('button', { name: 'Confirm this time', exact: true }).click();
  const nearbyHeading = new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric',
  }).format(new Date(`${nearby}T00:00:00Z`));
  await expect(page.getByRole('heading', { name: nearbyHeading, exact: true })).toBeVisible();
  await expect(page.getByLabel('Meetup link')).toHaveCount(0);
  await expect(results).toHaveCount(0);
  const saved = await (await page.request.get(`${app.origin}/api${path}`)).json();
  expect(saved).toMatchObject({ startDate: date, endDate: date, meetingSpot: null });
  expect(saved.confirmedStart.slice(0, 10)).toBe(nearby);
});

app('Chat sounds default on and save on this device with push denied', async ({ page, app }) => {
  const { origin } = app;
  await page.addInitScript(() => Object.defineProperty(Notification, 'permission', { value: 'denied' }));
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/profile#notifications`);
  const sounds = page.getByRole('group', { name: 'Chat', exact: true }).getByRole('switch', { name: 'Chat sounds' });
  await expect(sounds).toBeChecked();
  await expect(sounds).toBeEnabled();
  await sounds.click();
  await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Chat sounds turned off.');
  await page.reload();
  await expect(sounds).toBeVisible();
  await expect(sounds).not.toBeChecked();
  await sounds.click();
  await page.reload();
  await expect(sounds).toBeChecked();
});

app('chat sounds play for live incoming unmuted messages in hidden and unfocused tabs', async ({ page, app, appBrowser }) => {
  const { origin } = app;
  const pageErrors: Error[] = [];
  page.on('pageerror', error => pageErrors.push(error));
  await page.addInitScript(() => {
    const audio = window.testChatAudio = { starts: 0, resumeAttempts: 0 };
    Object.defineProperty(window, 'AudioContext', { value: class {
      state = 'suspended';
      currentTime = 0;
      destination = {};
      async resume() {
        if (++audio.resumeAttempts === 1) throw new DOMException('Autoplay blocked', 'NotAllowedError');
        this.state = 'running';
      }
      createGain() {
        return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
      }
      createOscillator() {
        return { frequency: {}, connect() {}, addEventListener() {}, start() { audio.starts++; }, stop() {} };
      }
      async close() { this.state = 'closed'; }
    } });
  });
  const readAudio = () => page.evaluate(() => window.testChatAudio);
  const start = Date.now();
  let now = start;
  const advance = async (ms: number) => page.clock.setFixedTime(now += ms);
  await advance(0);
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const peer = await appBrowser.newContext();
  try {
    await createViewer(page, peer, origin, 'sound-peer');
    const path = `${origin}/api/chat/crew/messages`;
    const send = async (body: string, sender = peer) => {
      const posted = await sender.request.post(path, { data: { body, clientId: body.replaceAll(' ', '-') } });
      await expect(posted).toBeOK();
      return (await posted.json()).id;
    };
    const log = page.getByRole('log');
    const seen = (body: string) => expect(log.getByText(body, { exact: true })).toBeVisible();
    const received = async (body: string, tones: number) => {
      const id = await send(body);
      await seen(body);
      await expect.poll(async () => (await readAudio()).starts).toBe(tones);
      return id;
    };
    const historyId = await send('Older history');
    await page.goto(`${origin}/chat`);
    await seen('Older history');
    await expect(page.getByText('Reconnecting to chat…')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => document.hasFocus() && document.visibilityState === 'visible')).toBe(true);
    const composer = page.getByRole('textbox', { name: 'Message', exact: true });
    await received('Before any gesture', 0);
    await composer.click();
    await received('While autoplay blocked', 0);
    await composer.click();
    expect(await readAudio()).toEqual({ starts: 0, resumeAttempts: 2 });

    await received('First audible message', 1);
    await advance(4999);
    await received('Burst message', 1);
    await advance(1);
    await advance(0);
    expect((await readAudio()).starts).toBe(1);
    await received('After cooldown', 2);
    await advance(5000);

    await send('My own message', page.context());
    await seen('My own message');
    await expect(await peer.request.patch(`${path}/${historyId}`, {
      data: { body: 'Edited history' },
    })).toBeOK();
    await seen('Edited history');
    expect((await readAudio()).starts).toBe(2);

    const mute = `${origin}/api/chat/crew/mute`;
    await expect(await page.request.put(mute, { data: { ownerId: 1, muted: true } })).toBeOK();
    await received('Muted message', 2);
    await expect(await page.request.put(mute, { data: { ownerId: 1, muted: false } })).toBeOK();
    await page.evaluate(() => Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false }));
    await received('Unfocused message', 3);
    await advance(5000);
    await page.evaluate(() => Reflect.deleteProperty(document, 'hasFocus'));
    await page.evaluate(() => Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' }));
    await received('Hidden message', 4);
    await advance(5000);
    await page.evaluate(() => Reflect.deleteProperty(document, 'visibilityState'));
    await received('Unmuted foreground message', 5);

    await page.goto(`${origin}/profile#notifications`);
    await page.getByRole('switch', { name: 'Chat sounds' }).click();
    await page.getByRole('link', { name: 'Chat', exact: true }).click();
    await seen('Unmuted foreground message');
    expect(await readAudio()).toEqual({ starts: 0, resumeAttempts: 2 });
    await advance(5000);
    await received('Message with sounds off', 0);
    expect(pageErrors).toEqual([]);
  } finally {
    await peer.close();
  }
});

app('chat sound is shared by open tabs and visible web push notifications', async ({ page, context, app, appBrowser }) => {
  const { origin } = app;
  await context.addInitScript(() => {
    window.testChatAudio = { starts: 0, resumeAttempts: 0 };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      start.apply(this, args);
      window.testChatAudio.starts++;
    };
  });

  let hold: ((send: () => void, soundId: string) => void) | undefined;
  let observe: ((soundId: string) => void) | undefined;
  await context.routeWebSocket(url => url.pathname === '/api/chat/socket.io/', socket => {
    const server = socket.connectToServer();
    server.onMessage(message => {
      if (typeof message === 'string' && message.startsWith('42["chat:incoming",')) {
        const [, soundId] = JSON.parse(message.slice(2));
        observe?.(soundId);
        if (hold) return hold(() => socket.send(message), soundId);
      }
      socket.send(message);
    });
  });

  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const peer = await appBrowser.newContext();
  await createViewer(page, peer, origin, 'push-sound-peer');
  await using otherTab = await context.newPage();
  const cdp = await context.newCDPSession(page);
  const registrationId = new Promise<string>(resolve => {
    cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => {
      const registration = registrations.find(({ scopeURL, isDeleted }) => scopeURL === `${origin}/` && !isDeleted);
      if (registration) resolve(registration.registrationId);
    });
  });
  await cdp.send('ServiceWorker.enable');

  for (const tab of [page, otherTab]) {
    await tab.goto(`${origin}/chat`);
    await expect(tab.getByText('Reconnecting to chat…')).toHaveCount(0);
    await tab.getByRole('textbox', { name: 'Message', exact: true }).click();
  }
  await page.evaluate(async () => {
    await navigator.serviceWorker.register('/notification-worker.js');
    await navigator.serviceWorker.ready;
  });
  const id = await registrationId;
  type NotificationCapture = { registration: ServiceWorkerRegistration; shown: NotificationOptions[] };
  const worker = context.serviceWorkers()[0];
  await worker.evaluate(() => {
    const scope = self as unknown as NotificationCapture;
    scope.shown = [];
    scope.registration.showNotification = async (_title, options) => { scope.shown.push(options ?? {}); };
  });
  const send = async (body: string) => {
    await expect(await peer.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body, clientId: body.replaceAll(' ', '-') },
    })).toBeOK();
  };
  const push = async (soundId: string, tag: string) => {
    await cdp.send('ServiceWorker.deliverPushMessage', {
      origin, registrationId: id,
      data: JSON.stringify({ title: 'New Crew chat activity', url: '/chat', memberId: 1, tag, soundId }),
    });
    return () => worker.evaluate(tag => {
      const { shown } = self as unknown as NotificationCapture;
      const notification = shown.find(item => item.tag === tag);
      return notification ? { silent: notification.silent === true } : null;
    }, tag);
  };
  const starts = async () => {
    const tones = await Promise.all([page, otherTab].map(tab => tab.evaluate(() => window.testChatAudio.starts)));
    return tones[0] + tones[1];
  };

  const first = new Promise<string>(resolve => { observe = resolve; });
  await send('One tone across tabs');
  await expect.poll(starts).toBe(1);
  await expect(otherTab.getByRole('log').getByText('One tone across tabs')).toBeVisible();
  await expect.poll(await push(await first, 'page-first')).toEqual({ silent: true });
  expect(await starts()).toBe(1);
  await context.route('**/api/notifications/session', route => route.fulfill({ status: 503 }));
  await push(await first, 'unverified-page-first');
  await expect.poll(() => worker.evaluate(() => {
    const { shown } = self as unknown as NotificationCapture;
    return shown.length === 2 ? shown[1].silent : null;
  })).toBe(true);
  await context.unroute('**/api/notifications/session');

  // Advance the page cooldown without delaying the real socket or service worker.
  const soundNow = Date.now() + 5000;
  for (const tab of [page, otherTab]) await tab.clock.setFixedTime(soundNow);
  await worker.evaluate(now => { Date.now = () => now; }, soundNow);
  const pending: (() => void)[] = [];
  const second = new Promise<string>(resolve => {
    hold = (send, soundId) => {
      pending.push(send);
      if (pending.length === 2) resolve(soundId);
    };
  });
  await send('System notification arrives first');
  await expect.poll(await push(await second, 'push-first')).toEqual({ silent: false });
  pending.forEach(send => send());
  await expect(page.getByRole('log').getByText('System notification arrives first')).toBeVisible();
  await expect(otherTab.getByRole('log').getByText('System notification arrives first')).toBeVisible();
  expect(await starts()).toBe(1);
  await expect.poll(await push(await second, 'push-retry')).toEqual({ silent: true });
  hold = undefined;
  await send('Another message during push cooldown');
  await expect(page.getByRole('log').getByText('Another message during push cooldown')).toBeVisible();
  expect(await starts()).toBe(1);
});

app('members can block, mute, and report a selected private message', async ({ page, app, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newPage();
  await createViewer(page, peer, origin, 'boundaries-peer', 'Boundaries Peer');
  const { id } = await (await peer.request.get(`${origin}/api/me`)).json();
  await expect(await peer.request.patch(`${origin}/api/me`, {
    data: { email: 'boundary@example.test', emailAudience: 'everyone' },
  })).toBeOK();
  await expect(await peer.request.post(`${origin}/api/chat/dm/1/messages`, {
    data: { body: 'One selected message', clientId: 'boundaries-reported' },
  })).toBeOK();
  await using otherTab = await page.context().newPage();
  await otherTab.goto(`${origin}/chat/dm/${id}`);
  await expect(otherTab.getByRole('log').getByText('One selected message')).toBeVisible();
  await page.goto(`${origin}/crew/${id}`);
  await expect(page.getByText('boundary@example.test')).toBeVisible();
  await page.getByRole('button', { name: 'Block', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Block', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unblock', exact: true })).toBeVisible();
  await expect(page.getByText('boundary@example.test')).toHaveCount(0);
  await expect(otherTab.getByText(/Private messaging is blocked/)).toBeVisible();
  await page.goto(`${origin}/chat/dm/${id}`);
  await expect(page.getByRole('log').getByText('One selected message')).toBeVisible();
  const mutePath = `${origin}/api/chat/dm/${id}/mute`;
  await expect(await page.request.put(mutePath, { data: { ownerId: 1, muted: true } })).toBeOK();
  const muted = await otherTab.request.get(mutePath);
  await expect(muted).toBeOK();
  expect(await muted.json()).toMatchObject({ muted: true, blocked: true });
  await page.getByRole('log').getByRole('listitem').filter({ hasText: 'One selected message' }).hover();
  await page.getByRole('button', { name: 'Message actions' }).click();
  await page.getByRole('button', { name: 'Report', exact: true }).click();
  await expect(page.getByRole('dialog').getByText(/90 days/)).toBeVisible();
  await page.getByLabel('Reason (optional)').fill('Concern for the crew');
  await page.route('**/api/chat/**/report', route => route.fulfill({ status: 429, json: { message: 'Report limit reached.' } }), { times: 1 });
  await page.getByRole('button', { name: 'Submit Report', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Report limit reached.');
  await page.getByRole('button', { name: 'Submit Report', exact: true }).click();
  await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Report submitted.');
  await page.goto(`${origin}/crew/${id}`);
  await page.getByRole('button', { name: 'Unblock', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Unblock', exact: true }).click();
  await expect(otherTab.getByText(/Private messaging is blocked/)).toHaveCount(0);
  const unblocked = await otherTab.request.get(mutePath);
  await expect(unblocked).toBeOK();
  expect(await unblocked.json()).toMatchObject({ muted: true, blocked: false });
  await expect(await page.request.put(mutePath, { data: { ownerId: 1, muted: false } })).toBeOK();

  await page.goto(`${origin}/admin/reports`);
  await page.getByRole('button', { name: /Boundaries Peer/ }).click();
  await expect(page.getByText('One selected message')).toBeVisible();
  await expect(page.getByText('Concern for the crew')).toBeVisible();
  await page.getByRole('button', { name: 'Resolve', exact: true }).click();
  await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Report resolved.');
  await page.getByRole('button', { name: 'Resolved', exact: true }).click();
  await expect(page.getByRole('button', { name: /Boundaries Peer/ })).toBeVisible();
});

app('installation reminder offers Android steps on Meetups', async ({ app, page }) => {
  await page.addInitScript(() => {
    Math.random = () => .99;
    Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 Android Chrome' });
  });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { sobrietyDate: '2020-01-01' } })).toBeOK();
  await page.goto(`${app.origin}/meetups`);
  const tip = page.getByRole('region', { name: 'Install Virtue Crew' });
  await expect(tip.getByText('You can install Virtue Crew on your device.')).toBeVisible();
  await checkMeetupReminder(tip, tip.getByRole('button', { name: 'Dismiss installation tip' }), tip.getByRole('button', { name: 'You can install Virtue Crew on your device.' }));
  await expect(page.getByText(/Install and create shortcut/)).toBeHidden();
  const organize = page.getByRole('region', { name: 'Meetup actions' }).getByRole('link', { name: 'Plan a Meetup' });
  expect((await boundingBox(tip)).y).toBeGreaterThan((await boundingBox(organize)).y);
  const metrics = await tip.evaluate(node => ({ padding: getComputedStyle(node).paddingTop, top: node.getBoundingClientRect().top - document.querySelector('main h1')!.getBoundingClientRect().bottom }));
  expect(parseFloat(metrics.padding)).toBe(8);
  expect(metrics.top).toBeGreaterThan(24);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const intro = await boundingBox(page.getByRole('region', { name: 'No Upcoming Meetups' }));
  expect((await boundingBox(tip)).x - (intro.x + intro.width)).toBeGreaterThanOrEqual(20);
  await page.setViewportSize({ width: 390, height: 844 });
  const introBelow = await boundingBox(page.getByRole('region', { name: 'No Upcoming Meetups' }));
  expect((await boundingBox(tip)).y - (introBelow.y + introBelow.height)).toBeGreaterThanOrEqual(20);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(parseFloat(await tip.evaluate(node => getComputedStyle(node).paddingTop))).toBe(8);
  const show = tip.getByRole('button', { name: 'You can install Virtue Crew on your device.' });
  await show.focus();
  await show.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Install Virtue Crew' });
  await expect(dialog.getByText(/Install and create shortcut/)).toBeVisible();
  await expect(dialog.getByText('three-dot menu (⋮)')).toBeVisible();
  // Turning a tablet moves the reminder beside the list without closing its dialog.
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(page.getByText('Send a Quick Invite')).toBeVisible();
  await expect(dialog.getByText(/Install and create shortcut/)).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByText('Send a Quick Invite')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(show).toBeFocused();
  await show.click();
  await page.keyboard.press('Escape');
  await expect(show).toBeFocused();
  await show.click();
  await dialog.getByRole('link', { name: 'Notification settings' }).click();
  await expect(page).toHaveURL(`${app.origin}/profile#notifications`);
  await expect(dialog).toHaveCount(0);
});

app('installation tip is shared across pages, expires, and detects iPad desktop mode', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { sobrietyDate: '2020-01-01' } })).toBeOK();
  const start = Date.now();
  await page.clock.setFixedTime(start);
  await page.addInitScript(() => {
    Math.random = () => .99;
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
  });
  await page.goto(`${app.origin}/chat`);
  const tip = page.getByRole('region', { name: 'Install Virtue Crew' });
  await expect(tip.getByRole('button', { name: 'Dismiss installation tip' })).toHaveCSS('min-height', '44px');
  await tip.getByRole('button', { name: 'You can install Virtue Crew on your device.' }).click();
  const dialog = page.getByRole('dialog', { name: 'Install Virtue Crew' });
  await expect(dialog.getByText(/tap Share/)).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'Notification settings' })).toHaveAttribute('href', '/profile#notifications');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await tip.getByRole('button', { name: 'Dismiss installation tip' }).click();
  await page.goto(`${app.origin}/meetups`);
  await expect(tip).toHaveCount(0);
  await page.clock.setFixedTime(start + 24 * 60 * 60 * 1000 - 60_000);
  await page.reload();
  await expect(tip).toHaveCount(0);
  await page.clock.setFixedTime(start + 24 * 60 * 60 * 1000);
  await page.reload();
  await expect(tip).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await expect(tip).toHaveCount(0);
});

app('installation tip checks this device without requesting permission', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { sobrietyDate: '2020-01-01' } })).toBeOK();
  await page.addInitScript(() => {
    Math.random = () => .99;
    Object.defineProperty(Notification, 'permission', { value: 'granted' });
    Notification.requestPermission = async () => { throw new Error('Unexpected permission request'); };
    Object.defineProperty(navigator.serviceWorker, 'getRegistration', { value: async () => ({
      pushManager: { getSubscription: async () => ({ endpoint: 'https://push.example/device' }) },
    }) });
  });
  await page.route('**/api/notifications/status', route => route.fulfill({ json: { categories: [] } }));
  await page.goto(`${app.origin}/meetups`);
  const tip = page.getByRole('region', { name: 'Install Virtue Crew' });
  await tip.getByRole('button', { name: 'You can install Virtue Crew on your device.' }).click();
  await expect(page.getByRole('dialog').getByText(/Install page as app/)).toBeVisible();
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.unroute('**/api/notifications/status');
  await page.route('**/api/notifications/status', route => route.fulfill({ json: { categories: ['crew'] } }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(tip).toHaveCount(0);
});

app('installation tip hides for standalone and unknown status, and shows without a subscription', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${app.origin}/api/me`, { data: { sobrietyDate: '2020-01-01' } })).toBeOK();
  await page.addInitScript(() => {
    Math.random = () => .99;
    Object.defineProperty(navigator, 'standalone', { get: () => localStorage.getItem('standalone') === 'yes' });
    Object.defineProperty(Notification, 'permission', { value: 'granted' });
    Object.defineProperty(navigator.serviceWorker, 'getRegistration', { value: async () => ({
      pushManager: { getSubscription: async () => localStorage.getItem('subscription') ? { endpoint: 'https://push.example/device' } : null },
    }) });
  });
  await page.goto(`${app.origin}/meetups`);
  const tip = page.getByRole('region', { name: 'Install Virtue Crew' });
  await expect(tip).toBeVisible();
  await page.evaluate(() => { localStorage.setItem('standalone', 'yes'); });
  await page.reload();
  await expect(page.getByRole('link', { name: 'Set Up Free Time' })).toBeVisible();
  await expect(tip).toHaveCount(0);
  await page.evaluate(() => { localStorage.removeItem('standalone'); localStorage.setItem('subscription', 'yes'); });
  await page.route('**/api/notifications/status', route => route.fulfill({ status: 503, json: {} }));
  await Promise.all([page.waitForResponse('**/api/notifications/status'), page.reload()]);
  await expect(page.getByRole('link', { name: 'Set Up Free Time' })).toBeVisible();
  await expect(tip).toHaveCount(0);
});

app('chat form dialog follows the visible viewport while the keyboard is open', async ({ app, page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(await context.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/chat`);
  const open = async () => {
    await page.getByRole('button', { name: 'Chat actions' }).click();
    await page.getByRole('button', { name: 'Share a Meetup or Invite', exact: true }).click();
  };
  await open();
  const dialog = page.getByRole('dialog', { name: 'Share a Meetup or Invite' });
  const note = dialog.getByRole('textbox', { name: 'Message (optional)' });
  await note.fill('Keep this text');
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 340 });
    Object.defineProperty(window.visualViewport!, 'offsetTop', { configurable: true, value: 80 });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  const bounds = await boundingBox(dialog);
  const footer = await boundingBox(dialog.getByRole('button', { name: 'Cancel' }));
  expect(bounds.y).toBeGreaterThanOrEqual(80);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(420);
  expect(footer.y + footer.height).toBeLessThanOrEqual(420);
  await expect(note).toBeFocused();
  await expect(note).toHaveValue('Keep this text');
  const noteBounds = await boundingBox(note);
  expect(noteBounds.y).toBeGreaterThanOrEqual(80);
  expect(noteBounds.y + noteBounds.height).toBeLessThanOrEqual(footer.y);
  await page.setViewportSize({ width: 800, height: 360 });
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { configurable: true, value: 200 });
    Object.defineProperty(window.visualViewport!, 'offsetTop', { configurable: true, value: 40 });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => {
    const box = await boundingBox(dialog);
    return box.y >= 40 && box.y + box.height <= 240;
  }).toBe(true);
  const landscapeFooter = await boundingBox(dialog.getByRole('button', { name: 'Cancel' }));
  expect(landscapeFooter.y + landscapeFooter.height).toBeLessThanOrEqual(240);
  await expect.poll(async () => {
    const box = await boundingBox(note);
    return box.y + box.height;
  }).toBeLessThanOrEqual(landscapeFooter.y);
  await dialog.getByRole('searchbox', { name: 'Search Meetups and Invites' }).focus();
  await note.focus();
  await expect.poll(async () => {
    const box = await boundingBox(note);
    return box.y + box.height;
  }).toBeLessThanOrEqual(landscapeFooter.y);
  await page.evaluate(() => {
    delete (window.visualViewport as unknown as { height?: number }).height;
    delete (window.visualViewport as unknown as { offsetTop?: number }).offsetTop;
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  await expect.poll(async () => (await boundingBox(dialog)).height).toBeGreaterThan(200);
  await expect(note).toHaveValue('Keep this text');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await open();
  await expect(dialog).toBeVisible();
  await expect(note).toHaveValue('');
});

app('Plan a Meetup sits beside the Meetups heading, and Anyone Free sits beside the list on a wide screen and under it below', async ({ app, page }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${app.origin}/meetups`);
  const heading = page.getByRole('heading', { name: 'Meetups', exact: true });
  const summary = page.locator('main .intro .subtitle');
  const organize = page.getByRole('region', { name: 'Meetup actions' }).getByRole('link', { name: 'Plan a Meetup', exact: true });
  const quickInvite = page.getByRole('link', { name: 'Anyone Free?', exact: true });
  const list = page.getByRole('region', { name: 'No Upcoming Meetups' });
  await expect(list).toBeVisible();

  for (const width of [1280, 1024, 1023, 728, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(summary).toBeVisible();
    await expect(quickInvite).toHaveAccessibleDescription('Ask the crew who’s around today.');
    await expect(quickInvite.getByText('Send a Quick Invite')).toBeVisible({ visible: width >= 1024 });
    const title = await boundingBox(heading);
    const plan = await boundingBox(organize);
    const free = await boundingBox(quickInvite);
    const empty = await boundingBox(list);
    expect(plan.height).toBeGreaterThanOrEqual(44);
    expect(plan.x + plan.width).toBeLessThanOrEqual(width);
    if (width >= 390) expect(plan.y).toBeLessThan(title.y + title.height);
    else expect(plan.y).toBeGreaterThan(title.y + title.height);
    if (width >= 1024) {
      expect(free.y).toBeCloseTo(empty.y);
      expect(free.x).toBeGreaterThan(empty.x + empty.width);
      expect(free.width).toBeLessThan(empty.width);
    } else {
      expect(free.y).toBeGreaterThan(empty.y + empty.height);
      expect(free.width).toBeCloseTo(empty.width);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  await expect(summary).toHaveText('Plan something ahead, or see who’s free today.');
});

app('a wide screen keeps Anyone Free, unread Crew Chat, and reminders in view beside a long meetups list', async ({ app, page, context, appBrowser }) => {
  const { origin } = app;
  await page.addInitScript(() => { Math.random = () => .99; });
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'side-column-peer', 'Jordan Lee');
  await expect(await peer.request.post(`${origin}/api/chat/crew/messages`, {
    data: { body: 'Anyone up for a walk?', clientId: 'side-column-unread' },
  })).toBeOK();
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString();
  await page.route(/\/api\/meetups(?:\?series=\d+)?$/, route => route.fulfill({ json: Array.from({ length: 30 }, (_, index) => ({
    id: index + 1, title: `Meetup ${index + 1}`, organizerId: 9999, organizerName: 'Jordan', meetupType: 'inPerson', hasVideoCall: false,
    startDate: day(index - 1).slice(0, 10), endDate: day(index - 1).slice(0, 10), planningTimeZone: 'UTC', durationMinutes: 60,
    confirmedStart: day(index - 1), proposedStart: null, proposalVersion: 1, rsvp: null, proposalFitsSchedule: null,
    meetingSpot: null, meetingAddress: null, ...(route.request().url().includes('series') && { seriesId: 1, seriesOrdinal: index }),
  })) }));
  await page.route(/\/api\/meetups\/series\/1\/dates$/, route => route.fulfill({ json: [] }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/meetups`);
  await page.waitForLoadState('networkidle');

  const main = page.getByRole('main');
  const parts = {
    list: main.getByRole('region', { name: 'Later', exact: true }),
    free: main.getByRole('link', { name: 'Anyone Free?', exact: true }),
    chat: main.getByRole('region', { name: 'Crew Chat', exact: true }),
    history: main.getByRole('region', { name: 'Meetup History' }),
    reminder: main.getByRole('region', { name: 'Add a sober date' }),
  };
  await expect(parts.chat.getByRole('link', { name: '1 unread message' })).toHaveAttribute('href', '/chat');
  await expect(parts.reminder).toBeVisible();
  await checkMeetupReminder(parts.reminder, parts.reminder.getByRole('button', { name: 'Dismiss sober date reminder' }), parts.reminder.locator('p'));
  // Measures every part in one go, so a scroll cannot fall between them.
  async function measure() {
    const [list, free, chat, history, reminder] = await Promise.all(Object.values(parts).map(async part => (await part.elementHandle())!));
    return page.evaluate(nodes => {
      const [list, free, chat, history, reminder] = nodes.map(node => {
        const { left, right, top, bottom, width } = node!.getBoundingClientRect();
        return { left, right, top, bottom, width };
      });
      const { left, right } = document.querySelector('main .subnav')!.getBoundingClientRect();
      return { list, free, chat, history, reminder, page: { left, right, width: right - left },
        fits: document.documentElement.scrollWidth <= innerWidth };
    }, [list, free, chat, history, reminder] as const);
  }
  for (const [width, text] of [[1440, 16], [1440, 32], [1280, 16], [1280, 32], [1024, 16], [1024, 32]] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; scrollTo(0, 0); }, text);
    const at = await measure();
    expect(at.fits).toBe(true);
    for (const part of [at.free, at.chat, at.reminder]) {
      expect(part.left).toBeGreaterThan(at.list.right);
      expect(part.right).toBeCloseTo(at.page.right, 0);
    }
    expect(at.history.right).toBeCloseTo(at.list.right, 0);
    expect(at.chat.top).toBeGreaterThan(at.free.bottom);
    expect(at.reminder.top).toBeGreaterThan(at.chat.bottom);
    if (text === 16) expect(at.free.width).toBeCloseTo(336, 0);
    expect(at.list.width, `the list at ${width}px with ${text}px text`).toBeGreaterThanOrEqual(at.free.width - 1);
    // All of the link, not only its words, stays clear of the heading and inside the card, beside it or under it.
    const card = await parts.chat.evaluate(card => {
      const [link, title, box] = [card.querySelector('a')!, card.querySelector('h2')!, card].map(part => part.getBoundingClientRect());
      return { beside: link!.left >= title!.right, under: link!.top >= title!.bottom, target: link!.height >= 44,
        inside: link!.top >= box!.top && link!.bottom <= box!.bottom && link!.right <= box!.right, height: Math.round(box!.height) };
    });
    expect(card, `Crew Chat at ${width}px with ${text}px text`)
      .toEqual({ beside: text === 16, under: text === 32, target: true, inside: true, height: text === 16 ? 50 : expect.any(Number) });
  }

  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize({ width: 1440, height: 900 });
  await parts.history.scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(200);
  for (const part of [parts.free, parts.chat, parts.reminder]) await expect(part).toBeInViewport({ ratio: 1 });

  // Below 1024px the same parts keep their order in the one column.
  await page.setViewportSize({ width: 1023, height: 900 });
  await expect(parts.free.getByText('Send a Quick Invite')).toHaveCount(0);
  const narrow = await measure();
  for (const [above, below] of [['list', 'free'], ['free', 'chat'], ['chat', 'history'], ['history', 'reminder']] as const) {
    expect(narrow[below].top, `${below} is under ${above}`).toBeGreaterThanOrEqual(narrow[above].bottom);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/meetups?series=1`);
  await page.waitForLoadState('networkidle');
  const dates = main.getByRole('region', { name: 'Upcoming Dates' });
  await expect(dates).toBeVisible();
  await expect(parts.reminder).toBeVisible();
  await expect(parts.chat).toHaveCount(0);
  const [dateList, seriesFree] = [await boundingBox(dates), await boundingBox(parts.free)];
  expect(seriesFree.x).toBeGreaterThan(dateList.x + dateList.width);
});

async function expectQuickInviteCalendar(card: Locator, { title, location, url, startsAt }: {
  title: string; location: string; url: string; startsAt: number;
}) {
  const google = card.getByRole('link', { name: 'Add to Google Calendar' });
  const apple = card.getByRole('link', { name: 'Download for Apple Calendar' });
  await expect(google).toBeVisible();
  const event = new URL((await google.getAttribute('href'))!);
  const start = new Date(startsAt).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const end = new Date(startsAt + 3_600_000).toISOString().replace(/[-:]|\.\d{3}/g, '');
  expect(event.origin).toBe('https://calendar.google.com');
  expect(Object.fromEntries(event.searchParams)).toMatchObject({ text: title, location, details: url, dates: `${start}/${end}` });
  const downloaded = card.page().waitForEvent('download');
  await apple.click();
  const file = await downloaded;
  expect(file.suggestedFilename()).toBe('meetup.ics');
  const ics = (await readFile(await file.path(), 'utf8')).replace(/\r\n /g, '').split('\r\n');
  expect(ics).toEqual(expect.arrayContaining([
    `SUMMARY:${title}`, `LOCATION:${location.replaceAll(',', '\\,')}`, `URL:${url}`, `DESCRIPTION:${url}`, `DTSTART:${start}`, `DTEND:${end}`,
  ]));
}

app('Quick invite invites the crew, supports private interest and manual DMs, and closes on cancellation', async ({ app, page, context, appBrowser }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  const plannedMeetup = await page.request.post(`${api}/meetups`, { data: {
    title: 'Coffee and a Walk', startDate: date, endDate: date, durationMinutes: 60,
    planningTimeZone: 'UTC', start: `${date}T20:00:00Z`, acknowledgeAvailability: true,
  } });
  await expect(plannedMeetup).toBeOK();
  const { id: meetupId } = await plannedMeetup.json();
  await expect(await page.request.post(`${api}/meetups/${meetupId}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  const viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  await createViewer(page, viewer, app.origin, 'anyone-free-viewer', 'Private Responder');
  await expect(await viewer.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
  await page.goto(`${app.origin}/meetups`);
  const quickInvite = page.getByRole('link', { name: 'Anyone Free?', exact: true });
  await expect(quickInvite).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Quick Invites', exact: true })).toHaveCount(0);
  await quickInvite.click();
  await expect(page.getByRole('heading', { name: 'Anyone Free?', exact: true })).toBeVisible();
  await page.getByLabel('Invitation').fill('Coffee in an hour?');
  const start = await page.evaluate(() => {
    const local = new Date(Date.now() + 3_600_000);
    return new Date(local.getTime() - local.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  await page.getByLabel('Start time').fill(start);
  await page.getByLabel('Location name', { exact: true }).fill('Corner Cafe');
  await page.getByLabel('Location address', { exact: true }).fill('10 Park Avenue');
  await page.getByRole('button', { name: 'Post invitation' }).click();
  const title = page.getByRole('heading', { name: 'Coffee in an hour?' });
  await expect(title).toBeVisible();
  const invitation = page.url();
  const back = page.getByRole('link', { name: '← Meetups' });
  const edit = page.getByRole('button', { name: 'Edit quick invite' });
  const cancel = page.getByRole('button', { name: 'Cancel invitation' });
  const details = page.getByRole('region', { name: 'Invitation details' });
  const shareToChat = details.getByRole('button', { name: 'Share to Chat' });
  const copy = details.getByRole('button', { name: 'Copy link' });
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const backBounds = await boundingBox(back);
    const editBounds = await boundingBox(edit);
    const cancelBounds = await boundingBox(cancel);
    expect(editBounds.x).toBeGreaterThan(backBounds.x + backBounds.width);
    expect(cancelBounds.x).toBeGreaterThan(editBounds.x + editBounds.width);
    expect(cancelBounds.y).toBeCloseTo(editBounds.y);
    expect(cancelBounds.y + cancelBounds.height / 2).toBeCloseTo(backBounds.y + backBounds.height / 2);
    expect(cancelBounds.y + cancelBounds.height).toBeLessThan((await boundingBox(title)).y);
    expect(cancelBounds.width).toBeGreaterThanOrEqual(44);
    expect(cancelBounds.height).toBeGreaterThanOrEqual(44);
    expect(editBounds.width).toBeCloseTo(cancelBounds.width);
    expect(editBounds.height).toBeCloseTo(cancelBounds.height);
    await expectMeetupToolsLayout(details, width < 640);
  }
  await expect(details.getByText('Start time', { exact: true })).toBeVisible();
  await expect(details.getByText('Corner Cafe')).toBeVisible();
  await expect(details.getByRole('link', { name: '10 Park Avenue' })).toHaveAttribute('href',
    'https://www.google.com/maps/search/?api=1&query=10%20Park%20Avenue');
  await page.setViewportSize({ width: 320, height: 844 });
  await expectQuickInviteCalendar(details, {
    title: 'Coffee in an hour?', location: 'Corner Cafe, 10 Park Avenue', url: invitation,
    startsAt: Date.parse((await details.locator('time').getAttribute('datetime'))!),
  });
  await expect(details.getByText(/reserves one hour/i)).toBeVisible();
  await shareToChat.click();
  const shareDialog = page.getByRole('dialog', { name: 'Share to Chat' });
  await expect(shareDialog.getByRole('combobox', { name: 'Conversation' })).toBeFocused();
  await shareDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(shareToChat).toBeFocused();
  await shareToChat.click();
  await page.keyboard.press('Escape');
  await expect(shareToChat).toBeFocused();
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.origin });
  await copy.click();
  const toast = page.locator('.save-toast');
  await expect(toast).toContainText('Quick invite link copied.');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(invitation);

  await viewer.goto(`${app.origin}/meetups`);
  const quickInvites = viewer.getByRole('region', { name: 'Quick Invites', exact: true });
  const plannedMeetups = viewer.getByRole('region', { name: 'Planned Meetups', exact: true });
  const plannedTitle = viewer.getByText('Coffee and a Walk', { exact: true });
  await expect(quickInvites.locator(plannedTitle)).toHaveCount(0);
  await expect(plannedMeetups.locator(plannedTitle)).toBeVisible();
  await quickInvites.getByRole('link', { name: /Coffee in an hour/ }).click();
  await expect(viewer.getByRole('button', { name: 'Cancel invitation' })).toHaveCount(0);
  const viewerDetails = viewer.getByRole('region', { name: 'Invitation details' });
  const response = viewerDetails.getByRole('region', { name: 'Your response' });
  await expectMeetupToolsLayout(viewerDetails, true);
  expect((await boundingBox(response)).y + (await boundingBox(response)).height)
    .toBeLessThan((await boundingBox(viewerDetails.getByRole('group', { name: 'Calendar', exact: true }))).y);
  await expect(response.getByRole('link', { name: 'Message organizer' })).toHaveCount(0);
  await response.getByRole('button', { name: 'I’m interested' }).click();
  await expect(viewer.getByText('1 interested', { exact: true })).toBeVisible();
  await expect(viewer.getByRole('heading', { name: 'Interested Crew' })).toHaveCount(0);
  await viewer.getByRole('button', { name: 'Withdraw' }).click();
  await expect(viewer.getByText('0 interested', { exact: true })).toBeVisible();
  await viewer.getByRole('button', { name: 'I’m interested' }).click();
  await viewer.getByRole('link', { name: 'Message organizer' }).click();
  await expect(viewer).toHaveURL(/\/chat\/dm\/1$/);
  const thread = `${api}/chat/dm/1/messages`;
  expect(await (await viewer.request.get(thread)).json()).toEqual([]);
  await viewer.getByRole('textbox', { name: 'Message', exact: true }).fill('See you at the cafe.');
  await viewer.getByRole('button', { name: 'Send', exact: true }).click();
  const history = viewer.getByRole('log', { name: 'Message history' });
  await expect(history.getByText('See you at the cafe.', { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByText('1 interested', { exact: true })).toBeVisible();
  await expect(page.getByText('Private Responder', { exact: true })).toHaveCount(0);
  await cancel.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel invitation' }).click();
  await expect(page.getByRole('heading', { name: 'Invitation canceled' })).toBeVisible();
  await viewer.goto(invitation);
  await expect(viewer.getByRole('heading', { name: 'Invitation canceled' })).toBeVisible();
  await expect(viewer.getByRole('button', { name: 'I’m interested' })).toHaveCount(0);
  expect(await (await viewer.request.get(thread)).json()).toEqual([expect.objectContaining({ body: 'See you at the cafe.' })]);
  await viewer.goto(`${app.origin}/meetups`);
  await expect(plannedMeetups.locator(plannedTitle)).toBeVisible();
  await expect(quickInvites).toHaveCount(0);

  const now = Date.now();
  const startsAt = now + 60_000;
  const next = await page.request.post(`${api}/spontaneous`, {
    data: { clientId: 'deadline', title: 'Deadline invitation', startsAt },
  });
  await expect(next).toBeOK();
  const { id } = await next.json();
  await viewer.clock.install({ time: now });
  await viewer.clock.pauseAt(startsAt - 5_000);
  await viewer.goto(`${app.origin}/meetups/anyone-free/${id}`);
  const interest = viewer.getByRole('button', { name: 'I’m interested' });
  await expect(interest).toBeEnabled();
  await viewer.clock.runFor(4_999);
  await expect(interest).toBeVisible();
  await viewer.clock.runFor(1);
  await expect(viewer.getByRole('heading', { name: 'Deadline invitation' })).toBeVisible();
  await expect(viewer.getByText('Completed', { exact: true })).toBeVisible();
  await expect(interest).toHaveCount(0);
});

app('quick invites offer the shared virtual call controls', async ({ app, page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`${app.origin}/meetups`);
  await signIn(page, username);
  await page.clock.setFixedTime(new Date('2026-12-06T07:30:00Z'));
  await page.getByRole('link', { name: 'Anyone Free?', exact: true }).click();
  const start = page.getByLabel('Start time');
  await expect(start).toHaveValue('2026-12-05T23:30');
  await start.fill('2026-12-05T23:35');
  const options = page.getByRole('group', { name: 'Meetup Type' });
  const inPerson = options.getByRole('radio', { name: 'In Person' });
  const virtual = options.getByRole('radio', { name: 'Virtual' });
  const location = page.getByLabel('Location name', { exact: true });
  const address = page.getByLabel('Location address', { exact: true });
  await expect(inPerson).toBeChecked();
  await location.fill('Cafe');
  await address.fill('10 Park Avenue');
  await inPerson.focus();
  await inPerson.press('ArrowRight');
  await expect(virtual).toBeChecked();
  await expect(location).toHaveCount(0);
  await expect(address).toHaveCount(0);
  await virtual.press('ArrowLeft');
  await expect(location).toHaveValue('');
  await expect(address).toHaveValue('');
  await inPerson.press('ArrowRight');
  await expect(page.getByText(/15 minutes before/)).toBeVisible();
  await page.getByLabel('Invitation').fill('Quick video call');
  await expect(start).toHaveValue('2026-12-05T23:35');
  const endpoint = `${app.origin}/api/spontaneous`;
  let posted: { startsAt: number } | undefined;
  await page.route(endpoint, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posted = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { id: 25 } });
  });
  await page.route(`${endpoint}/25`, async route => route.fulfill({ json: {
    ...posted, expiresAt: (posted?.startsAt ?? 0) + 7_200_000,
    id: 25, status: 'active', organizer: { id: 1, displayName: 'Organizer' }, canManage: true,
    isOrganizer: true, interested: false, interestCount: 0,
  } }));
  await page.getByRole('button', { name: 'Post invitation' }).click();
  await expect(page.getByRole('heading', { name: 'Quick video call' })).toBeVisible();
  expect(posted).toMatchObject({ meetupType: 'virtual', location: null, locationAddress: null });
  await expectQuickInviteCalendar(page.getByRole('region', { name: 'Invitation details' }), {
    title: 'Quick video call', location: 'Virtual', url: `${app.origin}/meetups/anyone-free/25`,
    startsAt: Date.parse('2026-12-06T07:35:00Z'),
  });
  await page.getByRole('button', { name: 'Edit quick invite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit Quick Invite' });
  await expect(dialog.getByLabel('Start time')).toHaveValue('2026-12-05T23:35');
  await expect(dialog.getByRole('radio', { name: 'Virtual' })).toBeChecked();
  await expect(dialog.getByLabel('Location name', { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel('Location address', { exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const join = page.getByRole('button', { name: 'Join video call' });
  await expect(join).toBeEnabled();
  const callUrl = 'https://crew-test.daily.co/quick-call?t=mocked.meeting.token';
  const viewer = await page.request.get(`${app.origin}/api/me`).then(response => response.json());
  await page.route(`${endpoint}/25/join`, route => {
    expect(route.request().headers()['x-chat-member-id']).toBe(String(viewer.id));
    return route.fulfill({ json: { url: callUrl } });
  });
  await page.route(callUrl, route => route.fulfill({ body: 'Mocked Daily Prebuilt' }));
  await join.click();
  await expect(page).toHaveURL(callUrl);
});

app('editing a quick invite updates a shared card and retains interest', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const viewer = await appBrowser.newPage();
  await createViewer(page, viewer, origin, 'edit-quick-guest', 'Edit Quick Guest');
  const original = { title: 'Coffee in the park', startsAt: Date.now() + 3_600_000, location: 'The park', locationAddress: '10 Park Avenue' };
  const created = await page.request.post(`${api}/spontaneous`, { data: { clientId: 'edit-quick', ...original } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  await expect(await viewer.request.put(`${api}/spontaneous/${id}/interest`)).toBeOK();
  await expect(await page.request.post(`${api}/chat/crew/messages`, { data: { clientId: 'share-edit-quick', quickInviteId: id } })).toBeOK();
  await viewer.goto(`${origin}/chat`);
  const card = viewer.locator('.chat-meetup-card');
  await expect(card.getByRole('link', { name: original.title, exact: true })).toBeVisible();
  await expect(card.getByRole('button', { name: 'I’m interested', pressed: true })).toBeVisible();

  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(`${origin}/meetups/anyone-free/${id}`);
  const edit = page.getByRole('button', { name: 'Edit quick invite' });
  await edit.click();
  const dialog = page.getByRole('dialog', { name: 'Edit Quick Invite' });
  const title = dialog.getByLabel('Invitation', { exact: true });
  const start = dialog.getByLabel('Start time', { exact: true });
  const location = dialog.getByLabel('Location name', { exact: true });
  const address = dialog.getByLabel('Location address', { exact: true });
  await expect(title).toHaveValue(original.title);
  await expect(location).toHaveValue(original.location);
  await expect(address).toHaveValue(original.locationAddress);
  await expectKeyboardDialog(page, dialog, location);
  const movedTo = await page.evaluate(() => {
    const local = new Date(Date.now() + 7_200_000);
    return new Date(local.getTime() - local.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  });
  await title.fill('Coffee at the library');
  await start.fill(movedTo);
  await location.fill('Main Library');
  await address.fill('12 Park Avenue');
  const saved = page.waitForResponse(response => response.url() === `${api}/spontaneous/${id}` && response.request().method() === 'PATCH');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  const response = await saved;
  expect(response.ok()).toBe(true);
  const updated = await response.json();
  expect(updated.startsAt).not.toBe(original.startsAt);
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  await expect(page.locator('.save-toast')).toContainText('Quick invite saved.');
  await expect(page.getByRole('heading', { name: 'Coffee at the library' })).toBeVisible();
  await expect(page.getByText('1 interested', { exact: true })).toBeVisible();
  await expect(card.getByRole('link', { name: 'Coffee at the library' })).toBeVisible();
  await expect(card.getByText('Main Library')).toBeVisible();
  await expect(card.getByText('12 Park Avenue')).toBeVisible();
  await expect(card.locator('time')).toHaveAttribute('datetime', new Date(updated.startsAt).toISOString());
  await expect(card.getByRole('button', { name: 'I’m interested', pressed: true })).toBeVisible();

  await edit.click();
  await title.fill('Unsaved change');
  const detailsPath = `${api}/spontaneous/${id}`;
  const temporaryError = (route: Route) => route.fulfill({ status: 503, json: { message: 'Could not refresh invitation.' } });
  await page.route(detailsPath, temporaryError);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(dialog.getByRole('alert')).toHaveText('Could not refresh invitation.');
  await expect(title).toHaveValue('Unsaved change');
  await page.unroute(detailsPath, temporaryError);
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeEnabled();
  await expect(title).toHaveValue('Unsaved change');
  await expect(await page.request.patch(`${api}/spontaneous/${id}`, { data: {
    title: updated.title, startsAt: updated.startsAt, location: updated.location, locationAddress: '14 Park Avenue',
    original: { title: updated.title, startsAt: updated.startsAt, location: updated.location, locationAddress: updated.locationAddress },
  } })).toBeOK();
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog.getByText('This invitation changed. Close and reopen the editor to use the latest details.')).toBeVisible();
  await expect(title).toHaveValue('Unsaved change');
  await expect(dialog.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('link', { name: '14 Park Avenue' })).toBeVisible();
});

app('quick invites share from chat and invite details and respect live access and expiry', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const sharer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  const viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  await createViewer(page, sharer, origin, 'quick-sharer', 'Quick Sharer');
  await createViewer(page, viewer, origin, 'quick-viewer', 'Quick Viewer');
  const { id: viewerId } = await (await viewer.request.get(`${api}/me`)).json();
  await expect(await viewer.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
  const planned = await page.request.post(`${api}/meetups`, { data: {
    title: 'Planned coffee', startDate: '2099-01-03', endDate: '2099-01-03', durationMinutes: 60,
  } });
  await expect(planned).toBeOK();
  const postInvite = async (clientId: string, title: string, startsAt: number) => {
    const response = await page.request.post(`${api}/spontaneous`, {
      data: { clientId, title, startsAt, location: 'Corner Cafe', locationAddress: '10 Park Avenue' },
    });
    await expect(response).toBeOK();
    return (await response.json()).id as number;
  };
  const quickInviteId = await postInvite('share', 'Coffee now', Date.now() + 3_600_000);
  expect(quickInviteId).toBe((await planned.json()).id);
  const invitePath = `/meetups/anyone-free/${quickInviteId}`;
  const crewMessages = `${api}/chat/crew/messages`;

  await sharer.goto(`${origin}/chat`);
  await sharer.getByRole('button', { name: 'Chat actions' }).click();
  await sharer.getByRole('button', { name: 'Share a Meetup or Invite' }).click();
  const picker = sharer.getByRole('dialog', { name: 'Share a Meetup or Invite' });
  const search = picker.getByRole('searchbox');
  await search.fill('coffee');
  const quickChoice = picker.getByRole('group', { name: 'Quick Invites' }).getByRole('radio', { name: /Coffee now.*Corner Cafe/ });
  const plannedChoice = picker.getByRole('group', { name: 'Planned Meetups' }).getByRole('radio', { name: /Planned coffee/ });
  await plannedChoice.check();
  await quickChoice.check();
  await expect(plannedChoice).not.toBeChecked();
  await search.fill('10 Park Avenue');
  await expect(quickChoice).toBeChecked();
  await expect(plannedChoice).toHaveCount(0);
  await picker.getByRole('textbox', { name: 'Message (optional)' }).fill('Want to join?');
  await sharer.route(crewMessages, async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    await expect(await route.fetch()).toBeOK();
    await route.fulfill({ status: 503, json: { message: 'Please try sharing again.' } });
  }, { times: 1 });
  const share = picker.getByRole('button', { name: 'Share to Chat' });
  await share.click();
  await expect(picker.getByRole('alert')).toHaveText('Please try sharing again.');
  await share.click();
  await expect(picker).toBeHidden();
  const shared = await (await sharer.request.get(crewMessages)).json();
  expect(shared.filter((message: { quickInviteId?: number }) => message.quickInviteId === quickInviteId)).toHaveLength(1);
  await page.goto(`${origin}/chat`);
  const organizerCard = page.locator('.chat-meetup-card').filter({
    has: page.getByRole('link', { name: 'Coffee now', exact: true }),
  });
  const interestLine = (target: Locator) =>
    target.getByRole('link', { name: 'Coffee now', exact: true }).locator('div[id] > div').filter({ hasText: /^Quick invite/ });
  const organizerInterest = interestLine(organizerCard);
  const expectInterestLine = async (target: Locator, line: Locator, text: string) => {
    await expect(line).toHaveText(text);
    const sizes = await line.evaluate(node => ({
      line: parseFloat(getComputedStyle(node).fontSize),
      lineHeight: parseFloat(getComputedStyle(node).lineHeight),
      message: parseFloat(getComputedStyle(node.closest('.chat-message')!).fontSize),
    }));
    expect(sizes.line).toBeCloseTo(sizes.message * 0.875, 2);
    expect(sizes.lineHeight).toBeCloseTo(sizes.line * 1.33, 2);
    const [lineBox, detailsBox] = await Promise.all([boundingBox(line), boundingBox(line.locator('..'))]);
    expect(lineBox.x).toBeGreaterThanOrEqual(detailsBox.x);
    expect(lineBox.x + lineBox.width).toBeLessThanOrEqual(detailsBox.x + detailsBox.width);
    expect(lineBox.y).toBeGreaterThanOrEqual(detailsBox.y);
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(detailsBox.y + detailsBox.height);
    const content = await line.evaluate(node => ({
      clientWidth: node.clientWidth, scrollWidth: node.scrollWidth,
      clientHeight: node.clientHeight, scrollHeight: node.scrollHeight,
    }));
    expect(content.scrollWidth).toBeLessThanOrEqual(content.clientWidth);
    expect(content.scrollHeight).toBeLessThanOrEqual(content.clientHeight);
    expect(await line.evaluate(node => node.closest('a'))).toBeTruthy();
    await expect(target.locator(':scope > div.flex.items-start.gap-2 > span')).toHaveCount(0);
  };
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    await expectInterestLine(organizerCard, organizerInterest, 'Quick invite · 1 interested');
  }
  await organizerInterest.evaluate(node => { node.style.maxWidth = '100px'; });
  expect((await boundingBox(organizerInterest)).height).toBeGreaterThan(
    await organizerInterest.evaluate(node => parseFloat(getComputedStyle(node).lineHeight)),
  );
  await expectInterestLine(organizerCard, organizerInterest, 'Quick invite · 1 interested');
  await organizerInterest.evaluate(node => { node.style.maxWidth = ''; });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(organizerCard.getByRole('button')).toHaveCount(0);
  await expect(organizerCard.locator('.chat-card-footer')).toHaveCount(0);
  await expect(organizerCard).toHaveCSS('padding-bottom', '12px');

  const inviteFeed = `${api}/spontaneous/cards`;
  const failInviteFeed = (route: Route) => route.fulfill({ status: 503, json: { message: 'Could not load quick invites.' } });
  await viewer.route(inviteFeed, failInviteFeed);
  await viewer.goto(`${origin}/chat`);
  const card = viewer.locator('.chat-meetup-card');
  const cardLink = card.getByRole('link', { name: 'Coffee now', exact: true });
  await expect(viewer.getByRole('alert')).toHaveText('Could not load quick invites.');
  await expect(card).toHaveText('Quick invite unavailable');
  await viewer.unroute(inviteFeed, failInviteFeed);
  await viewer.getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(cardLink).toHaveAttribute('href', invitePath);
  await expect(card).toContainText('Quick invite');
  await expect(card).not.toContainText(/interested crew/i);
  const interest = card.getByRole('button', { name: 'I’m interested' });
  const interestCount = interestLine(card);
  for (const width of [1280, 390, 320]) {
    await viewer.setViewportSize({ width, height: 844 });
    await expectInterestLine(card, interestCount, 'Quick invite · 1 interested');
    await expectBalancedFooter(interest);
  }
  await viewer.setViewportSize({ width: 390, height: 844 });
  await expect(interest).toHaveAttribute('aria-pressed', 'false');
  await expect(interest.locator('svg')).toHaveCount(0);
  const unselected = await boundingBox(interest);
  expect(unselected.width).toBe((await boundingBox(cardLink)).width);
  await expect(interest).toHaveText('I’m interested');
  await interest.click();
  await expect(interest).toHaveAttribute('aria-pressed', 'true');
  await expectBalancedFooter(interest);
  await expectInterestLine(card, interestCount, 'Quick invite · 2 interested');
  await expect(interest).toBeEnabled();
  await expect(interest.locator('svg')).toBeVisible();
  await page.reload();
  await expect(organizerInterest).toHaveText('Quick invite · 2 interested');
  const selected = await boundingBox(interest);
  expect(selected.width).toBe(unselected.width);
  expect(selected.height).toBe(unselected.height);
  await interest.click();
  await expect(interest).toHaveAttribute('aria-pressed', 'false');
  await expectInterestLine(card, interestCount, 'Quick invite · 1 interested');
  await page.reload();
  await expect(organizerInterest).toHaveText('Quick invite · 1 interested');
  const block = (method: string) => viewer.request.fetch(`${api}/me/blocks/1`, { method, data: { ownerId: viewerId } });
  await expect(await block('PUT')).toBeOK();
  await expect(card).toHaveText('Quick invite unavailable');
  await expect(cardLink).toHaveCount(0);
  await expect(await block('DELETE')).toBeOK();
  await expect(cardLink).toBeVisible();

  await page.goto(origin + invitePath);
  await page.getByRole('button', { name: 'Share to Chat' }).click();
  const dialog = page.getByRole('dialog', { name: 'Share to Chat' });
  await dialog.getByLabel('Conversation').selectOption(String(viewerId));
  await dialog.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/chat/dm/${viewerId}`);
  await expect(page.getByRole('link', { name: 'Coffee now', exact: true })).toBeVisible();
  await viewer.context().setOffline(true);
  await expect(cardLink).toHaveCount(0);
  const reconnectRequested = Promise.withResolvers<void>();
  const resumeInvites = Promise.withResolvers<void>();
  await viewer.route(inviteFeed, async route => {
    reconnectRequested.resolve();
    await resumeInvites.promise;
    await route.continue();
  });
  try {
    await expect(await page.request.post(`${api}/spontaneous/${quickInviteId}/cancel`)).toBeOK();
    await viewer.context().setOffline(false);
    await reconnectRequested.promise;
    await expect(card).toHaveText('Loading quick invite…');
    await expect(cardLink).toHaveCount(0);
    await expect(viewer.getByText('Corner Cafe')).toHaveCount(0);
  } finally {
    resumeInvites.resolve();
  }
  await expect(card).toHaveText('Quick invite canceled');
  await expect(page.locator('.chat-meetup-card')).toHaveText('Quick invite canceled');
  await expect(viewer.getByText('Corner Cafe')).toHaveCount(0);

  const now = Date.now();
  const startsAt = now + 60_000;
  const deadlineId = await postInvite('deadline-share', 'Deadline coffee', startsAt);
  await expect(await page.request.post(`${api}/chat/dm/${viewerId}/messages`, {
    data: { quickInviteId: deadlineId, clientId: 'deadline-card' },
  })).toBeOK();
  await viewer.clock.install({ time: now });
  await viewer.clock.pauseAt(startsAt - 5_000);
  await viewer.goto(`${origin}/chat/dm/1`);
  const deadline = viewer.getByRole('link', { name: 'Deadline coffee', exact: true });
  await expect(deadline).toBeVisible();
  await viewer.clock.runFor(4_999);
  await expect(deadline).toBeVisible();
  const pastStart = now - 60_000;
  app.setQuickInviteStart(deadlineId, pastStart);
  await viewer.clock.runFor(1);
  const completedCard = viewer.locator('.chat-meetup-card').filter({ has: deadline });
  await expect(completedCard).toContainText('Quick invite · Completed');
  await expect(completedCard.locator('time')).toHaveAttribute('datetime', new Date(pastStart).toISOString());
  await expect(completedCard.getByRole('button')).toHaveCount(0);
  await expect(completedCard.getByText('10 Park Avenue')).toHaveCount(0);
  await expect(viewer.getByText('Quick invite canceled', { exact: true })).toHaveCount(1);
  await deadline.click();
  await expect(viewer.getByRole('heading', { name: 'Deadline coffee' })).toBeVisible();
  await expect(viewer.getByText('Completed', { exact: true })).toBeVisible();
  await expect(viewer.getByRole('button', { name: /interested|join|share|copy link|edit|cancel/i })).toHaveCount(0);

  app.setMeetupStart(quickInviteId, now - 86_400_000);
  await viewer.goto(`${origin}/meetups`);
  const history = viewer.getByRole('region', { name: 'Meetup History' });
  await expect(history.getByRole('listitem')).toHaveText([/Deadline coffee.*Quick invite.*Completed/, /Planned coffee.*Completed/]);
  await expect(history.getByRole('link', { name: /Deadline coffee/ })).toHaveAttribute('href', `/meetups/anyone-free/${deadlineId}`);
  await expect(history.getByText('Coffee now')).toHaveCount(0);
  await expect(await block('PUT')).toBeOK();
  await expect(history.getByRole('link', { name: /Deadline coffee/ })).toHaveCount(0);
  await expect(await block('DELETE')).toBeOK();
  await expect(history.getByRole('link', { name: /Deadline coffee/ })).toBeVisible();
  await viewer.goto(`${origin}/meetups?series=1`);
  await expect(viewer.getByRole('link', { name: /Deadline coffee/ })).toHaveCount(0);
});

app('Quick invites refresh open rosters after privacy and account changes', async ({ app, page, appBrowser }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const viewer = await appBrowser.newPage();
  try {
    await createViewer(page, viewer, app.origin, 'live-interest', 'Live Responder');
    const member = await (await viewer.request.get(`${api}/me`)).json();
    const created = await page.request.post(`${api}/spontaneous`, {
      data: { clientId: 'live-boundaries', title: 'Coffee soon', startsAt: Date.now() + 3_600_000 },
    });
    await expect(created).toBeOK();
    const invitation = await created.json();
    await expect(await viewer.request.put(`${api}/spontaneous/${invitation.id}/interest`)).toBeOK();
    await page.goto(`${app.origin}/meetups/anyone-free/${invitation.id}`);
    await expect(page.getByRole('link', { name: 'Message Live Responder', exact: true })).toBeVisible();
    await expect(await viewer.request.patch(`${api}/me`, { data: { showMeetupAttendance: false } })).toBeOK();
    await expect(page.getByRole('link', { name: 'Message Live Responder', exact: true })).toHaveCount(0);
    await expect(await viewer.request.patch(`${api}/me`, { data: { showMeetupAttendance: true } })).toBeOK();
    await expect(page.getByRole('link', { name: 'Message Live Responder', exact: true })).toBeVisible();
    await expect(await page.request.patch(`${api}/admin/members/${member.id}`, { data: { active: false, reason: 'other' } })).toBeOK();
    await expect(page.getByText('0 interested', { exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Message Live Responder', exact: true })).toHaveCount(0);
  } finally {
    await viewer.context().close();
  }
});

app('meetup response lists follow the name privacy saved in Profile and setup', async ({ app, page, appBrowser }) => {
  const api = `${app.origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const viewer = await appBrowser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await createViewer(page, viewer, app.origin, 'response-viewer', 'Response Viewer');
    const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const start = `${date}T20:00:00.000Z`;
    await expect(await page.request.put(`${api}/me/availability`, {
      data: { weekly: [], windows: [{ start, end: `${date}T22:00:00.000Z` }] },
    })).toBeOK();
    const created = await page.request.post(`${api}/meetups`, {
      data: { title: 'Crew response privacy', startDate: date, endDate: date, durationMinutes: 60, start },
    });
    expect(created.ok()).toBe(true);
    const meetup = await created.json();
    const path = `${app.origin}/meetups/${meetup.id}`;
    await expect(await viewer.request.post(`${api}/meetups/${meetup.id}/rsvp`, {
      data: { answer: 'yes', proposalVersion: 1 },
    })).toBeOK();
    await viewer.goto(path);
    const responses = viewer.getByRole('region', { name: 'Who’s Coming' });
    const group = (name: string) => responses.locator('.meetup-who')
      .filter({ has: viewer.getByRole('heading', { name: new RegExp(`^${name} · `) }) });
    await expect(group('Going').getByRole('listitem')).toHaveText([username, 'Response Viewer']);
    // Empty groups are left out.
    await expect(group('Maybe')).toHaveCount(0);
    await expect(group('Can’t Make It')).toHaveCount(0);
    await expect(responses.getByRole('link')).toHaveCount(0);
    const rows = group('Going').getByRole('listitem');
    expect.soft((await boundingBox(rows.nth(0))).height).toBe(44);
    const rsvp = viewer.getByRole('group', { name: 'Can you make it?' });
    for (const width of [320, 390, 1280]) {
      await viewer.setViewportSize({ width, height: 900 });
      const bounds = await boundingBox(rsvp);
      const buttons = rsvp.getByRole('button');
      const widths: number[] = [];
      for (const [index, label] of ['Yes', 'Maybe', 'No'].entries()) {
        const button = buttons.nth(index);
        expect.soft(await button.innerText()).toBe(label);
        await expect(button.locator('svg')).toBeVisible();
        const box = await boundingBox(button);
        widths.push(box.width);
        expect.soft(box.height).toBeGreaterThanOrEqual(44);
        expect.soft(box.y).toBe((await boundingBox(buttons.first())).y);
        expect.soft(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      }
      expect.soft(Math.max(...widths) - Math.min(...widths)).toBeLessThan(1);
      const last = await boundingBox(buttons.last());
      expect.soft(Math.abs(last.x + last.width - bounds.x - bounds.width)).toBeLessThan(1);
      await rsvp.getByRole('button', { name: 'Maybe', exact: true }).click();
      await expect(rsvp.getByRole('button', { name: 'Maybe', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await expect(group('Maybe').getByRole('listitem')).toHaveText(['Response Viewer']);
      await rsvp.getByRole('button', { name: 'Yes', exact: true }).click();
      await expect(group('Going').getByRole('listitem')).toHaveText([username, 'Response Viewer']);
    }
    await viewer.setViewportSize({ width: 390, height: 844 });
    await viewer.goto(`${app.origin}/meetups`);
    await expect(viewer.getByRole('link', { name: /Crew response privacy/ }).getByText('Going', { exact: true })).toBeVisible();
    await viewer.setViewportSize({ width: 390, height: 844 });
    await viewer.goto(path);

    await expect(await viewer.request.patch(`${api}/me`, { data: { aboutMe: 'Meetup profile details' } })).toBeOK();
    const organizer = group('Going').getByRole('button', { name: username, exact: true });
    await organizer.click();
    const organizerProfile = viewer.getByRole('dialog', { name: username, exact: true });
    await expect(organizerProfile.getByRole('link', { name: 'Send Private Message' })).toHaveAttribute('href', '/chat/dm/1');
    for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 480 }]) {
      await viewer.setViewportSize(viewport);
      await checkPopupBlockConfirmation(viewer, organizerProfile);
    }
    await viewer.setViewportSize({ width: 390, height: 844 });
    await organizerProfile.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(organizer).toBeFocused();
    for (const [answer, label] of [['yes', 'Going'], ['maybe', 'Maybe'], ['no', 'Can’t Make It']] as const) {
      await expect(await viewer.request.post(`${api}/meetups/${meetup.id}/rsvp`, {
        data: { answer, proposalVersion: 1 },
      })).toBeOK();
      await viewer.reload();
      const named = group(label).getByRole('button', { name: 'Response Viewer', exact: true });
      await named.click();
      const profile = viewer.getByRole('dialog', { name: 'Response Viewer', exact: true });
      await expect(profile.getByText('Meetup profile details', { exact: true })).toBeVisible();
      await profile.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(profile).toHaveCount(0);
      await expect(named).toBeFocused();
    }
    await expect(await viewer.request.post(`${api}/meetups/${meetup.id}/rsvp`, {
      data: { answer: 'yes', proposalVersion: 1 },
    })).toBeOK();


    await viewer.goto(`${app.origin}/profile`);
    await openProfileSection(viewer, 'Sharing and Privacy');
    const attendance = viewer.getByRole('group', { name: 'Meetups', exact: true });
    const showName = attendance.getByRole('switch', { name: 'Show my name in meetup response lists' });
    await expect(showName).toBeChecked();
    await showName.click();
    await viewer.getByRole('button', { name: 'Save changes' }).click();
    await expect(viewer.getByText('Profile saved.', { exact: true })).toBeVisible();
    await viewer.reload();
    await expect(showName).not.toBeChecked();
    await viewer.goto(path);
    await expect(group('Going').getByRole('listitem')).toHaveText(['Crew member', username]);
    expect((await boundingBox(group('Going').getByRole('listitem').first())).height).toBe(44);
    await expect(responses.getByRole('button', { name: 'Crew member', exact: true })).toHaveCount(0);
    for (const [answer, label] of [['maybe', 'Maybe'], ['no', 'Can’t Make It']] as const) {
      await expect(await viewer.request.post(`${api}/meetups/${meetup.id}/rsvp`, {
        data: { answer, proposalVersion: 1 },
      })).toBeOK();
      await viewer.reload();
      await expect(group('Going').getByRole('listitem')).toHaveText([username]);
      await expect(group(label).getByRole('listitem')).toHaveText(['Crew member']);
      await expect(group(label).getByRole('button')).toHaveCount(0);
      await expect(group(label).getByRole('link')).toHaveCount(0);
      await expect(responses.getByText('Response Viewer', { exact: true })).toHaveCount(0);
    }
    await expect(await viewer.request.patch(`${api}/me`, { data: { setupStep: 6 } })).toBeOK();
    await viewer.goto(`${app.origin}/setup`);
    await expect(viewer.getByRole('heading', { name: 'Choose what you share' })).toBeVisible();
    await expect(showName).not.toBeChecked();
    await showName.click();
    await viewer.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(viewer.getByRole('heading', { name: 'Choose what you share' })).toHaveCount(0);
    expect(await (await viewer.request.get(`${api}/me`)).json()).toMatchObject({ showMeetupAttendance: true });
    await viewer.goto(path);
    await expect(group('Can’t Make It').getByRole('listitem')).toHaveText(['Response Viewer']);
    await viewer.route(`${api}/meetups/${meetup.id}`, async route => {
      const response = await route.fetch();
      const { attendees, ...legacy } = await response.json();
      await route.fulfill({ response, json: legacy });
    });
    await viewer.reload();
    await expect(viewer.getByRole('heading', { name: 'Crew response privacy' })).toBeVisible();
    await expect(responses).toHaveCount(0);
    await viewer.route(`${api}/me`, async route => {
      const response = await route.fetch();
      const { showMeetupAttendance, ...legacy } = await response.json();
      await route.fulfill({ response, json: legacy });
    });
    await viewer.goto(`${app.origin}/profile#privacy`);
    await expect(viewer.getByRole('heading', { level: 1, name: 'Sharing and Privacy' })).toBeVisible();
    await expect(showName).toHaveCount(0);
    await expect(attendance).toHaveCount(0);
  } finally {
    await viewer.unrouteAll({ behavior: 'wait' });
    await viewer.close();
  }
});

app('empty Meetups recovers and shortcuts navigate without creating data', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await page.route('**/api/meetups', route => route.fulfill({ status: 503, json: { message: 'Meetups unavailable.' } }));
  const stream = Promise.withResolvers<void>();
  await page.route('**/api/meetups/events', async route => {
    await stream.promise;
    await route.continue();
  });
  const card = page.getByRole('region', { name: 'No Upcoming Meetups' });
  try {
    await page.goto(origin + '/meetups');
    await expect(page.getByRole('alert')).toHaveText('Meetups unavailable.');
    await expect(card).toHaveCount(0);
    await page.unroute('**/api/meetups');
    // Keep SSE's initial refresh from recovering the list before the retry click.
    const recovered = page.waitForResponse(response => response.url() === origin + '/api/meetups' && response.ok());
    await page.getByRole('button', { name: 'Try again' }).click();
    await recovered;
    await expect(card).toBeVisible();
  } finally {
    stream.resolve();
    await page.unrouteAll({ behavior: 'wait' });
  }
  const meetupsBefore = await (await page.request.get(origin + '/api/meetups')).json();
  const ideasBefore = await (await page.request.get(origin + '/api/activity-ideas')).json();
  await card.getByRole('link', { name: 'Plan a Meetup' }).click();
  await expect(page).toHaveURL(origin + '/meetups/new');
  await page.goto(origin + '/meetups');
  await card.getByRole('link', { name: 'Suggest an activity idea' }).click();
  await expect(page).toHaveURL(origin + '/meetups/ideas/new');
  expect(await (await page.request.get(origin + '/api/meetups')).json()).toEqual(meetupsBefore);
  expect(await (await page.request.get(origin + '/api/activity-ideas')).json()).toEqual(ideasBefore);
});

app('Free Time overview follows draft edits across the weekly boundary', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await page.goto(origin + '/free-time');
  const overview = page.getByRole('region', { name: 'Weekly Schedule Summary' });
  const add = page.getByRole('button', { name: 'Add a Weekly Time' });
  expect((await boundingBox(overview)).y).toBeLessThan((await boundingBox(add)).y);
  const bars = overview.locator('.week-overview-slot');
  await expect(bars).toHaveCount(0);
  await add.click();
  const row = page.getByRole('group', { name: 'Weekly window 1', exact: true });
  await row.getByRole('checkbox', { name: 'Sunday' }).check();
  await row.getByLabel('From', { exact: true }).fill('21:00');
  await expect(bars).toHaveCount(0);
  await row.getByLabel('Until', { exact: true }).fill('03:00');
  await expect(bars).toHaveCount(2);
  expect(await bars.evaluateAll(slots => slots.map(slot => [slot.parentElement?.previousElementSibling?.textContent,
    (slot as HTMLElement).style.top, (slot as HTMLElement).style.height]))).toEqual([
    ['Mon', '0%', '12.5%'], ['Sun', '87.5%', '12.5%'],
  ]);
  const overnightRow = overview.locator('tbody').filter({ hasText: 'Sunday' }).getByRole('row');
  await expect(overnightRow.getByRole('cell')).toHaveText(['9:00 PM', '3:00 AM (next day)']);
  await row.getByLabel('Until', { exact: true }).fill('21:00');
  await expect(bars).toHaveCount(0);
});

app('expenses are limited to signed-in members and fit narrow screens', async ({ app, page }) => {
  const { origin } = app;
  await page.goto(`${origin}/expenses`);
  await expect(page).toHaveURL(`${origin}/login?next=%2Fexpenses`);
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.patch(`${origin}/api/me`, { data: { setupStep: 0 } })).toBeOK();
  await page.goto(`${origin}/privacy`);
  await expect(page.getByRole('navigation', { name: 'Virtue Crew information' }).getByRole('link', { name: 'Virtue Crew expenses' })).toHaveCount(0);
  await page.goto(`${origin}/crew/about`);
  await expect(page.getByRole('link', { name: 'Virtue Crew expenses', exact: true })).toHaveCount(1);
  await page.goto(`${origin}/crew/open-source`);
  const commitment = page.getByRole('region', { name: 'Our Commitment', exact: true });
  await commitment.getByRole('paragraph').filter({ hasText: 'We also share a breakdown of' })
    .getByRole('link', { name: 'Virtue Crew expenses', exact: true }).click();
  await expect(page).toHaveURL(`${origin}/expenses`);
  await expect(page.getByRole('heading', { name: 'Virtue Crew expenses' })).toBeVisible();
  const table = page.getByRole('table', { name: /Recurring expenses/ });
  await expect(table.getByRole('columnheader')).toHaveText(['Item', 'Monthly equivalent', 'Annual estimate', 'Basis']);
  await expect(table.getByRole('row', { name: /Total recurring/ })).toContainText('$22.09');
  await expect(table.getByRole('row', { name: /Total recurring/ })).toContainText('$265.09');
  await expect(page.getByText(/Cloudflare Workers/i)).toHaveCount(0);
  await expect(page.getByText(/GitHub Pro/i)).toHaveCount(0);
  await expect(page.getByText('First-year projection including registration: $290.09.')).toBeVisible();
  await expect(page.getByText(/GitHub Actions usage is account-wide and not yet attributed specifically to Virtue Crew/i)).toBeVisible();
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.locator('html').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await page.locator('table').locator('..').evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
});

app('conversation drafts survive navigation and clear only after a successful send or sign-out', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newPage();
  await createViewer(page, peer, origin, 'draft-peer', 'Draft Peer');
  const { id } = await (await peer.request.get(origin + '/api/me')).json();
  await expect(await page.request.post(origin + '/api/chat/dm/' + id + '/messages', {
    data: { body: 'Existing direct conversation', clientId: 'draft-thread' },
  })).toBeOK();
  await page.goto(origin + '/chat');
  const conversations = page.getByRole('navigation', { name: 'Conversations' });
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const crew = conversations.getByRole('link', { name: 'Crew Chat', exact: true });
  const direct = conversations.getByRole('link', { name: 'Draft Peer', exact: true });
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await draft.fill('Crew draft');
  await expect(conversations.getByText('Draft', { exact: true })).toHaveCount(0);
  await direct.click();
  await expect(draft).toBeEmpty();
  await draft.fill('Private draft');
  await crew.click();
  await expect(draft).toHaveText('Crew draft');
  await nav.getByRole('link', { name: 'Meetups', exact: true }).click();
  await nav.getByRole('link', { name: 'Chat', exact: true }).click();
  await expect(draft).toHaveText('Crew draft');

  const path = origin + '/api/chat/crew/messages';
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let fail = true;
  await page.route(path, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    if (fail) {
      fail = false;
      return route.fulfill({ status: 503, json: { message: 'Try sending again.' } });
    }
    started.resolve();
    await release.promise;
    await route.continue();
  });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await send.click();
  await expect(page.getByText('Try sending again.', { exact: true })).toBeVisible();
  await expect(draft).toHaveText('Crew draft');
  const sent = page.waitForResponse(response => response.url() === path && response.request().method() === 'POST');
  try {
    await send.click();
    await started.promise;
    await direct.click();
    await expect(draft).toHaveText('Private draft');
    await expect(crew).not.toHaveAccessibleDescription(/\bDraft\b/);
    await crew.click();
    await expect(draft).toHaveText('Crew draft');
    await expect(page.getByRole('button', { name: /^Send(?:ing…)?$/ })).toBeDisabled();
    await direct.click();
  } finally {
    release.resolve();
  }
  expect((await sent).ok()).toBe(true);
  await expect(draft).toHaveText('Private draft');
  await crew.click();
  await expect(page.getByRole('log').getByText('Crew draft', { exact: true })).toBeVisible();
  await expect(draft).toBeEmpty();

  await page.getByRole('banner').getByRole('link', { name: 'Your Profile' }).click();
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await signIn(page, username);
  await nav.getByRole('link', { name: 'Chat', exact: true }).click();
  await direct.click();
  await expect(draft).toBeEmpty();
});

app('retrying a draft after navigation sends each version only once', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/chat`);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  const path = `${origin}/api/chat/crew/messages`;
  const lostResponses = new Set(['Unchanged draft', 'Original draft']);
  await page.route(path, async route => {
    if (route.request().method() !== 'POST' || !lostResponses.delete(route.request().postDataJSON().body)) {
      return route.continue();
    }
    await expect(await route.fetch()).toBeOK();
    await route.abort('failed');
  });

  async function leaveAfterLostResponse(text: string) {
    await draft.fill(text);
    await send.click();
    await expect(page.getByRole('alert')).toBeVisible();
    await nav.getByRole('link', { name: 'Meetups', exact: true }).click();
    await expect(draft).toHaveCount(0);
    await nav.getByRole('link', { name: 'Chat', exact: true }).click();
    await expect(draft).toHaveText(text);
  }

  await leaveAfterLostResponse('Unchanged draft');
  await send.click();
  await expect(draft).toBeEmpty();
  await leaveAfterLostResponse('Original draft');
  await draft.fill('Edited draft');
  await send.click();
  await expect(draft).toBeEmpty();

  const history = await page.request.get(path);
  await expect(history).toBeOK();
  const messages: { body: string }[] = await history.json();
  expect(messages.map(message => message.body)).toEqual(['Unchanged draft', 'Original draft', 'Edited draft']);
});

app('one-time exceptions save independently, confirm deletion, and expire while editing', async ({ app, page }) => {
  const { origin } = app;
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username, password } })).toBeOK();
  const saved = { windows: [], weekly: [{ days: [2], start: '09:00', end: '11:00', exceptions: [] }] };
  await expect(await page.request.put(origin + '/api/me/availability', { data: saved })).toBeOK();
  await page.goto(origin + '/free-time');
  const card = page.getByRole('region', { name: 'One-time Exceptions' });
  await expect(card.getByText('No upcoming exceptions.')).toBeVisible();
  const weekly = page.getByRole('group', { name: 'Weekly window 1', exact: true });
  await weekly.getByLabel('From', { exact: true }).fill('10:00');
  const add = card.getByRole('button', { name: 'Add an Exception', exact: true });
  await add.click();
  await page.getByRole('button', { name: 'Add a Date and Time' }).click();
  // Incomplete parent fields must not stop the independent exception form saving.
  const firstDate = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const lastDate = new Date(Date.now() + 6 * 86_400_000).toISOString().slice(0, 10);
  await card.getByLabel('Start date', { exact: true }).fill(firstDate);
  await card.getByLabel('Start time', { exact: true }).fill('12:00');
  await card.getByLabel('End date', { exact: true }).fill(lastDate);
  await card.getByLabel('End time', { exact: true }).fill('14:00');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await card.getByRole('button', { name: 'Save exception', exact: true }).click();
  await expect(page.getByText('Exception added.', { exact: true })).toBeVisible();
  await expect(card.getByRole('listitem')).toHaveCount(1);
  await expect(weekly.getByLabel('From', { exact: true })).toHaveValue('10:00');
  const persisted = await (await page.request.get(origin + '/api/me/availability')).json();
  expect(persisted.weekly).toEqual(saved.weekly);
  expect(persisted.windows).toEqual([]);
  const exceptions = await (await page.request.get(origin + '/api/me/availability-exceptions')).json();
  expect(exceptions).toHaveLength(1);
  expect(exceptions[0].start).toContain(firstDate);
  expect(exceptions[0].end).toContain(lastDate);
  await card.getByRole('button', { name: /^Delete exception/ }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(card.getByRole('listitem')).toHaveCount(1);
  await card.getByRole('button', { name: /^Delete exception/ }).click();
  await dialog.getByRole('button', { name: 'Delete exception', exact: true }).click();
  await expect(card.getByText('No upcoming exceptions.')).toBeVisible();
  expect(await (await page.request.get(origin + '/api/me/availability-exceptions')).json()).toEqual([]);

  const now = Date.now();
  await expect(await page.request.post(origin + '/api/me/availability-exceptions', {
    data: { start: new Date(now).toISOString(), end: new Date(now + 300_000).toISOString() },
  })).toBeOK();
  await page.clock.install({ time: new Date(now) });
  await page.reload();
  await expect(card.getByRole('listitem')).toHaveCount(1);
  await add.click();
  await card.getByLabel('Start time', { exact: true }).fill('15:00');
  // The browser clock advances independently; a stale server list must still hide expired rows.
  await page.clock.fastForward(300_001);
  await expect(card.getByRole('listitem')).toHaveCount(0);
  await expect(card.getByLabel('Start time', { exact: true })).toHaveValue('15:00');
  await page.route('**/api/me/availability-exceptions', route => route.request().method() === 'GET'
    ? route.fulfill({ status: 503, json: { message: 'Exceptions temporarily unavailable.' } }) : route.continue());
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card.getByText('Exceptions temporarily unavailable.')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Save exception', exact: true })).toBeDisabled();
  await expect(card.getByLabel('Start time', { exact: true })).toHaveValue('15:00');
});

app('readable text renders at least 12px on main screens at 390px and scales cleanly across desktop and 200% text', async ({ app, page, appBrowser }) => {
  test.setTimeout(180_000);
  const { origin } = app;
  await page.setViewportSize({ width: 390, height: 844 });

  async function findSmallText(screen: string) {
    return page.evaluate((label) => {
      const violations: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (!node.nodeValue || !node.nodeValue.trim()) continue;
        const el = node.parentElement;
        if (!el || el.closest('.sr-only')) continue;
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        const size = parseFloat(style.fontSize) * (el.currentCSSZoom ?? 1);
        if (size < 12) {
          violations.push(`${label}: ${el.tagName.toLowerCase()}.${String(el.className).trim().split(/\s+/).slice(0, 2).join('.')} "${node.nodeValue.trim().slice(0, 24)}" = ${size.toFixed(2)}px`);
        }
      }
      return violations;
    }, screen);
  }

  const renderedFontSize = (locator: Locator) =>
    locator.evaluate(el => parseFloat(getComputedStyle(el).fontSize) * (el.currentCSSZoom ?? 1));

  await page.goto(`${origin}/login`);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect(await findSmallText('sign-in')).toEqual([]);
  expect(await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBe(16);

  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.put(`${origin}/api/me/availability`, {
    data: { windows: [{ start: '2099-01-05T17:00:00.000Z', end: '2099-01-05T20:00:00.000Z' }], weekly: [] },
  })).toBeOK();
  const created = await page.request.post(`${origin}/api/meetups`, {
    data: { title: 'Readable Text Meetup', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60 },
  });
  await expect(created).toBeOK();
  const meetup = await created.json();
  await expect(await page.request.post(`${origin}/api/meetups/${meetup.id}/proposal`, {
    data: { start: '2099-01-05T18:00:00.000Z', proposalVersion: 0 },
  })).toBeOK();
  await expect(await page.request.post(`${origin}/api/meetups/${meetup.id}/rsvp`, {
    data: { answer: 'yes', proposalVersion: 1 },
  })).toBeOK();
  await expect(await page.request.post(`${origin}/api/chat/crew/messages`, {
    data: { body: 'Readable text message', clientId: randomUUID() },
  })).toBeOK();
  await expect(await page.request.post(`${origin}/api/meetups`, {
    data: { title: 'Second Readable Meetup', startDate: '2099-01-06', endDate: '2099-01-06', durationMinutes: 60 },
  })).toBeOK();

  for (const [screen, path] of [
    ['home', '/'],
    ['meetups', '/meetups'],
    ['meetup-detail', `/meetups/${meetup.id}`],
    ['crew', '/crew'],
    ['chat', '/chat'],
    ['free-time', '/free-time'],
    ['profile', '/profile'],
    ['about-you', '/profile#about'],
    ['sharing', '/profile#privacy'],
    ['setup', '/setup'],
  ] as const) {
    await page.goto(`${origin}${path}`);
    await page.waitForLoadState('networkidle');
    expect(await findSmallText(screen)).toEqual([]);
    expect(await page.evaluate(() => parseFloat(getComputedStyle(document.body).fontSize))).toBe(16);
  }

  // Assert 16px body/row titles and 14px secondary lines on named elements at 390px
  await page.goto(`${origin}/`);
  const homeUpdates = page.getByRole('region', { name: 'Updates to Your Meetups' });
  await expect(homeUpdates).toBeVisible();
  expect(await renderedFontSize(homeUpdates.locator('p').filter({ hasText: /^Readable Text Meetup$/ }))).toBe(16);
  expect(await renderedFontSize(homeUpdates.locator('time').first())).toBe(14);
  const aroundCrewLink = page.getByRole('region', { name: 'Around the Crew' }).getByRole('link').first();
  await expect(aroundCrewLink).toBeVisible();
  expect(await renderedFontSize(aroundCrewLink)).toBe(16);

  await page.goto(`${origin}/meetups`);
  const meetupListLink = page.getByRole('link', { name: /Readable Text Meetup/ }).first();
  await expect(meetupListLink).toBeVisible();
  expect(await renderedFontSize(meetupListLink)).toBe(16);

  await page.goto(`${origin}/meetups/${meetup.id}`);
  const attendeeName = page.getByRole('region', { name: 'Who’s Coming' }).getByRole('button', { name: username, exact: true }).first();
  await expect(attendeeName).toBeVisible();
  expect(await renderedFontSize(attendeeName)).toBe(16);
  expect(await renderedFontSize(page.locator('.meetup-when-where p').first())).toBe(16);

  await page.goto(`${origin}/chat`);
  const chatMsg = page.locator('.chat-message').filter({ hasText: 'Readable text message' });
  await expect(chatMsg).toBeVisible();
  expect(await renderedFontSize(chatMsg.locator('p').first())).toBe(16);
  expect(await renderedFontSize(chatMsg.locator('time').first())).toBe(12);

  await page.goto(`${origin}/profile#notifications`);
  await expect(page.locator('.setting strong').first()).toBeVisible();
  expect(await renderedFontSize(page.locator('.setting strong').first())).toBe(16);
  expect(await renderedFontSize(page.locator('.setting label span').first())).toBe(14);

  // Desktop control, heading, and content width checks at 768px (touch) and 1440px
  await using host = await appBrowser.newContext();
  await createViewer(page, host, origin, 'reply-host', 'Reply Host');
  await expect(await host.request.post(`${origin}/api/meetups`, {
    data: { title: 'Reply Wanted Meetup', startDate: '2099-01-05', endDate: '2099-01-05', durationMinutes: 60,
      start: '2099-01-05T18:00:00.000Z', acknowledgeAvailability: true },
  })).toBeOK();
  await using tabletContext = await appBrowser.newContext({
    viewport: { width: 768, height: 1024 },
    hasTouch: true,
    storageState: await page.context().storageState(),
  });
  const tablet = await tabletContext.newPage();
  for (const width of [768, 1440] as const) {
    const target = width === 768 ? tablet : page;
    await target.setViewportSize({ width, height: width === 768 ? 1024 : 900 });
    await target.goto(`${origin}/meetups`);
    await expect(target.getByRole('heading', { name: 'Meetups', exact: true })).toBeVisible();
    expect(await renderedFontSize(target.locator('h1').first())).toBe(34);
    expect(await renderedFontSize(target.locator('.brand').first())).toBe(17);
    const planBtn = target.getByRole('link', { name: 'Plan a Meetup' }).first();
    const planBox = await boundingBox(planBtn);
    expect(planBox.height).toBeGreaterThanOrEqual(44);
    expect(await renderedFontSize(planBtn)).toBe(14);
    expect((await boundingBox(planBtn.locator('svg').first())).height).toBeGreaterThanOrEqual(16);
    if (width === 768) {
      await target.getByRole('button', { name: /^Reply Needed/ }).click();
      const rsvp = target.locator('.meetup-row .rsvp-option').first();
      await expect(rsvp).toBeVisible();
      const rsvpBox = await boundingBox(rsvp);
      expect(rsvpBox.width).toBeGreaterThanOrEqual(44);
      expect(rsvpBox.height).toBeGreaterThanOrEqual(44);
    }
    if (width === 1440) {
      expect(await renderedFontSize(target.locator('body'))).toBe(16);
      const contentWidth = await target.evaluate(() => {
        const shell = document.querySelector('main.shell-width')!;
        const cs = getComputedStyle(shell);
        const rect = shell.getBoundingClientRect();
        return rect.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
      });
      expect(contentWidth).toBeCloseTo(1120, 0);
    }

    await target.goto(`${origin}/meetups/${meetup.id}`);
    const meetupDate = target.locator('.meetup-when-where h2');
    await expect(meetupDate).toBeVisible();
    // The date is an ordinary second-level heading, the same size as the others.
    expect(await renderedFontSize(meetupDate)).toBeGreaterThanOrEqual(16);
    expect(await renderedFontSize(meetupDate))
      .toBe(await renderedFontSize(target.getByRole('heading', { name: 'Who’s Coming', level: 2 })));
    const replyHeading = target.getByRole('heading', { name: 'Can you make it?', level: 3, exact: true });
    expect(await renderedFontSize(replyHeading)).toBe(16);
    expect((await boundingBox(target.locator('.rsvp-detail-option svg').first())).height).toBeGreaterThanOrEqual(16);

    await target.goto(`${origin}/profile#notifications`);
    const sw = target.locator('.switch').first();
    await expect(sw).toBeVisible();
    const swBox = await boundingBox(sw);
    expect(swBox.width).toBeGreaterThanOrEqual(43);
    expect(swBox.height).toBeGreaterThanOrEqual(26);
    expect(await renderedFontSize(target.getByRole('region', { name: 'Notifications' }).getByRole('heading', { level: 2 }).first()))
      .toBeGreaterThanOrEqual(16);

    await target.goto(`${origin}/help`);
    const searchInput = target.locator('input.faq-search-input');
    await expect(searchInput).toBeVisible();
    expect((await boundingBox(searchInput)).height).toBeGreaterThanOrEqual(44);
    await searchInput.fill('meetup');
    const clearBtn = target.getByRole('button', { name: 'Clear search', exact: true });
    await expect(clearBtn).toBeVisible();
    expect((await boundingBox(clearBtn)).height).toBeLessThanOrEqual((await boundingBox(searchInput)).height);

    await target.goto(`${origin}/chat`);
    const chatActions = target.getByRole('button', { name: 'Chat actions', exact: true });
    await expect(chatActions).toBeVisible();
    expect((await boundingBox(chatActions)).height).toBeGreaterThanOrEqual(44);

    await target.goto(`${origin}/profile`);
    await target.getByRole('button', { name: /^What’s New/ }).click();
    const changelogDialog = target.getByRole('dialog', { name: 'Changelog' });
    await expect(changelogDialog).toBeVisible();
    expect(await renderedFontSize(changelogDialog.locator('h2').first())).toBe(18);
    const closeChangelog = changelogDialog.getByRole('button', { name: 'Close changelog', exact: true });
    const closeBox = await boundingBox(closeChangelog);
    expect(closeBox.width).toBeGreaterThanOrEqual(44);
    expect(closeBox.height).toBeGreaterThanOrEqual(44);
    await target.keyboard.press('Escape');

    await target.goto(`${origin}/setup`);
    expect(await renderedFontSize(target.locator('.setup-header h1'))).toBeGreaterThanOrEqual(29);
  }

  // Controls drawn smaller than a finger still take a finger-sized tap on tablets.
  const photo = await readFile(join(__dirname, '../client/public/icons/virtue-crew-starburst-32.png'));
  await expect(await page.request.post(`${origin}/api/chat/crew/messages`, {
    data: { body: 'Readable photo', clientId: randomUUID(), photo: photo.toString('base64') },
  })).toBeOK();
  for (const width of [768, 1024]) {
    await tablet.setViewportSize({ width, height: 900 });
    await tablet.goto(`${origin}/profile#notifications`);
    await expectFingerTarget(tablet.locator('.switch').first());
    await tablet.goto(`${origin}/admin/users`);
    await expectFingerTarget(tablet.locator('.subnav').getByRole('link', { name: 'Users', exact: true }));
    await tablet.goto(`${origin}/chat`);
    await tablet.getByRole('button', { name: 'View photo' }).tap();
    const closePhoto = tablet.getByRole('button', { name: 'Close photo' });
    await expectFingerTarget(closePhoto);
    await closePhoto.tap();
    // Closing gives focus back to View photo one frame later. A key pressed before that would reopen the photo.
    await expect(tablet.getByRole('dialog', { name: 'Photo viewer' })).toHaveCount(0);
    await tablet.evaluate(() => new Promise(requestAnimationFrame));
    const message = tablet.getByRole('log').getByRole('listitem').filter({ hasText: 'Readable text message' });
    await tablet.keyboard.press('Shift');
    await message.getByRole('button', { name: 'Message actions' }).press('Enter');
    await tablet.getByRole('dialog', { name: 'Message Actions' }).getByRole('button', { name: 'Reply', exact: true }).tap();
    const cancelReply = tablet.getByRole('button', { name: 'Cancel reply' });
    await expectFingerTarget(cancelReply);
    await cancelReply.tap();
  }

  // On a tablet, section headings sit under the page title, level with a card title and above a plain heading.
  await tablet.setViewportSize({ width: 768, height: 1024 });
  await tablet.goto(origin);
  await expect(tablet.getByRole('heading', { name: 'Around the Crew' })).toBeVisible();
  for (const root of [16, 32]) {
    await tablet.evaluate(size => { document.documentElement.style.fontSize = `${size}px`; }, root);
    const title = await renderedFontSize(tablet.getByRole('heading', { level: 1 }));
    const section = await renderedFontSize(tablet.getByRole('heading', { name: 'Around the Crew' }));
    const card = await renderedFontSize(tablet.locator('main h3.text-lg').first());
    const plain = await renderedFontSize(tablet.locator('main h3:not(.text-lg)').first());
    expect(title).toBeGreaterThan(section);
    expect(section).toBeGreaterThanOrEqual(card);
    expect(card).toBeGreaterThan(plain);
  }

  // 200% text size at 390px with no horizontal overflow or clipped text
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '32px';
    });
  });
  for (const path of ['/', '/meetups', '/crew', '/chat', '/free-time', '/profile', '/setup']) {
    await page.goto(`${origin}${path}`);
    await page.waitForLoadState('networkidle');
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth > window.innerWidth,
      clipped: Array.from(document.querySelectorAll('main :is(h1, h2, p, a, button, label)')).filter(el => {
        if (el.closest('.subnav, .chat-conversations, [hidden], .chat-message-desktop-actions')) return false;
        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0' || cs.overflowX === 'auto' || cs.overflowX === 'scroll') return false;
        return el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2;
      }).map(el => `${el.tagName}.${el.className}: ${el.scrollWidth}>${el.clientWidth}`),
    }));
    expect(overflow.doc, `${path} horizontal overflow at 200%`).toBe(false);
    expect(overflow.clipped, `${path} clipped text at 200%`).toEqual([]);
  }
});

app('bottom safe-area inset is counted once for the save bar and toast above the mobile tab bar', async ({ app, page }) => {
  const { origin } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/profile#about`);
  const tabbar = page.locator('.mobile-tabbar');
  await expect(tabbar).toBeVisible();
  const baseTabbarBox = await boundingBox(tabbar);

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } });

  const nameField = page.getByLabel('Display name', { exact: true });
  await expect(nameField).toBeVisible();
  await nameField.fill('Safe Area Test');

  const saveBar = page.locator('.profile-save');
  await expect(saveBar).toBeVisible();
  const tabbarBox = await boundingBox(tabbar);
  const paddingBottom = await tabbar.evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingBottom));
  expect(paddingBottom).toBeGreaterThanOrEqual(34);
  expect(tabbarBox.height - baseTabbarBox.height).toBeCloseTo(34, 0);

  const saveBox = await boundingBox(saveBar);
  expect(Math.abs((saveBox.y + saveBox.height) - tabbarBox.y)).toBeLessThanOrEqual(1);

  await saveBar.getByRole('button', { name: 'Save changes', exact: true }).click();
  const toast = page.locator('.save-toast');
  await expect(toast).toBeVisible();
  const toastBox = await boundingBox(toast);
  expect(tabbarBox.y - (toastBox.y + toastBox.height)).toBeCloseTo(72, 0);

  // From 1024px the rail clears the top, bottom and left insets, and the page beside it adds no second left one.
  await page.setViewportSize({ width: 1180, height: 820 });
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 40, bottom: 34, left: 30, right: 36 } });
  const padding = (selector: string) => page.locator(selector).evaluate(node => {
    const { paddingTop, paddingRight, paddingBottom, paddingLeft } = getComputedStyle(node);
    return [paddingTop, paddingRight, paddingBottom, paddingLeft].map(parseFloat);
  });
  await expect.poll(() => padding('.topbar')).toEqual([40, 12, 34, 30]);
  expect((await padding('main')).filter((_, side) => side % 2)).toEqual([36, 24]);
});

async function mockWebPush(page: Page, options: {
  permission?: NotificationPermission;
  requestResult?: NotificationPermission;
  supported?: boolean;
  hasSubscription?: boolean;
} = {}) {
  await page.addInitScript(({ permission = 'default', requestResult = 'granted', supported = true, hasSubscription = false }) => {
    if (!supported) {
      Object.defineProperty(window, 'PushManager', { value: undefined, configurable: true });
      return;
    }
    let currentPermission = permission;
    let activeSubscription = hasSubscription ? {
      endpoint: 'https://fcm.googleapis.com/wp/mock-device',
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/wp/mock-device',
        keys: {
          p256dh: 'BO8x7Q7n0h4bW1M2lU5o3eX6zZ5nR7W3jM8sQ0dX8o5l6P3zZ1v2m8S1r6vQ9uG0V7h8P9J5lK2fL4uN5eM6nA',
          auth: 'AAECAwQFBgcICQoLDA0ODw',
        },
      }),
    } : null;
    Object.defineProperty(Notification, 'permission', { get: () => currentPermission, configurable: true });
    Notification.requestPermission = async () => {
      window.permissionRequested = (window.permissionRequested ?? 0) + 1;
      currentPermission = requestResult;
      return requestResult;
    };
    const registration = {
      pushManager: {
        getSubscription: async () => activeSubscription,
        subscribe: async () => {
          activeSubscription = {
            endpoint: 'https://fcm.googleapis.com/wp/mock-device',
            toJSON: () => ({
              endpoint: 'https://fcm.googleapis.com/wp/mock-device',
              keys: {
                p256dh: 'BO8x7Q7n0h4bW1M2lU5o3eX6zZ5nR7W3jM8sQ0dX8o5l6P3zZ1v2m8S1r6vQ9uG0V7h8P9J5lK2fL4uN5eM6nA',
                auth: 'AAECAwQFBgcICQoLDA0ODw',
              },
            }),
          };
          return activeSubscription;
        },
      },
    };
    Object.defineProperty(navigator.serviceWorker, 'register', { value: async () => registration, configurable: true });
    Object.defineProperty(navigator.serviceWorker, 'getRegistration', { value: async () => registration, configurable: true });
    Object.defineProperty(navigator.serviceWorker, 'ready', { value: Promise.resolve(registration), configurable: true });
  }, options);
}

app('setup notifications handles essentials, customize, already enabled, and device limitations', async ({ app, appBrowser: browser }) => {
  const { origin } = app;
  const essentials = ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder'];

  // 1. Permission granted, already enabled on reload, customize in place, finish setup.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await mockWebPush(page, { permission: 'default', requestResult: 'granted' });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await expect(await page.request.patch(`${origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
      let savedCategories: string[] = [];
      await page.route('**/api/notifications/status', route => route.fulfill({ json: { categories: savedCategories } }));
      await page.route('**/api/notifications/preferences', async route => {
        const body = route.request().postDataJSON() as { category: string; enabled: boolean };
        expect(body.category).toBe('essentials');
        expect(body.enabled).toBe(true);
        savedCategories = essentials;
        await route.fulfill({ json: { categories: savedCategories } });
      });

      await page.goto(`${origin}/setup`);
      await expect(page.getByRole('heading', { name: 'Hear about what matters', level: 1 })).toBeVisible();
      await expect(page.getByText('Messages to You')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Skip for Now', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await expect(page.getByText('The essentials are on')).toBeVisible();
      expect(await page.evaluate(() => window.permissionRequested)).toBe(1);
      expect(await page.evaluate(() => document.activeElement?.textContent)).toContain('The essentials are on');
      await expect(page.getByRole('button', { name: 'Finish Setup', exact: true })).toBeVisible();

      // Reload with existing subscription: shows status instead of asking again, and Customize opens full settings with focus.
      await mockWebPush(page, { permission: 'granted', hasSubscription: true });
      await page.reload();
      await expect(page.getByText('The essentials are on')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Finish Setup', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Customize', exact: true }).click();
      await expect(page.getByRole('switch', { name: 'Direct messages' })).toBeChecked();
      await expect(page.getByRole('switch', { name: 'Daily check-in reminders' })).not.toBeChecked();
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('section')))).toBe(true);
      await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
      await expect(page).toHaveURL(`${origin}/`);
    } finally { await context.close(); }
  }

  // 1b. Partial notifications on (only checkin): does not claim essentials coverage, still offers Turn On the Essentials & Customize.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await mockWebPush(page, { permission: 'granted', hasSubscription: true });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await expect(await page.request.patch(`${origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
      await page.route('**/api/notifications/status', route => route.fulfill({ json: { categories: ['checkin'] } }));

      await page.goto(`${origin}/setup`);
      await expect(page.getByText('Notifications are on for this device')).toBeVisible();
      await expect(page.getByText('You’ll hear about messages to you, meetup plans, and reminders on this device.')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Turn On the Essentials', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Customize', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Finish Setup', exact: true })).toBeVisible();
    } finally { await context.close(); }
  }

  // 1c. Delayed /status on an already-enabled device does not steal focus from Finish Setup.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await mockWebPush(page, { permission: 'granted', hasSubscription: true });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await expect(await page.request.patch(`${origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
      const releaseStatus = Promise.withResolvers<void>();
      const statusStarted = Promise.withResolvers<void>();
      await page.route('**/api/notifications/status', async route => {
        statusStarted.resolve();
        await releaseStatus.promise;
        await route.fulfill({ json: { categories: essentials } });
      });

      await page.goto(`${origin}/setup`);
      await statusStarted.promise;
      const heading = page.getByRole('heading', { name: 'Hear about what matters', level: 1 });
      await heading.focus();
      releaseStatus.resolve();
      await expect(page.getByText('The essentials are on')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Finish Setup', exact: true })).toBeVisible();
      expect(await heading.evaluate(node => node === document.activeElement)).toBe(true);
    } finally { await context.close(); }
  }

  // 2. Permission refused on prompt (with recovery once granted), failed request (with retry & succeed), blocked beforehand, unsupported, and occupied.
  for (const scenario of ['refused', 'failed', 'blocked', 'unsupported', 'occupied'] as const) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      if (scenario === 'refused') await mockWebPush(page, { permission: 'default', requestResult: 'denied' });
      else if (scenario === 'failed') await mockWebPush(page, { permission: 'default', requestResult: 'granted' });
      else if (scenario === 'blocked') await mockWebPush(page, { permission: 'denied' });
      else if (scenario === 'unsupported') await mockWebPush(page, { supported: false });
      else if (scenario === 'occupied') await mockWebPush(page, { permission: 'granted', hasSubscription: true });

      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await expect(await page.request.patch(`${origin}/api/me`, { data: { setupStep: 8 } })).toBeOK();
      if (scenario === 'occupied') {
        await page.route('**/api/notifications/status', route => route.fulfill({ json: { categories: [], occupied: true } }));
      }
      if (scenario === 'failed') {
        let failOnce = true;
        await page.route('**/api/notifications/preferences', async route => {
          if (failOnce) {
            failOnce = false;
            await route.fulfill({ status: 500, json: { message: 'Could not save.' } });
            return;
          }
          await route.fulfill({ json: { categories: essentials } });
        });
      }

      await page.goto(`${origin}/setup`);
      if (scenario === 'refused') {
        await expect(page.getByRole('button', { name: 'Skip for Now', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
        const guidance = page.getByRole('alert');
        await expect(guidance).toContainText(/Notifications are blocked/);
        expect(await guidance.evaluate(node => node === document.activeElement)).toBe(true);
        await expect(page.getByRole('button', { name: 'Finish Setup', exact: true })).toBeVisible();
        // When permission changes to granted, Try again clears the old refusal message, restores focus, and lets the member turn them on.
        await page.route('**/api/notifications/preferences', route => route.fulfill({ json: { categories: essentials } }));
        await page.evaluate(() => { Object.defineProperty(Notification, 'permission', { value: 'granted', configurable: true }); });
        await page.getByRole('button', { name: 'Try again', exact: true }).click();
        const turnOn = page.getByRole('button', { name: 'Turn On the Essentials', exact: true });
        await expect(turnOn).toBeVisible();
        await expect(page.getByText(/Notifications are blocked/)).toHaveCount(0);
        expect(await turnOn.evaluate(node => node === document.activeElement)).toBe(true);
        await turnOn.click();
        await expect(page.getByText('The essentials are on')).toBeVisible();
        await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
      } else if (scenario === 'failed') {
        await expect(page.getByRole('button', { name: 'Skip for Now', exact: true })).toBeVisible();
        await page.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
        await expect(page.getByText('Could not save.')).toBeVisible();
        await page.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
        await expect(page.getByText('The essentials are on')).toBeVisible();
        await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
      } else if (scenario === 'blocked') {
        await expect(page.getByRole('alert')).toContainText(/Notifications are blocked/);
        await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
      } else if (scenario === 'unsupported') {
        await expect(page.getByText(/does not support notifications/)).toBeVisible();
        await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
      } else if (scenario === 'occupied') {
        await expect(page.getByRole('alert')).toContainText('registered to another session');
        await page.getByRole('button', { name: 'Finish Setup', exact: true }).click();
      }
      await expect(page).toHaveURL(`${origin}/`);
    } finally { await context.close(); }
  }
});

withApp('weekly notification prompt handles essentials, retry, profile sync, and device limitations', async ({ app, appBrowser: browser }) => {
  const { origin } = app;
  const essentials = ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder'];

  // 1. Permission granted + failed request with retry + focus inside dialog + week still counts after failed request.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await mockWebPush(page, { permission: 'default', requestResult: 'granted' });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      let failOnce = true;
      await page.route('**/api/notifications/preferences', async route => {
        if (failOnce) {
          failOnce = false;
          await route.fulfill({ status: 500, json: { message: 'Temporary push error.' } });
          return;
        }
        await route.fulfill({ json: { categories: essentials } });
      });

      await page.goto(`${origin}/crew`);
      const prompt = page.getByRole('dialog', { name: 'Want a heads-up when plans change?' });
      await expect(prompt).toBeVisible();
      expect(await prompt.evaluate(node => node.contains(document.activeElement))).toBe(true);
      await expect(prompt.getByRole('button', { name: 'Not Now', exact: true })).toBeVisible();
      await expect(prompt.getByRole('link', { name: 'Customize', exact: true })).toHaveAttribute('href', '/profile#notifications');
      await prompt.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await expect(prompt.getByText('Temporary push error.')).toBeVisible();
      await expect(prompt).toBeVisible();

      // Reloading after a failed request does not re-claim the prompt: the week still counts from when it appeared.
      const promptAgain = page.waitForResponse(`${origin}/api/notifications/prompt`);
      await page.reload();
      expect(await (await promptAgain).json()).toEqual({ show: false });
      await expect(prompt).toBeHidden();

      // Re-open via mocked prompt and retry to succeed; permission is requested once.
      let promptSaved = false;
      await page.unroute('**/api/notifications/preferences');
      await page.route('**/api/notifications/preferences', async route => {
        const body = route.request().postDataJSON() as { enabled: boolean };
        promptSaved = body.enabled;
        await route.fulfill({ json: { categories: body.enabled ? essentials : [] } });
      });
      await page.route('**/api/notifications/status', route =>
        route.fulfill({ json: { categories: promptSaved ? essentials : [] } }));
      await page.route('**/api/notifications/prompt', route => route.fulfill({ json: { show: true } }));
      await page.goto(`${origin}/profile`);
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await expect(prompt).toBeHidden();
      expect(await page.evaluate(() => window.permissionRequested)).toBe(1);
      await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Notification settings saved.');

      // Profile's already-mounted notification settings refresh immediately and Disable all notifications works.
      await openProfileSection(page, 'Notifications');
      await expect(page.getByRole('switch', { name: 'Direct messages' })).toBeChecked();
      await page.getByRole('button', { name: 'Disable all notifications', exact: true }).click();
      await expect(page.getByRole('switch', { name: 'Direct messages' })).not.toBeChecked();
    } finally { await context.close(); }
  }

  // 2. Permission refused keeps prompt open with guidance.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await mockWebPush(page, { permission: 'default', requestResult: 'denied' });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await page.route('**/api/notifications/prompt', route => route.fulfill({ json: { show: true } }));
      await page.goto(`${origin}/crew`);
      const prompt = page.getByRole('dialog', { name: 'Want a heads-up when plans change?' });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await expect(prompt.getByText(/Notifications are blocked/)).toBeVisible();
      await expect(prompt).toBeVisible();
    } finally { await context.close(); }
  }

  // 3. Blocked beforehand, unsupported, and occupied fall back to single settings link.
  for (const scenario of ['blocked', 'unsupported', 'occupied'] as const) {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      if (scenario === 'blocked') await mockWebPush(page, { permission: 'denied' });
      else if (scenario === 'unsupported') await mockWebPush(page, { supported: false });
      else await mockWebPush(page, { permission: 'granted', hasSubscription: true });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await page.route('**/api/notifications/prompt', route => route.fulfill({ json: { show: true } }));
      if (scenario === 'occupied') {
        await page.route('**/api/notifications/status', route => route.fulfill({ json: { categories: [], occupied: true } }));
      }
      await page.goto(`${origin}/crew`);
      const prompt = page.getByRole('dialog', { name: 'Stay in touch' });
      await expect(prompt).toBeVisible();
      await expect(prompt.getByRole('button', { name: 'Turn On the Essentials' })).toHaveCount(0);
      await expect(prompt.getByRole('link', { name: 'Choose notifications' })).toHaveAttribute('href', '/profile#notifications');
    } finally { await context.close(); }
  }

  // 4. Android prompt reloads current registration before retrying after a lost response.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await page.addInitScript(() => {
        Object.assign(window, { androidBridge: {}, Capacitor: {
          PluginHeaders: [
            { name: 'App', methods: [{ name: 'getLaunchUrl', rtype: 'promise' }, { name: 'addListener' }, { name: 'removeListener', rtype: 'promise' }] },
            { name: 'NativeNotifications', methods: ['permission', 'askPermission', 'token', 'getBinding', 'saveBinding', 'clear', 'consumeTap'].map(name => ({ name, rtype: 'promise' })) },
          ],
          nativePromise: async (_plugin: string, method: string) => {
            if (method === 'permission' || method === 'askPermission') return { state: 'granted' };
            if (method === 'token') return { token: 'android-prompt-token' };
            if (method === 'getBinding') return {};
            return {};
          },
        } });
      });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      let bindingId: string | undefined;
      let firstSave = true;
      await page.route('https://www.virtue-crew.com/api/**', async route => {
        const { pathname, search } = new URL(route.request().url());
        const method = route.request().method();
        const cors = {
          'Access-Control-Allow-Origin': origin,
          'Access-Control-Allow-Credentials': 'true',
          'Access-Control-Allow-Headers': 'content-type,x-notification-member-id,x-chat-member-id,x-activity-member-id',
          'Access-Control-Allow-Methods': 'GET, POST',
        };
        if (method === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        if (pathname === '/api/notifications/prompt') return route.fulfill({ headers: cors, json: { show: true } });
        if (pathname === '/api/notifications/native/status') {
          return route.fulfill({ headers: cors, json: { available: true, categories: bindingId ? essentials : [], bindingId } });
        }
        if (pathname === '/api/notifications/native/preferences') {
          const body = route.request().postDataJSON() as { bindingId?: string };
          if (firstSave) {
            firstSave = false;
            bindingId = 'committed-binding-1';
            await route.abort('failed');
            return;
          }
          expect(body.bindingId).toBe('committed-binding-1');
          return route.fulfill({
            headers: cors,
            json: { available: true, categories: essentials, bindingId, expiresAt: Date.now() + 60_000 },
          });
        }
        if (pathname.startsWith('/api/chat/socket.io') || pathname === '/api/meetups/events') {
          return route.fulfill({ status: 503, headers: cors });
        }
        if (method !== 'GET') return route.fulfill({ status: 204, headers: cors });
        const response = await page.request.get(origin + pathname + search);
        await route.fulfill({ response, headers: { ...response.headers(), ...cors } });
      });

      await page.goto(`${origin}/crew`);
      const prompt = page.getByRole('dialog', { name: 'Want a heads-up when plans change?' });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await expect(prompt).toBeHidden();
    } finally { await context.close(); }
  }

  // 5. Navigating to /profile#notifications (paused) while saving prevents prompt from reopening on return Home.
  {
    const context = await browser.newContext();
    try {
      const page = await context.newPage();
      await mockWebPush(page, { permission: 'default', requestResult: 'granted' });
      await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
      await page.route('**/api/notifications/prompt', route => route.fulfill({ json: { show: !promptSaved } }));
      let promptSaved = false;
      const saveStarted = Promise.withResolvers<void>();
      const releaseSave = Promise.withResolvers<void>();
      await page.route('**/api/notifications/preferences', async route => {
        saveStarted.resolve();
        await releaseSave.promise;
        promptSaved = true;
        await route.fulfill({ json: { categories: essentials } });
      });

      await page.goto(`${origin}/profile#notifications`);
      await page.getByRole('link', { name: 'Virtue Crew' }).click();
      await expect(page).toHaveURL(`${origin}/`);
      const prompt = page.getByRole('dialog', { name: 'Want a heads-up when plans change?' });
      await expect(prompt).toBeVisible();
      await prompt.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
      await saveStarted.promise;
      await page.goBack();
      await expect(page).toHaveURL(`${origin}/profile#notifications`);
      releaseSave.resolve();
      await expect(page.locator('.save-toast').getByRole('status')).toHaveText('Notification settings saved.');
      await page.goForward();
      await expect(page).toHaveURL(`${origin}/`);
      await expect(prompt).toHaveCount(0);
    } finally { await context.close(); }
  }
});

app('profile notification settings offers Turn On the Essentials above the full list', async ({ app, page }) => {
  await mockWebPush(page, { permission: 'granted', hasSubscription: true });
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  let holdStatus = false;
  const statusStarted = Promise.withResolvers<void>();
  const releaseStatus = Promise.withResolvers<void>();
  await page.route('**/api/notifications/status', async route => {
    if (holdStatus) {
      statusStarted.resolve();
      await releaseStatus.promise;
    }
    await route.fulfill({ json: { categories: ['checkin'] } });
  });
  await page.route('**/api/notifications/preferences', async route => {
    const body = route.request().postDataJSON() as { category: string; enabled: boolean };
    expect(body.category).toBe('essentials');
    expect(body.enabled).toBe(true);
    await route.fulfill({ json: { categories: ['direct', 'mention', 'invitation', 'proposal', 'confirmed', 'reminder', 'checkin'] } });
  });

  await page.goto(`${app.origin}/profile#notifications`);
  await expect(page.getByRole('switch', { name: 'Daily check-in reminders' })).toBeChecked();
  holdStatus = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await statusStarted.promise;
  await page.getByRole('button', { name: 'Turn On the Essentials', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Direct messages' })).toBeChecked();
  releaseStatus.resolve();
  await page.waitForTimeout(100);
  await expect(page.getByRole('switch', { name: 'Direct messages' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Daily check-in reminders' })).toBeChecked();
});
app('Home relative times update while the page stays open and on resume', async ({ page, app }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.clock.install({ time: new Date('2026-12-05T09:00:00Z') });
  let feed = [{
    key: 'meetup-1', kind: 'meetup', createdAt: Date.parse('2026-12-05T08:59:50Z'),
    href: '/meetups/1', title: 'Morning walk', detail: null,
  }];
  await page.route('**/api/home', route => route.fulfill({ json: {
    feed, featured: null, yourMeetups: [], attention: [], reminders: [], ideasGainingInterest: [],
  } }));
  await page.goto(app.origin);
  const times = page.getByRole('region', { name: 'Around the Crew' }).locator('time');
  await expect(times).toHaveText(['Just now']);
  await page.clock.runFor(60_000);
  await expect(times).toHaveText(['1 min ago']);

  feed = [
    {
      key: 'meetup-2', kind: 'meetup', createdAt: Date.parse('2026-12-05T10:30:00Z'),
      href: '/meetups/2', title: 'Late morning coffee', detail: null,
    },
    ...feed,
  ];
  await page.clock.setFixedTime(new Date('2026-12-05T11:00:00Z'));
  await page.evaluate(() => window.dispatchEvent(new Event('virtue-crew:android-resume')));
  await expect(times).toHaveText(['30 min ago', '2 hr ago']);
});

app('device time zone appears only when it differs from the meetup planning zone', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const future = new Date(Date.now() + 2 * 86_400_000);
  const dateStr = new Intl.DateTimeFormat('sv-SE', { timeZone: pacificZone }).format(future);
  const startIso = new Date(Date.parse(`${dateStr}T18:00:00Z`)).toISOString();
  const endIso = new Date(Date.parse(`${dateStr}T19:00:00Z`)).toISOString();
  await expect(await page.request.put(`${origin}/api/me/availability`, {
    data: { windows: [{ start: startIso, end: endIso }], weekly: [] },
  })).toBeOK();
  const created = await page.request.post(`${origin}/api/meetups`, {
    data: { title: 'Pacific Coffee', startDate: dateStr, endDate: dateStr, durationMinutes: 60, planningTimeZone: pacificZone },
  });
  await expect(created).toBeOK();
  const { id } = await created.json() as { id: number };
  await expect(await page.request.post(`${origin}/api/meetups/${id}/proposal`, {
    data: { proposalVersion: 0, start: startIso, acknowledgeAvailability: true },
  })).toBeOK();
  await expect(await page.request.post(`${origin}/api/chat/crew/messages`, {
    data: { meetupId: id, clientId: 'tz-card' },
  })).toBeOK();

  await using nyContext = await appBrowser.newContext({ timezoneId: 'America/New_York' });
  const nyPage = await nyContext.newPage();
  await expect(await nyPage.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();

  await nyPage.goto(origin);
  await expect(nyPage.getByRole('region', { name: nextMeetup }).locator('time')).toContainText(/E[SD]T$/);
  await nyPage.goto(`${origin}/meetups`);
  await expect(nyPage.locator(`#meetup-row-${id}`)).toContainText(/E[SD]T/);
  await nyPage.goto(`${origin}/chat`);
  await expect(nyPage.getByRole('log').getByRole('link', { name: 'Pacific Coffee' }).locator('time')).toContainText(/E[SD]T$/);
  await nyPage.goto(`${origin}/meetups/new`);
  await nyPage.getByLabel('What are we doing?', { exact: true }).fill('Zone Test');
  await nyPage.getByLabel('What day?', { exact: true }).fill(dateStr);
  await expect(nyPage.getByRole('region', { name: 'Selected dates' }).locator('.time-option').first()).toContainText(/E[SD]T/);

  await page.goto(origin);
  await expect(page.getByRole('region', { name: nextMeetup }).locator('time')).toHaveText(/· \d{1,2}:\d{2} [AP]M$/);
  await page.goto(`${origin}/meetups`);
  await expect(page.locator(`#meetup-row-${id}`)).not.toContainText(/P[SD]T|E[SD]T/);
  await page.goto(`${origin}/chat`);
  await expect(page.getByRole('log').getByRole('link', { name: 'Pacific Coffee' }).locator('time')).toHaveText(/· \d{1,2}:\d{2} [AP]M$/);
  await page.goto(`${origin}/meetups/new`);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Zone Test');
  await page.getByLabel('What day?', { exact: true }).fill(dateStr);
  await expect(page.getByRole('region', { name: 'Selected dates' }).locator('.time-option').first()).not.toContainText(/P[SD]T|E[SD]T/);
});

app('a planning draft survives Free Time and lasts only as long as the signed-in session', async ({ app, page, appBrowser }) => {
  test.slow();
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await createViewer(page, await appBrowser.newContext(), origin, 'draft-other');
  const date = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
  await expect(await page.request.post(`${api}/meetups`, {
    data: { title: 'Source meetup', meetupType: 'inPerson', startDate: date, endDate: date, durationMinutes: 60,
      start: `${date}T20:00:00.000Z`, acknowledgeAvailability: true },
  })).toBeOK();
  const idea = await page.request.post(`${api}/activity-ideas`, { data: { title: 'Idea picnic' } });
  await expect(idea).toBeOK();
  await expect(await page.request.put(`${api}/activity-ideas/${(await idea.json()).id}/volunteer`,
    { data: { volunteering: true } })).toBeOK();

  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const title = page.getByLabel('What are we doing?', { exact: true });
  const day = page.getByLabel('What day?', { exact: true });
  const time = page.getByLabel('Start time', { exact: true });
  const description = page.getByLabel('Description', { exact: true });
  // Every move is a link inside the app, because a reload is allowed to clear the draft.
  async function openNew() {
    await nav.getByRole('link', { name: 'Meetups', exact: true }).click();
    await page.getByRole('link', { name: 'Plan a Meetup' }).first().click();
    await expect(page.getByRole('heading', { name: 'Plan a Meetup', exact: true })).toBeVisible();
  }
  async function signOut() {
    await page.getByRole('link', { name: 'Your Profile' }).click();
    await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
    await expect(page.getByLabel('Username')).toBeVisible();
  }
  async function fillDraft() {
    await title.fill('Secret draft');
    await day.fill(date);
    await typeTime(page, '14:00');
  }

  await page.goto(`${origin}/meetups/new`);
  await expect(page.getByText('Add your free time and we’ll find when most of the crew can come.')).toBeVisible();
  await fillDraft();
  await openMoreDetails(page);
  await description.fill('Private plan');
  await expect(planButton(page)).toHaveText(/^Propose .+ · 2:00 PM$/);
  await planButton(page).click();
  await expect(page.getByRole('checkbox', { name: /I’m available for this meetup/ })).toBeFocused();

  await page.getByRole('link', { name: 'Add My Free Time' }).click();
  await expect(page.getByRole('heading', { name: 'Free Time', exact: true })).toBeVisible();
  // Saving free time on another day brings suggestions, and keeps what was typed.
  await saveWindow(page, new Date(Date.now() + 9 * 86_400_000).toISOString().slice(0, 10), '13:00', '14:00');
  await page.goBack();
  const toast = page.getByRole('status').filter({ hasText: 'Free time saved.' });
  await expect(toast).toBeVisible();
  const bar = await boundingBox(page.locator('.plan-actions'));
  const notice = await boundingBox(toast);
  expect(notice.y + notice.height).toBeLessThanOrEqual(bar.y);
  await expect(title).toHaveValue('Secret draft');
  await expect(day).toHaveValue(date);
  await expect(time).toHaveValue('14:00');
  await openNew();
  await expect(title).toHaveValue('Secret draft');

  expect(await page.evaluate(() => JSON.stringify([
    { ...localStorage }, { ...sessionStorage }, decodeURIComponent(location.href), history.state,
  ]))).not.toMatch(/Secret draft|Private plan|14:00/);

  // A duplicate and an idea each keep their own draft.
  await nav.getByRole('link', { name: 'Meetups', exact: true }).click();
  await page.getByRole('main').getByRole('link', { name: /Source meetup/ }).first().click();
  await openMeetupMenu(page);
  await page.getByRole('link', { name: 'Duplicate meetup' }).click();
  await expect(title).toHaveValue('Source meetup');
  await expect(day).toHaveValue('');
  await title.fill('Copied draft');
  await nav.getByRole('link', { name: 'Meetups', exact: true }).click();
  await page.getByRole('navigation', { name: 'Meetup sections' }).getByRole('link', { name: 'Activity Ideas' }).click();
  await page.getByRole('link', { name: 'Create Meetup from Idea' }).click();
  await expect(title).toHaveValue('Idea picnic');
  await expect(day).toHaveValue('');
  await day.fill(date);
  await openMoreDetails(page);
  await description.fill('Bring a blanket');
  await nav.getByRole('link', { name: 'Free Time', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Free Time', exact: true })).toBeVisible();
  await page.goBack();
  await expect(title).toHaveValue('Idea picnic');
  await expect(day).toHaveValue(date);
  await expect(description).toHaveValue('Bring a blanket');
  await openNew();
  await expect(title).toHaveValue('Secret draft');
  await nav.getByRole('link', { name: 'Meetups', exact: true }).click();
  await page.getByRole('main').getByRole('link', { name: /Source meetup/ }).first().click();
  await openMeetupMenu(page);
  await page.getByRole('link', { name: 'Duplicate meetup' }).click();
  await expect(title).toHaveValue('Copied draft');

  // Signing out, for the same member and for another one.
  await signOut();
  await signIn(page, username);
  await openNew();
  await expect(title).toHaveValue('');
  await fillDraft();
  await signOut();
  await signIn(page, 'draft-other');
  await openNew();
  await expect(title).toHaveValue('');
  await signOut();
  await signIn(page, username);
  await openNew();
  await expect(title).toHaveValue('');

  // A session that ends on its own.
  await fillDraft();
  await page.context().clearCookies();
  // The app may notice on its own and remove the link before it can be clicked.
  await nav.getByRole('link', { name: 'Free Time', exact: true }).click({ timeout: 5_000 }).catch(() => {});
  await expect(page.getByLabel('Username')).toBeVisible();
  await signIn(page, username);
  await openNew();
  await expect(title).toHaveValue('');

  await fillDraft();
  await page.reload();
  await expect(title).toHaveValue('');

  // Proposing clears it.
  await fillDraft();
  await page.getByRole('checkbox', { name: /I’m available for this meetup/ }).check();
  await planButton(page).click();
  await expect(page).toHaveURL(`${origin}/meetups`);
  await openNew();
  await expect(title).toHaveValue('');
});

app('planning says when a day has no room, clears a stale time and keeps a hidden error in view', async ({ app, page }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  await expect(await page.request.put(`${api}/me/availability`, {
    data: { weekly: [], windows: [{ start: `${day(7)}T20:00:00.000Z`, end: `${day(7)}T21:00:00.000Z` }] },
  })).toBeOK();
  await page.goto(`${origin}/meetups/new`);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Room check');
  const date = page.getByLabel('What day?', { exact: true });
  const listed = page.getByRole('region', { name: 'Selected dates' }).getByRole('radio');
  const cleared = page.getByText('The time you picked no longer applies. Pick a time again.');

  await date.fill(day(8));
  await expect(page.getByText('Your saved free time has no room for 1 hour on this date.', { exact: false })).toBeVisible();
  await expect(listed).toHaveCount(0);
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await expect(page.getByRole('region', { name: 'Nearby Dates' }).getByRole('radio')).toHaveCount(1);

  await date.fill(day(7));
  await listed.check();
  await expect(planButton(page)).toHaveText(/^Propose /);
  await page.getByRole('radio', { name: '2 hours', exact: true }).check({ force: true });
  await expect(cleared).toBeVisible();
  await expect(planButton(page)).toHaveText('Pick a Time to Continue');
  await page.getByRole('radio', { name: '30 min', exact: true }).check({ force: true });
  await listed.first().check();
  await expect(cleared).toHaveCount(0);
  await date.fill(day(9));
  await expect(cleared).toBeVisible();
  await date.fill(day(7));

  // A required field under More Details is opened and focused.
  await openMoreDetails(page);
  await page.getByLabel('Repeat', { exact: true }).selectOption('weekly');
  await page.getByLabel('Ends', { exact: true }).selectOption('date');
  await openMoreDetails(page);
  const end = page.getByLabel('Series end date');
  await expect(end).toBeHidden();
  await listed.first().check();
  await expect(planButton(page)).toHaveText('Review Dates');
  await planButton(page).click();
  await expect(end).toBeFocused();
});

app('planning a meetup on a clock-change day asks which hour and refuses a skipped one', async ({ app, page }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await expect(await page.request.post(`${api}/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/meetups/new`);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Clock change');
  const date = page.getByLabel('What day?', { exact: true });
  const time = page.getByLabel('Start time', { exact: true });
  await date.fill('2027-03-14');
  await time.fill('02:30');
  await expect(page.getByText('Choose a time that exists on this date.')).toBeVisible();
  await expect(planButton(page)).toHaveText('Pick a Time to Continue');
  await date.fill('2027-11-07');
  await time.fill('01:30');
  const occurrence = page.getByLabel('Time occurrence');
  await expect(planButton(page)).toHaveText(/^Propose Sun, Nov 7.* · 1:30 AM$/);
  await planButton(page).click();
  await expect(occurrence).toBeFocused();
  await occurrence.selectOption('2027-11-07T09:30:00.000Z');
  const available = page.getByRole('checkbox', { name: /I’m available for this meetup/ });
  await expect(available).toBeVisible();
  await planButton(page).click();
  await expect(available).toBeFocused();
  await available.check();
  await planButton(page).click();
  await expect(page).toHaveURL(`${origin}/meetups`);
  const [meetup] = await (await page.request.get(`${api}/meetups`)).json();
  expect(meetup.proposedStart).toBe('2027-11-07T09:30:00.000Z');
});

app('Chat groups one person\u2019s messages, keeps full times, and names the message box', async ({ app, page, context }) => {
  const origin = await app.configureRoot();
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using writer = await page.context().browser()!.newContext();
  await createViewer(context, writer, origin, 'chat-group-writer', 'Casey');
  const author: { displayName: string } = await (await writer.request.get(`${origin}/api/me`)).json();
  const viewer: { displayName: string } = await (await context.request.get(`${origin}/api/me`)).json();
  const path = `${origin}/api/chat/crew/messages`;
  const post = async (body: string, clientId: string, replyToId?: number, from: BrowserContext = writer) => {
    const response = await from.request.post(path, { data: { body, clientId, replyToId } });
    await expect(response).toBeOK();
    return (await response.json()) as { id: number; createdAt: number };
  };
  const first = await post('First of a run', 'run-1');
  const second = await post('Second of a run', 'run-2');
  const answer = await post('A reply in the run', 'run-3', first.id);
  await post('After the reply', 'run-4');
  await post('My first', 'mine-1', undefined, context);
  const mine = await post('My second', 'mine-2', undefined, context);
  // The server stamps edits with its own clock, so move this one to the next day in transit.
  await page.route(/\/api\/chat\/crew\/messages(\?.*)?$/, async route => {
    const response = await route.fetch();
    const rows: { body: string; createdAt: number; editedAt: number | null }[] = await response.json();
    await route.fulfill({ response, json: rows.map(row => row.body === 'Second of a run'
      ? { ...row, editedAt: row.createdAt + 25 * 3_600_000 } : row) });
  });
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log', { name: 'Message history' });
  const row = (body: string) => history.getByRole('listitem').filter({ has: page.locator('.chat-markdown').getByText(body, { exact: true }) });
  const sender = (body: string) => row(body).getByRole('button', { name: author.displayName, exact: true });
  await expect(sender('First of a run')).toBeVisible();
  await expect(sender('Second of a run')).toHaveCount(0);
  await expect(sender('A reply in the run')).toBeVisible();
  await expect(sender('After the reply')).toHaveCount(0);

  // The photo sits beside the last message of each group.
  for (const [body, count] of [['First of a run', 0], ['Second of a run', 1], ['A reply in the run', 0], ['After the reply', 1], ['My second', 0]] as const) {
    await expect(row(body).locator('.chat-message-photo')).toHaveCount(count);
  }

  // Every message names its author and gives its full time to screen readers and on hover.
  for (const [body, { displayName }] of [['First of a run', author], ['Second of a run', author], ['After the reply', author],
    ['My first', viewer], ['My second', viewer]] as const) {
    await expect(row(body).locator('.chat-message-heading')).toContainText(displayName);
    await expect(row(body).locator('time .sr-only')).toHaveText(/^Sent \w{3} \d+, \d{4}, \d{1,2}:\d{2} [AP]M/);
    await expect(row(body).locator('.chat-bubble')).toHaveAttribute('title', new RegExp(`^${displayName}\\. Sent \\w{3} \\d+, \\d{4}`));
  }

  // The viewer's own group shows no name, and one time under its last message.
  for (const body of ['My first', 'My second']) {
    await expect(row(body).getByText(viewer.displayName, { exact: true })).toHaveClass('sr-only');
  }
  await expect(row('My first').locator('time [aria-hidden]')).toHaveCount(0);
  const ownClock = await page.evaluate(sentAt => new Date(sentAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), mine.createdAt);
  await expect(row('My second').locator('time [aria-hidden]')).toHaveText(ownClock);
  await expect(row('After the reply').locator('time [aria-hidden]')).toHaveCount(0);
  const expected = await page.evaluate(sentAt => {
    const full = (instant: number) => new Intl.DateTimeFormat('en-US', {
      month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
    }).format(instant);
    return `Sent ${full(sentAt)}. Edited ${full(sentAt + 25 * 3_600_000)}`;
  }, second.createdAt);
  const time = row('Second of a run').locator('time');
  await expect(time.locator('[aria-hidden]')).toHaveText('Edited');
  await expect(time.locator('.sr-only')).toHaveText(expected);
  await expect(time).toHaveAttribute('title', expected);
  await expect(time).toHaveAttribute('datetime', new Date(second.createdAt).toISOString());
  await expect(row('First of a run').locator('time [aria-hidden]')).toHaveText(/^\d{1,2}:\d{2} [AP]M$/);

  // A grouped row's hover actions take no room, so its text starts at the top even on a narrow screen.
  await page.setViewportSize({ width: 320, height: 720 });
  const grouped = row('Second of a run');
  // Measured together, because Chat can still be scrolling after the resize.
  expect(await grouped.evaluate(node => node.querySelector('.chat-markdown')!.getBoundingClientRect().y - node.getBoundingClientRect().y))
    .toBeLessThan(16);
  await page.setViewportSize({ width: 1280, height: 720 });

  // A grouped message keeps its own actions.
  await row('Second of a run').hover();
  await row('Second of a run').getByRole('button', { name: 'Reply to message' }).click();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(page.getByRole('button', { name: 'Cancel reply' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel reply' }).click();

  // Deleting a reply keeps the group break it made.
  await expect(await context.request.delete(`${path}/${answer.id}`)).toBeOK();
  await expect(history.locator(`[data-message-id="${answer.id}"]`).getByText('Message Deleted', { exact: true })).toBeVisible();
  await expect(history.locator(`[data-message-id="${answer.id}"] .chat-sender`)).toBeVisible();

  // Deleting the first message of a group leaves the name on it and the next one grouped.
  await expect(await context.request.delete(`${path}/${first.id}`)).toBeOK();
  const deleted = history.locator(`[data-message-id="${first.id}"]`);
  await expect(deleted.getByText('Message Deleted', { exact: true })).toBeVisible();
  await expect(deleted.getByRole('button', { name: author.displayName, exact: true })).toBeVisible();
  await expect(sender('Second of a run')).toHaveCount(0);

  const hint = () => draft.evaluate(node => getComputedStyle(node, '::before').content);
  const expectHint = async (text: string) => {
    await expect(draft).toHaveAccessibleName('Message');
    await expect(draft).toHaveAttribute('aria-placeholder', text);
    await expect.poll(hint).toContain(text);
    await expect(draft).toHaveText('');
    await draft.fill('Typed words');
    await expect.poll(hint).toBe('none');
    await expect(draft).toHaveText('Typed words');
    await draft.fill('');
    await expect.poll(hint).toContain(text);
    await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  };
  await expectHint('Message the crew');
  // Only the operator can write announcements.
  await context.clearCookies();
  await signInOperator(context, origin);
  await page.goto(`${origin}/chat/announcements`);
  await expectHint('Post an announcement');
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await page.context().browser()!.newContext();
  await createViewer(context, peer, origin, 'chat-hint-peer', 'Priya');
  const priya = await (await peer.request.get(`${origin}/api/me`)).json();
  await page.goto(`${origin}/chat/dm/${priya.id}`);
  await expectHint('Message Priya');
  const expectFits = async () => {
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(draft).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
    await page.setViewportSize({ width: 1280, height: 720 });
  };
  await expectFits();
  await page.goto(`${origin}/chat/announcements`);
  await expect(history).toBeVisible();
  await context.clearCookies();
  await signInOperator(context, origin);
  await page.reload();
  await expectFits();
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await page.goto(`${origin}/chat/dm/${priya.id}`);
  await draft.fill('Just this');
  await draft.press('Enter');
  await expect(history.getByText('Just this', { exact: true })).toBeVisible();
  const sent = await (await context.request.get(`${origin}/api/chat/dm/${priya.id}/messages`)).json();
  expect(sent.map((message: { body: string }) => message.body)).toEqual(['Just this']);
});

app('loading older messages holds the place when the old first message joins a group', async ({ app, page, context }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using writer = await page.context().browser()!.newContext();
  await createViewer(context, writer, origin, 'chat-run-writer', 'Casey');
  let lastId = 0;
  for (let index = 0; index < 60; index++) {
    const sent = await writer.request.post(`${origin}/api/chat/crew/messages`, {
      data: { body: `Run message ${index}`, clientId: `run-${index}` },
    });
    await expect(sent).toBeOK();
    lastId = (await sent.json()).id;
  }
  // Read them first, so the New Messages line does not split the group.
  await expect(await context.request.put(`${origin}/api/chat/crew/read`, { data: { messageId: lastId } })).toBeOK();
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log', { name: 'Message history' });
  await expect(history.getByText('Run message 59', { exact: true })).toBeVisible();
  const oldFirst = history.getByRole('listitem').filter({ has: page.getByText('Run message 10', { exact: true }) });
  await expect(history.getByRole('separator', { name: 'New Messages' })).toHaveCount(0);
  await expect(oldFirst.getByRole('button', { name: 'Casey', exact: true })).toHaveCount(1);
  await history.evaluate(node => { node.scrollTop = 0; });
  await expect(page.getByRole('button', { name: 'Jump to bottom' })).toBeVisible();
  const text = history.getByText('Run message 10', { exact: true });
  const before = (await boundingBox(text)).y;
  await page.getByRole('button', { name: 'Load older messages' }).click();
  await expect(history.getByText('Run message 0', { exact: true })).toBeAttached();
  await expect(oldFirst.getByRole('button', { name: 'Casey', exact: true })).toHaveCount(0);
  // The Load older messages button leaves with the last page, so allow only for that.
  await expect.poll(async () => Math.abs((await boundingBox(text)).y - before)).toBeLessThanOrEqual(1);
});

app('no Chat reminder shows while typing on a short phone screen', async ({ app, appBrowser }) => {
  const { origin } = app;
  const mobile = await appBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 700 } });
  try {
    await mobile.addInitScript(() => {
      Math.random = () => 0;
      Object.defineProperty(Notification, 'permission', { value: 'granted' });
    });
    await expect(await mobile.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    await expect(await mobile.request.patch(`${origin}/api/me`, { data: { aboutMe: 'Hello', sobrietyDate: '2020-01-01' } })).toBeOK();
    const page = await mobile.newPage();
    await page.goto(`${origin}/chat`);
    const hint = page.getByText('Press and hold a message for actions.');
    const draft = page.getByRole('textbox', { name: 'Message', exact: true });
    await expect(hint).toBeVisible();
    await page.locator('#root').evaluate(shell => shell.style.setProperty('--chat-viewport-height', '300px'));
    await draft.focus();
    await expect(hint).toBeHidden();
    await draft.blur();
    await expect(hint).toBeVisible();

    await page.locator('#root').evaluate(shell => shell.style.removeProperty('--chat-viewport-height'));
    await expect(await mobile.request.patch(`${origin}/api/me`, { data: { aboutMe: '' } })).toBeOK();
    await page.getByRole('button', { name: 'Got it', exact: true }).click();
    await page.reload();
    const bio = page.getByRole('region', { name: 'Add a bio' });
    await expect(bio).toBeVisible();
    await page.locator('#root').evaluate(shell => shell.style.setProperty('--chat-viewport-height', '300px'));
    await draft.focus();
    await expect(bio).toBeHidden();
    await draft.blur();
    await expect(bio).toBeVisible();
  } finally {
    await mobile.close();
  }
});

app('a grouped message\u2019s actions stay inside its own row, and deleting it keeps focus there', async ({ app, page, context }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const noRoom = 'A message that is long enough to leave no room for its actions on a phone screen';
  for (const [index, body] of ['Message A', 'Message B', noRoom, 'Message C'].entries()) {
    await expect(await context.request.post(`${origin}/api/chat/crew/messages`, { data: { body, clientId: `own-${index}` } })).toBeOK();
  }
  await page.goto(`${origin}/chat`);
  const history = page.getByRole('log', { name: 'Message history' });
  const row = (body: string) => history.getByRole('listitem').filter({ has: page.locator('.chat-markdown').getByText(body, { exact: true }) });
  await expect(row('Message C')).toBeVisible();
  const actions = (body: string) => row(body).locator('.chat-message-desktop-actions');
  // One frame, because Chat can still be scrolling after a resize.
  const measure = (body: string) => row(body).evaluate(node => {
    const box = (element: Element) => {
      const { x, y, right, bottom, height } = element.getBoundingClientRect();
      return { x, y, right, bottom, height };
    };
    return {
      row: box(node), next: box(node.nextElementSibling!), previous: box(node.previousElementSibling!),
      bar: box(node.querySelector('.chat-message-desktop-actions')!), bubble: box(node.querySelector('.chat-bubble')!),
    };
  });
  const height = (await measure('Message B')).row.height;

  // The bottom right corner of one message never belongs to the next one.
  const first = (await measure('Message A')).row;
  await page.mouse.move(first.right - 4, first.bottom - 4);
  await expect(actions('Message A')).toHaveCSS('opacity', '1');
  await expect(actions('Message B')).toHaveCSS('opacity', '0');
  await expect(actions('Message B')).toHaveCSS('pointer-events', 'none');

  for (const width of [1280, 800, 390]) {
    await page.setViewportSize({ width, height: 720 });
    await row('Message B').hover();
    await expect(actions('Message B')).toHaveCSS('opacity', '1');
    const { row: own, next, previous, bar, bubble } = await measure('Message B');
    expect(bar.y).toBeGreaterThanOrEqual(own.y - 0.5);
    expect(bar.bottom).toBeLessThanOrEqual(own.bottom + 0.5);
    expect(bar.y).toBeGreaterThanOrEqual(previous.bottom);
    expect(bar.bottom).toBeLessThanOrEqual(next.y);
    expect(bar.x).toBeGreaterThanOrEqual(own.x);
    expect(bar.right).toBeLessThanOrEqual(bubble.x);
    expect(own.height).toBeCloseTo(height, 0);
  }

  // The message stays hovered while the pointer crosses the gap to its actions.
  const { bar, bubble } = await measure('Message B');
  for (let x = bubble.x + 2; x > bar.right - 8; x -= 2) {
    await page.mouse.move(x, bubble.y + bubble.height / 2);
    await expect(actions('Message B')).toHaveCSS('pointer-events', 'auto');
  }

  // Without room beside the bubble, the actions sit over its top inner corner.
  const wide = await measure(noRoom);
  expect(wide.bar.x).toBeGreaterThanOrEqual(wide.bubble.x);
  expect(wide.bar.x).toBeLessThan(wide.bubble.x + 8);
  expect(wide.bar.y).toBeGreaterThanOrEqual(wide.bubble.y);
  expect(wide.bar.bottom).toBeLessThanOrEqual(wide.bubble.bottom);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Deleting a grouped message leaves focus on its row, which has no name button.
  const id = await row('Message C').getAttribute('data-message-id');
  await row('Message C').getByRole('button', { name: 'Message actions' }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('dialog', { name: 'Message Actions' }).getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Delete message?' }).getByRole('button', { name: 'Delete message' }).click();
  const removed = history.locator(`[data-message-id="${id}"]`);
  await expect(removed.getByText('Message Deleted', { exact: true })).toBeVisible();
  await expect(removed).toBeFocused();
});

app('the message box, its menu, and reminders hold at large text and desktop widths', async ({ app, page, context }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await context.request.patch(`${origin}/api/me`, { data: { aboutMe: '' } })).toBeOK();
  await page.addInitScript(() => {
    Math.random = () => 0;
    Object.defineProperty(Notification, 'permission', { value: 'granted' });
  });
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.goto(`${origin}/chat`);
  const reminder = page.locator('.chat-main > .contextual-reminder');
  await expect(reminder).toBeVisible();
  const card = await boundingBox(reminder);
  const close = await boundingBox(reminder.getByRole('button', { name: /^Dismiss/ }));
  expect(close.x + close.width).toBeLessThanOrEqual(card.x + card.width);

  // A line break left after deleting looks empty, so the hint returns.
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(draft).toHaveCSS('line-height', '22px');
  await draft.click();
  await page.keyboard.press('Shift+Enter');
  await expect(draft).not.toHaveAttribute('data-empty');
  await page.keyboard.press('Backspace');
  await expect(draft).toHaveAttribute('data-empty');

  await page.addStyleTag({ content: 'html { font-size: 32px !important; }' });
  const lines = await draft.evaluate(node => ({ height: parseFloat(getComputedStyle(node).lineHeight), font: parseFloat(getComputedStyle(node).fontSize) }));
  expect(lines.height).toBeGreaterThanOrEqual(lines.font * 1.2);
  // Beside the rail the menu stays inside the conversation.
  await page.getByRole('button', { name: 'Chat actions' }).click();
  const pane = await boundingBox(page.locator('.chat-main'));
  const beside = await boundingBox(page.locator('.chat-composer-menu'));
  expect(beside.x).toBeGreaterThanOrEqual(pane.x);
  expect(beside.x + beside.width).toBeLessThanOrEqual(pane.x + pane.width);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Chat actions' }).click();
  const menu = await boundingBox(page.locator('.chat-composer-menu'));
  expect(menu.x).toBeGreaterThanOrEqual(0);
  expect(menu.x + menu.width).toBeLessThanOrEqual(390);
  for (const name of ['Create Poll', 'Share a Meetup or Invite', 'Upload Image']) {
    const button = page.getByRole('button', { name, exact: true });
    expect(await button.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  }
});

app('a keyboard-focused message actions button on touch keeps a grouped row\u2019s size and text', async ({ app, appBrowser }) => {
  const { origin } = app;
  const mobile = await appBrowser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  try {
    await expect(await mobile.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
    const long = 'A grouped message that is long enough to wrap onto a second line on a phone screen';
    for (const [index, body] of ['Before', long].entries()) {
      await expect(await mobile.request.post(`${origin}/api/chat/crew/messages`, { data: { body, clientId: `touch-${index}` } })).toBeOK();
    }
    const page = await mobile.newPage();
    await page.goto(`${origin}/chat`);
    const row = page.getByRole('log').getByRole('listitem').filter({ has: page.getByText(long, { exact: true }) });
    const before = await boundingBox(row);
    const more = row.getByRole('button', { name: 'Message actions' });
    await page.keyboard.press('Shift');
    await more.focus();
    const button = await boundingBox(more);
    const text = await boundingBox(row.locator('.chat-markdown'));
    const own = await boundingBox(row);
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(own.height).toBeCloseTo(before.height, 0);
    expect(button.y).toBeGreaterThanOrEqual(text.y + text.height - 0.5);
    expect(button.y + button.height).toBeLessThanOrEqual(own.y + own.height + 0.5);
    expect(button.x + button.width).toBeLessThanOrEqual(own.x + own.width + 0.5);
  } finally {
    await mobile.close();
  }
});

app('Home leaves focus where the member put it and keeps the kept card’s error above its link', async ({ page, app }) => {
  await expect(await page.request.post(`${app.origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  const meetup = homeRow({ id: 1, title: 'Coffee and a walk', proposedStart: new Date(Date.now() + 3 * 86_400_000).toISOString(), rsvp: null });
  let row: Record<string, unknown> = meetup;
  await page.route('**/api/home', route => route.fulfill({ json: {
    feed: [], featured: { meetup: row, reason: 'replyNeeded', replyNeeded: 0 }, yourMeetups: [],
    attention: [], reminders: [], ideasGainingInterest: [],
  } }));
  await page.route('**/api/meetups/1/rsvp', route => route.fulfill({ status: 204 }));
  await page.route('**/api/meetups/1', route => route.fulfill({ status: 500, json: { message: 'Meetup unavailable' } }));
  await page.goto(app.origin);
  const card = page.getByRole('region', { name: nextMeetup });
  const yes = card.getByRole('button', { name: 'Yes', exact: true });
  await expect(yes).not.toHaveAttribute('aria-disabled', 'true');
  await yes.focus();
  await yes.blur();
  row = { ...meetup, confirmedStart: new Date(Date.now() - 60_000).toISOString(), rsvp: 'yes' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(card.getByText('Happening now')).toBeVisible();
  await expect(card).not.toBeFocused();

  row = meetup;
  await page.reload();
  await expect(yes).not.toHaveAttribute('aria-disabled', 'true');
  await yes.click();
  const error = card.getByRole('alert');
  await expect(error).toHaveText('Meetup unavailable');
  // The press lands on the message, not on the card's link over it.
  await error.click({ timeout: 5_000 });
  await expect(page).toHaveURL(`${app.origin}/`);
});

app('Home keeps private reminders that open and close from the keyboard on a phone', async ({ page, app, context, appBrowser }) => {
  const { origin } = app;
  await expect(await context.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using peer = await appBrowser.newContext();
  await createViewer(context, peer, origin, 'reminder-peer', 'Reminder Contact');
  const me: { id: number } = await (await context.request.get(`${origin}/api/me`)).json();
  const them: { id: number } = await (await peer.request.get(`${origin}/api/me`)).json();
  await expect(await context.request.post(`${origin}/api/me/connection-reminders`, {
    headers: { 'X-Reminder-Member-Id': String(me.id) },
    data: { peerId: them.id, dueAt: Date.now() + 1500, note: 'Check in about the walk' },
  })).toBeOK();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  const reminders = page.getByRole('region', { name: 'Private Reminders' });
  await expect(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(reminders).toBeVisible({ timeout: 500 });
  }).toPass();
  const link = reminders.getByRole('link', { name: /Connect with Reminder Contact/ });
  const control = reminders.locator('summary');
  await expect(link).toHaveCount(0);
  expect((await boundingBox(control)).height).toBeGreaterThanOrEqual(44);
  await control.press('Enter');
  await expect(link).toContainText('Check in about the walk');
  await control.press('Space');
  await expect(link).toHaveCount(0);
});

const planDay = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const planWindow = (offset: number) => ({ start: `${planDay(offset)}T20:00:00.000Z`, end: `${planDay(offset)}T21:00:00.000Z` });

async function planningWithFreeTime(page: Page, origin: string, windows: { start: string; end: string }[]) {
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await expect(await page.request.put(`${origin}/api/me/availability`, { data: { weekly: [], windows } })).toBeOK();
}

app('a nearby time stays chosen with the list closed, and is dropped when no free time is left', async ({ app, page }) => {
  const { origin } = app;
  await planningWithFreeTime(page, origin, [planWindow(7)]);
  await page.goto(`${origin}/meetups/new`);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Nearby choice');
  await page.getByLabel('What day?', { exact: true }).fill(planDay(8));
  const toggle = page.getByRole('button', { name: 'See nearby dates' });
  await toggle.click();
  await page.getByRole('region', { name: 'Nearby Dates' }).getByRole('radio').check();
  await toggle.click();
  await expect(page.getByRole('region', { name: 'Nearby Dates' })).toHaveCount(0);
  await expect(planButton(page)).toHaveText(/^Propose /);
  await expect(planButton(page)).not.toHaveAttribute('aria-disabled', 'true');

  await page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Free Time', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Free Time', exact: true })).toBeVisible();
  await expect(await page.request.put(`${origin}/api/me/availability`, { data: { weekly: [], windows: [] } })).toBeOK();
  await page.goBack();
  await expect(page.getByText('The time you picked no longer applies. Pick a time again.')).toBeVisible();
  await expect(planButton(page)).toHaveText('Pick a Time to Continue');
  await planButton(page).click();
  await expect(page.getByLabel('Start time', { exact: true })).toBeFocused();
});

app('rescheduling drops a time that leaves the list, and keeps focus on the chooser and its button', async ({ app, page }) => {
  const { origin } = app;
  const api = `${origin}/api`;
  await planningWithFreeTime(page, origin, [planWindow(7)]);
  const created = await page.request.post(`${api}/meetups`, { data: { title: 'Move me', meetupType: 'inPerson',
    startDate: planDay(7), endDate: planDay(7), durationMinutes: 60, start: planWindow(7).start } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  await page.goto(`${origin}/meetups/${id}`);
  const propose = page.getByRole('button', { name: 'Propose another time' });
  const heading = page.getByRole('heading', { name: 'Replace the Proposal' });
  await propose.click();
  await expect(heading).toBeFocused();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(propose).toBeFocused();

  await propose.click();
  await page.getByLabel('What day?', { exact: true }).fill(planDay(9));
  await page.getByRole('radio', { name: '30 min', exact: true }).check({ force: true });
  await page.getByRole('button', { name: 'See nearby dates' }).click();
  await page.getByRole('region', { name: 'Nearby Dates' }).getByRole('radio').first().check();
  await expect(planButton(page)).toHaveText(/^Propose /);
  await page.getByRole('radio', { name: '1 hour', exact: true }).check({ force: true });
  await expect(page.getByText('The time you picked no longer applies. Pick a time again.')).toBeVisible();
  await expect(planButton(page)).toHaveText('Pick a Time to Continue');

  await expect(await page.request.post(`${api}/meetups/${id}/confirm`, { data: { proposalVersion: 1 } })).toBeOK();
  await page.reload();
  const reschedule = page.getByRole('button', { name: 'Reschedule meetup' });
  await reschedule.click();
  await expect(page.getByRole('heading', { name: 'Reschedule Meetup' })).toBeFocused();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(reschedule).toBeFocused();
});

app('the planning button waits through a retry and always moves focus somewhere useful', async ({ app, page }) => {
  const { origin } = app;
  await planningWithFreeTime(page, origin, [planWindow(7)]);
  await page.goto(`${origin}/meetups/new`);
  await page.getByLabel('What are we doing?', { exact: true }).fill('Slow list');
  const date = page.getByLabel('What day?', { exact: true });
  await date.fill(planDay(7));
  const listed = page.getByRole('region', { name: 'Selected dates' }).getByRole('radio');
  await expect(listed).toBeEnabled();

  let release = Promise.withResolvers<void>();
  await page.route('**/api/meetups/time-options', async route => {
    await release.promise;
    await route.continue();
  });
  await date.fill(planDay(8));
  await expect(listed).toBeDisabled();
  await planButton(page).click();
  await expect(page.getByRole('radio', { name: 'Pick another time' })).toBeFocused();
  release.resolve();
  await expect(listed).toHaveCount(0);
  await page.unroute('**/api/meetups/time-options');

  const fail = (route: Route) => route.fulfill({ status: 500, json: { message: 'No times right now.' } });
  await page.route('**/api/meetups/time-options', fail);
  await date.fill(planDay(9));
  await expect(page.getByRole('button', { name: 'Try again' })).toHaveCount(1);
  await typeTime(page, '14:00');
  const retries = page.getByRole('button', { name: 'Try again' });
  await expect(retries).toHaveCount(2);
  await planButton(page).click();
  await expect(retries.last()).toBeFocused();
  release = Promise.withResolvers<void>();
  await page.unroute('**/api/meetups/time-options', fail);
  await page.route('**/api/meetups/time-options', async route => {
    await release.promise;
    await route.continue();
  });
  await retries.last().click();
  await expect(planButton(page)).toHaveAttribute('aria-disabled', 'true');
  release.resolve();
  await expect(planButton(page)).not.toHaveAttribute('aria-disabled', 'true');
});

app('the side rail takes over from the tab bar at 1024px', async ({ app, page, appBrowser }) => {
  const { origin } = app;
  await expect(await page.request.post(`${origin}/api/auth/login`, { data: { username, password } })).toBeOK();
  await using host = await appBrowser.newContext();
  await createViewer(page, host, origin, 'rail-host', 'Rail Host');
  await page.goto(origin);
  const nav = page.getByRole('navigation', { name: 'Main navigation' });
  const avatar = page.getByRole('banner').getByRole('link', { name: 'Your Profile' });
  const main = page.getByRole('main');
  for (const width of [759, 760, 1023, 1024, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(nav, `navigations at ${width}px`).toHaveCount(1);
    await expect(nav.getByRole('link')).toHaveText(['Home', 'Meetups', 'Chat', 'Crew', 'Free Time']);
    const bounds = await boundingBox(nav);
    const content = await boundingBox(main);
    if (width < 1024) {
      expect(bounds.y + bounds.height, `tab bar at ${width}px`).toBeCloseTo(900, 0);
      expect(content.width).toBeLessThanOrEqual(768);
    } else {
      expect(bounds.x + bounds.width, `rail at ${width}px`).toBeLessThanOrEqual(content.x);
      expect(content.width).toBeLessThanOrEqual(1168);
      expect((await boundingBox(avatar)).y).toBeGreaterThan(bounds.y + bounds.height);
    }
    expect(await main.evaluate(node => node.currentCSSZoom)).toBe(1);
  }

  // Forms and reading pages keep shorter lines than lists do.
  await page.goto(`${origin}/help`);
  await expect(page.getByRole('heading', { name: 'Help & FAQ' })).toBeVisible();
  expect((await boundingBox(main)).width).toBe(768);

  // Keyboard order: skip link, logo, the five destinations, then the member.
  await page.goto(origin);
  await expect(main).toBeFocused();
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.getByRole('link', { name: 'Skip to content' }).focus();
  const stops = [page.getByRole('banner').getByRole('link', { name: 'Virtue Crew' }),
    ...['Home', 'Meetups', 'Chat', 'Crew', 'Free Time'].map(name => nav.getByRole('link', { name, exact: true })), avatar];
  // At 600px high and 200% text every one can still be reached.
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px'; });
  for (const stop of stops) {
    await page.keyboard.press('Tab');
    await expect(stop).toBeFocused();
    await expect(stop).toBeInViewport({ ratio: 0.99 });
  }
});
