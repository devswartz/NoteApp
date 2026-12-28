// Settings → Delete account for an account on the shared login (docs/design/shared-account-delete.md): the card says
// that the whole account goes, in every app that uses it, and the dialog's button leaves for the core's page
// (<issuer>/account/delete?app=notivelo&return_to=<this app>). Nothing is deleted from here. This spec starts its own
// server in AUTH_MODE=oidc against the in-process mock core; the core's page itself is stubbed.
import { expect, test } from '@playwright/test';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startMockCore, type MockCore } from '../fixtures/mockCore.ts';
import { uniqueEmail } from './helpers.ts';

// One server and one mock core for the file.
test.describe.configure({ mode: 'serial' });
test.skip(!!process.env.E2E_BASE_URL, 'starts its own server');
// page.route() can't see requests from a page a service worker controls.
test.use({ serviceWorkers: 'block' });

const PROVIDER = 'Notivelo account';
let core: MockCore;
let server: ChildProcess | null = null;
let appURL = '';
let dataDir = '';
let serverLog = '';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(port));
    });
  });
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const port = await freePort();
  appURL = `http://127.0.0.1:${port}`;
  core = await startMockCore({ appOrigin: appURL });
  dataDir = mkdtempSync(join(tmpdir(), 'noteapp-e2e-shared-delete-'));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NODE_ENV: 'test',
    PORT: String(port),
    DATA_DIR: dataDir,
    PUBLIC_URL: appURL,
    JWT_SECRET: 'e2e-shared-delete-secret-not-used-anywhere-else-0123456789',
    GIT_SHA: 'e2e',
    SIGNUP_MODE: 'open',
    MAIL_QUIET: '1',
    AUTH_MODE: 'oidc',
    CORE_ISSUER: core.issuer,
    OIDC_CLIENT_ID: core.webClientId,
    OIDC_CLIENT_SECRET: core.webClientSecret,
    OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
    OIDC_PROVIDER_NAME: PROVIDER,
  };
  // The defaults are what is tested.
  delete env.CORE_ACCOUNT_DELETE_APP;
  delete env.CORE_ACCOUNT_DELETE_RETURN_TO;
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { cwd: process.cwd(), env, stdio: ['ignore', 'pipe', 'pipe'] });
  const keep = (b: Buffer) => {
    serverLog = (serverLog + b.toString()).slice(-8000);
  };
  server.stdout?.on('data', keep);
  server.stderr?.on('data', keep);
  const until = Date.now() + 90_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`oidc server exited (${server.exitCode}):\n${serverLog}`);
    const ok = await fetch(`${appURL}/api/health`)
      .then((r) => r.ok)
      .catch(() => false);
    if (ok) break;
    if (Date.now() > until) throw new Error(`oidc server did not start:\n${serverLog}`);
    await new Promise((r) => setTimeout(r, 500));
  }
});

test.afterAll(async () => {
  server?.kill();
  await core?.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

test('shared login: Delete account says the whole account goes and leaves for the core page; nothing is deleted here', async ({ page }) => {
  test.setTimeout(90_000);
  const acct = core.addAccount({ email: uniqueEmail('shared-delete'), name: 'Sharon Shared' });
  const expected = `${core.issuer}/account/delete?app=notivelo&return_to=${encodeURIComponent(`${appURL}/`)}`;

  await page.goto(`${appURL}/api/auth/oidc/login?return=%2F&login_hint=${encodeURIComponent(acct.email)}`);
  await expect(page).toHaveURL(/\/w\//, { timeout: 20_000 });
  const ws = ((await (await page.request.get(`${appURL}/api/workspaces`)).json()) as { id: string }[])[0].id;
  const preview = (await (await page.request.get(`${appURL}/api/auth/account/deletion-preview`)).json()) as { deleteConfirm: string; sharedDeleteUrl?: string };
  expect(preview.deleteConfirm).toBe('shared');
  expect(preview.sharedDeleteUrl).toBe(expected);

  // The core's page is not part of this app: answer it here and record what was asked for.
  const opened: string[] = [];
  await page.route(`${core.issuer}/account/delete**`, async (route) => {
    opened.push(route.request().url());
    await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>core</title><h1>Delete your account</h1>' });
  });

  await page.goto(`${appURL}/w/${ws}/settings`);
  const card = page.locator('section.danger-zone', { hasText: 'Delete account' });
  await expect(card).toContainText(`You sign in to Notivelo with your ${PROVIDER}`);
  await expect(card).toContainText('in every app that uses it, not only Notivelo');
  await expect(card.getByTestId('delete-shared-how')).toContainText('type DELETE');
  await expect(card.getByTestId('delete-shared-how')).toContainText('When you confirm, you are signed out everywhere');
  await expect(card.getByTestId('delete-shared-how')).toContainText('30 days later');
  await expect(card).toContainText('the only owner of an organisation');
  await page.screenshot({ path: test.info().outputPath('shared-delete-card.png'), fullPage: true });

  await card.getByRole('button', { name: 'Delete account…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete your whole account?' });
  await expect(dialog).toContainText('in every app that uses it');
  await expect(dialog).toContainText('nothing is deleted until you confirm there');
  await expect(dialog.getByLabel('Password')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Delete my account' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('shared-delete-dialog.png') });

  await dialog.getByRole('button', { name: `Continue to your ${PROVIDER}` }).click();
  await expect(page.getByRole('heading', { name: 'Delete your account' })).toBeVisible({ timeout: 15_000 });
  expect(opened).toEqual([expected]);

  // Still there: Notivelo deleted nothing, and refuses to when asked directly.
  expect((await page.request.get(`${appURL}/api/me`)).status()).toBe(200);
  // A real write from our own page: own origin and the session's CSRF token (server/identity/csrf.ts).
  const csrf = (await page.context().cookies(appURL)).find((c) => c.name === 'nv_csrf')?.value ?? '';
  expect(csrf).not.toBe('');
  const refused = await page.request.delete(`${appURL}/api/auth/account`, { data: {}, headers: { origin: appURL, 'x-csrf-token': csrf } });
  expect(refused.status()).toBe(409);
  expect(((await refused.json()) as { code: string }).code).toBe('delete_at_core');
  expect(core.accounts.has(acct.sub)).toBe(true);
});
