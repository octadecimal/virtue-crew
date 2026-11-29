const { test, expect } = require('@playwright/test');
const { execFileSync, spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

const image = process.env.E2E_DOCKER_IMAGE;
const appDir = process.env.E2E_APP_DIR;
const username = 'e2e-admin';
const password = 'virtue crew local test 2026';

function docker(args, options) {
  return execFileSync('docker', args, { encoding: 'utf8', timeout: 30_000, ...options }).trim();
}

async function localPort() {
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

const app = test.extend({
  app: async ({}, use) => {
    const name = `virtue-crew-e2e-${randomUUID()}`;
    const directory = image ? null : await mkdtemp(join(tmpdir(), 'virtue-crew-e2e-'));
    const env = {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      DB_PATH: directory && join(directory, 'crew.sqlite'),
    };
    let child;
    let container;

    async function start() {
      let address;
      if (image) {
        container = docker(['run', '--detach', '--name', name,
          '--publish', '127.0.0.1::8080', '--volume', `${name}:/data`, image]);
        address = docker(['port', container, '8080/tcp']);
      } else {
        env.PORT = String(await localPort());
        child = spawn(process.execPath, ['server/dist/main.js'], { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        child.stdout.pipe(process.stdout);
        child.stderr.pipe(process.stderr);
        address = `127.0.0.1:${env.PORT}`;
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
      await use({ origin, restart: async () => { await stop(); return start(); } });
    } finally {
      if (container) console.log(docker(['logs', container]));
      await stop();
      if (image) docker(['volume', 'rm', name]);
      else await rm(directory, { recursive: true, force: true });
    }
  },
});

async function saveWindow(page, date, start, end) {
  await page.getByRole('button', { name: 'Add another window' }).click();
  await page.getByLabel('Date', { exact: true }).fill(date);
  await page.getByLabel('Start time', { exact: true }).fill(start);
  await page.getByLabel('End time', { exact: true }).fill(end);
  await page.getByRole('button', { name: 'Save & find good times' }).click();
}

async function signIn(page, login) {
  await page.getByLabel('Username').fill(login);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

app.describe.configure({ timeout: 90_000 });

app('two devices coordinate a meetup and keep their data after replacement', async ({ app, browser }) => {
  const adminDevice = await browser.newContext();
  const memberDevice = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  adminDevice.setDefaultTimeout(10_000);
  memberDevice.setDefaultTimeout(10_000);
  const admin = await adminDevice.newPage();
  const member = await memberDevice.newPage();
  const meetup = 'Coffee and catch-up';
  const displayName = 'Coffee Friend';
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

  try {
    await admin.goto(`${app.origin}/admin/invites`);
    await signIn(admin, username);
    await expect(admin).toHaveURL(`${app.origin}/admin/invites`);
    await admin.getByRole('button', { name: 'Generate invite' }).click();
    const invite = admin.getByLabel('New invitation link');
    await expect(invite).toHaveValue(/\/join\//);

    await member.goto(await invite.inputValue());
    await member.getByLabel('Username').fill('e2e-member');
    await member.getByLabel('Password').fill(password);
    await member.getByRole('button', { name: 'Create account' }).click();
    await expect(member).toHaveURL(`${app.origin}/profile`);
    await member.getByLabel('Display name').fill(displayName);
    await member.getByLabel('Phone number', { exact: true }).fill('+1 415 555 0106');
    await member.getByRole('checkbox', { name: 'Northwest' }).check();
    const sharing = member.getByRole('switch', { name: 'Share my phone number' });
    await expect(sharing).toBeChecked();
    await sharing.click();
    await member.getByRole('button', { name: 'Save profile' }).click();
    await expect(member.getByText('Profile saved.', { exact: true })).toBeVisible();

    await admin.goto(`${app.origin}/crew`);
    await expect(admin.getByText(displayName, { exact: true })).toBeVisible();
    const crew = await (await adminDevice.request.get(`${app.origin}/api/crew`)).json();
    expect(crew.find(person => person.displayName === displayName)).toMatchObject({ phone: null, availableToChat: false });
    expect(JSON.stringify(crew)).not.toContain('Northwest');

    await admin.goto(`${app.origin}/meetups/new`);
    await admin.getByLabel('Title', { exact: true }).fill(meetup);
    await admin.getByLabel('Start date', { exact: true }).fill(date);
    await admin.getByLabel('End date', { exact: true }).fill(date);
    await admin.getByLabel('Duration (minutes)').fill('60');
    await admin.getByRole('button', { name: 'Create meetup' }).click();
    await expect(admin).toHaveURL(/\/meetups\/\d+$/);
    const path = new URL(admin.url()).pathname;
    await saveWindow(admin, date, '12:00', '14:00');
    await expect(admin.getByRole('button', { name: 'Confirm this time' }).first()).toBeVisible();

    await member.goto(`${app.origin}${path}`);
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    await saveWindow(member, date, '13:00', '14:30');
    await expect.poll(async () => {
      const details = await (await memberDevice.request.get(`${app.origin}/api${path}`)).json();
      return details.suggestions?.[0]?.count;
    }).toBe(2);
    const memberView = await (await memberDevice.request.get(`${app.origin}/api${path}`)).json();
    expect(memberView.windows).toHaveLength(1);
    expect(new Date(memberView.windows[0].start).toLocaleTimeString('en-GB', {
      timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit',
    })).toBe('13:00');

    await admin.reload();
    await expect(admin.getByText('2/2', { exact: true })).toBeVisible();
    await admin.getByRole('button', { name: 'Confirm this time' }).first().click();
    await admin.getByRole('alertdialog').getByRole('button', { name: 'Confirm meetup', exact: true }).click();
    await expect(admin.getByLabel('Meetup link')).toHaveValue(`${app.origin}${path}`);
    await expect.poll(async () => {
      const details = await (await memberDevice.request.get(`${app.origin}/api${path}`)).json();
      return details.confirmedStart;
    }).toBe(memberView.suggestions[0].start);

    const restarted = await app.restart();
    await member.goto(`${restarted}${path}`);
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    const saved = await (await memberDevice.request.get(`${restarted}/api${path}`)).json();
    expect(saved.confirmedStart).toBe(memberView.suggestions[0].start);

    await memberDevice.clearCookies();
    await member.goto(`${restarted}${path}`);
    await signIn(member, 'e2e-member');
    await expect(member).toHaveURL(`${restarted}${path}`);
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    await member.getByRole('link', { name: 'Profile', exact: true }).click();
    await expect(member.getByLabel('Display name')).toHaveValue(displayName);
    await expect(member.getByRole('switch', { name: 'Share my phone number' })).not.toBeChecked();
    await expect(member.getByRole('checkbox', { name: 'Northwest' })).toBeChecked();
    await member.goBack();
    await expect(member.getByRole('heading', { name: meetup })).toBeVisible();
    await member.goForward();
    await expect(member.getByRole('heading', { name: 'Your profile' })).toBeVisible();
  } finally {
    await Promise.all([adminDevice.close(), memberDevice.close()]);
  }
});
