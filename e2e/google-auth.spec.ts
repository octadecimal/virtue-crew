import { expect, test as base, type Page, type Response } from '@playwright/test';
import type { INestApplication } from '@nestjs/common';
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { mock } from 'node:test';
import type { EntityManager } from 'typeorm';

const serverRequire = createRequire(resolve(process.env.E2E_APP_DIR ?? '.', 'server/dist/main.js'));
const { createApp }: { createApp(path: string, verifier?: string): Promise<INestApplication> } = serverRequire('./main.js');
const { Database } = serverRequire('./database.js');
const { hashPassword }: typeof import('../server/src/credentials') = serverRequire('./credentials.js');
const { rootUsername }: typeof import('../server/src/root-admin') = serverRequire('./root-admin.js');
const { OAuth2Client }: typeof import('google-auth-library') = serverRequire('google-auth-library');
const clientId = '123-playwright.apps.googleusercontent.com';
const termsVersion = '2026-12-04';
const password = 'test';

function encode(value: object) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

// Clears accepted terms in the running test app, so a member meets the terms screen again.
let clearAcceptedTerms: (memberId: number) => Promise<unknown>;

const test = base.extend<{ origin: string; rootAccount: boolean }>({
  rootAccount: [false, { option: true }],
  origin: async ({ page, rootAccount }, use) => {
    const hash = await hashPassword(password);
    await using directory = rootAccount ? await mkdtempDisposable(join(tmpdir(), 'virtue-google-root-')) : undefined;
    const verifier = directory && join(directory.path, 'root.verifier');
    if (verifier) await writeFile(verifier, hash, { mode: 0o600 });
    const previous = process.env.GOOGLE_CLIENT_ID;
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const keys = mock.method(OAuth2Client.prototype, 'getFederatedSignonCertsAsync', async () => ({
      certs: { playwright: publicKey.export({ type: 'spki', format: 'pem' }) },
    }));
    process.env.GOOGLE_CLIENT_ID = clientId;
    let app: INestApplication | undefined;
    try {
      app = await createApp(':memory:', verifier);
      const db = app.get<{ run(operation: (sql: EntityManager) => Promise<unknown>): Promise<unknown> }>(Database);
      await db.run(sql => rootAccount
        ? sql.query('UPDATE members SET notification_prompt_at = ? WHERE username = ?', [Date.now(), rootUsername])
        : sql.query(
          "INSERT INTO members(username, password_hash, display_name, is_admin, notification_prompt_at) VALUES ('e2e-google', ?, 'Google test admin', 1, ?)",
          [hash, Date.now()],
        ));
      clearAcceptedTerms = id => db.run(sql => sql.query('UPDATE members SET accepted_terms_version = NULL WHERE id = ?', [id]));
      await app.listen(0, '127.0.0.1');
      await page.exposeFunction('fixtureGoogleCredential', (nonce: string, sub: string) => {
        const iat = Math.floor(Date.now() / 1000);
        const jwt = encode({ alg: 'RS256', kid: 'playwright' }) + '.' + encode({
          iss: 'https://accounts.google.com', aud: clientId, iat, exp: iat + 300, sub, nonce,
        });
        return jwt + '.' + sign('RSA-SHA256', Buffer.from(jwt), privateKey).toString('base64url');
      });
      // Only the Google boundaries are replaced. The app verifies the signed token and spends the real challenge.
      await page.route('https://accounts.google.com/gsi/client', route => route.fulfill({
        contentType: 'application/javascript',
        body: `window.google = { accounts: { id: {
          initialize(config) { this.config = config; },
          renderButton(host, options) {
            const { client_id, nonce, callback } = this.config;
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = 'Continue with Google';
            Object.assign(button.dataset, { clientId: client_id, nonce, state: options.state });
            button.onclick = async () => {
              const wrongState = button.dataset.wrongState === 'true';
              const credential = await window.fixtureGoogleCredential(nonce, wrongState ? 'wrong-state' : 'browser-member');
              callback({ credential, state: wrongState ? 'wrong-state' : options.state });
              button.dataset.callbackDelivered = 'true';
            };
            host.appendChild(button);
          }
        } } };`,
      }));
      await use(await app.getUrl());
    } finally {
      await app?.close();
      keys.mock.restore();
      if (previous === undefined) delete process.env.GOOGLE_CLIENT_ID;
      else process.env.GOOGLE_CLIENT_ID = previous;
    }
  },
});

// Match the seeded member so the time zone prompt does not intercept password entry.
test.use({ timezoneId: 'America/Los_Angeles' });

function responseFor(page: Page, path: string, method = 'POST') {
  return page.waitForResponse(response => new URL(response.url()).pathname === '/api' + path
    && response.request().method() === method, { timeout: 8_000 });
}

async function expectChallenge(page: Page, response: Response, intent: object) {
  expect(response.status()).toBe(200);
  expect(response.request().postDataJSON()).toEqual(intent);
  const { nonce } = await response.json();
  const button = page.getByRole('button', { name: 'Continue with Google', exact: true });
  await expect(button).toHaveAttribute('data-client-id', clientId);
  await expect(button).toHaveAttribute('data-nonce', nonce);
  await expect(button).toHaveAttribute('data-state', nonce);
  return button;
}

for (const from of ['Profile', 'the terms screen'] as const) {
test(`Google invitation requires terms and account deletion from ${from} requires a new Google proof`, async ({ page, request, origin }) => {
  await expect(await request.post(origin + '/api/auth/login', { data: { username: 'e2e-google', password } })).toBeOK();
  const admin = await (await request.get(origin + '/api/me')).json();
  await expect(await request.post(origin + '/api/auth/terms', { data: { version: termsVersion, memberId: admin.id } })).toBeOK();
  const invite = await request.post(origin + '/api/admin/links', { data: { kind: 'invite', recipientName: 'Google browser test' } });
  await expect(invite).toBeOK();
  const { token } = await invite.json();

  await page.goto(origin + '/join/' + token);
  await expect(page.getByRole('button', { name: 'Continue with Google', exact: true })).toBeDisabled();
  const signupChallenge = responseFor(page, '/auth/google/challenge');
  await page.getByRole('checkbox', { name: /I accept/ }).check();
  const choose = await expectChallenge(page, await signupChallenge, { action: 'register', token });
  const registration = responseFor(page, '/auth/google/register');
  await choose.click();
  expect((await registration).status()).toBe(204);
  await expect(page).toHaveURL(origin + '/setup');
  const member = await (await page.request.get(origin + '/api/me')).json();
  expect(member).toMatchObject({ acceptedTermsVersion: termsVersion, hasPassword: false, googleLinked: true });

  if (from === 'the terms screen') await clearAcceptedTerms(member.id);
  await page.goto(origin + '/profile#account');
  const deleteChallenge = responseFor(page, '/auth/google/challenge');
  await page.getByRole('button', { name: from === 'Profile' ? 'Delete my account' : 'delete your account', exact: true }).click();
  const dialog = page.getByRole('alertdialog');
  const confirm = dialog.getByRole('button', { name: 'Delete my account', exact: true });
  await expect(dialog.getByLabel('Your current password')).toHaveCount(0);
  await expect(confirm).toBeDisabled();
  await (await expectChallenge(page, await deleteChallenge, { action: 'delete', memberId: member.id })).click();
  await expect(confirm).toBeEnabled();
  await expect(await page.request.get(origin + '/api/me')).toBeOK();
  const deletion = responseFor(page, '/me', 'DELETE');
  await confirm.click();
  expect((await deletion).status()).toBe(204);
  await expect(page).toHaveURL(origin + '/login');
  expect((await page.request.get(origin + '/api/me')).status()).toBe(401);
});
}

test('Google linking ignores a mismatched callback state and waits for explicit confirmation', async ({ page, origin }) => {
  await expect(await page.request.post(origin + '/api/auth/login', { data: { username: 'e2e-google', password } })).toBeOK();
  const member = await (await page.request.get(origin + '/api/me')).json();
  await expect(await page.request.post(origin + '/api/auth/terms', { data: { version: termsVersion, memberId: member.id } })).toBeOK();
  await page.goto(origin + '/profile#account');
  const choose = page.getByRole('button', { name: 'Continue with Google', exact: true });
  const connect = page.getByRole('button', { name: 'Connect Google', exact: true });
  await expect(choose).toBeDisabled();
  await expect(connect).toBeDisabled();
  const linkChallenge = responseFor(page, '/auth/google/challenge');
  await page.getByLabel('Your current password', { exact: true }).fill(password);
  await expectChallenge(page, await linkChallenge, { action: 'link', memberId: member.id });
  await choose.evaluate(button => { button.setAttribute('data-wrong-state', 'true'); });
  await choose.click();
  await expect(choose).toHaveAttribute('data-callback-delivered', 'true');
  await expect(connect).toBeDisabled();
  await choose.evaluate(button => { button.removeAttribute('data-wrong-state'); });
  await choose.click();
  await expect(page.getByText('Google account selected.', { exact: true })).toBeVisible();
  expect(await (await page.request.get(origin + '/api/me')).json()).toMatchObject({ googleLinked: false });
  const link = responseFor(page, '/auth/google/link');
  await connect.click();
  expect((await link).status()).toBe(204);
  await expect(page.getByText('Google connected.', { exact: true })).toBeVisible();
  expect(await (await page.request.get(origin + '/api/me')).json()).toMatchObject({
    id: member.id, googleLinked: true, hasPassword: true,
  });

  const loginChallenge = responseFor(page, '/auth/google/challenge');
  await page.goto(origin + '/profile');
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(page).toHaveURL(origin + '/login');
  await expectChallenge(page, await loginChallenge, { action: 'login' });
  const login = responseFor(page, '/auth/google/login');
  await choose.click();
  expect((await login).status()).toBe(204);
  expect(await (await page.request.get(origin + '/api/me')).json()).toMatchObject({ id: member.id });
});

test.describe('operator account', () => {
  test.use({ rootAccount: true });

  test('the root admin can connect Google and sign in to the same account', async ({ page, origin }) => {
    await expect(await page.request.post(origin + '/api/auth/login', { data: { username: rootUsername, password } })).toBeOK();
    const member = await (await page.request.get(origin + '/api/me')).json();
    await expect(await page.request.post(origin + '/api/auth/terms', { data: { version: termsVersion, memberId: member.id } })).toBeOK();
    await page.goto(origin + '/profile#account');
    await expect(page.getByRole('heading', { name: 'Google sign-in' })).toBeVisible();
    const choose = page.getByRole('button', { name: 'Continue with Google', exact: true });
    await expect(choose).toBeDisabled();
    const challenge = responseFor(page, '/auth/google/challenge');
    await page.getByLabel('Your current password', { exact: true }).fill(password);
    await (await expectChallenge(page, await challenge, { action: 'link', memberId: member.id })).click();
    const link = responseFor(page, '/auth/google/link');
    await page.getByRole('button', { name: 'Connect Google', exact: true }).click();
    expect((await link).status()).toBe(204);
    await expect(page.getByText(/Google is connected\. You can also sign in with your username and password/)).toBeVisible();

    const loginChallenge = responseFor(page, '/auth/google/challenge');
    await page.goto(origin + '/profile');
    await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
    await expect(page).toHaveURL(origin + '/login');
    await expectChallenge(page, await loginChallenge, { action: 'login' });
    const login = responseFor(page, '/auth/google/login');
    await choose.click();
    expect((await login).status()).toBe(204);
    expect(await (await page.request.get(origin + '/api/me')).json()).toMatchObject({
      id: member.id, isAdmin: true, isOperator: true, operatorManaged: true, googleLinked: true, hasPassword: true,
    });
  });
});
