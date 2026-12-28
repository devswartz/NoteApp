// Settings → Delete account in AUTH_MODE=oidc (docs/design/account-deletion-reauth.md): an account created through
// the core has no usable password, so the dialog offers "Confirm with your <provider>" instead of a password field. That
// starts a fresh sign-in at the core (max_age=0, prompt=login), comes back to Settings with ?delete=1, reopens the
// dialog, and one click deletes. This spec starts its own server in AUTH_MODE=oidc against the in-process mock core
// (tests/fixtures/mockCore.ts); the suite's main servers run AUTH_MODE=local. CORE_ACCOUNT_DELETE_APP=off: the default,
// deleting the whole account at the core, is tests/e2e/78-delete-shared-account.spec.ts.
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
  dataDir = mkdtempSync(join(tmpdir(), 'noteapp-e2e-oidc-'));
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DATA_DIR: dataDir,
      PUBLIC_URL: appURL,
      JWT_SECRET: 'e2e-oidc-only-secret-not-used-anywhere-else-0123456789',
      GIT_SHA: 'e2e',
      SIGNUP_MODE: 'open',
      MAIL_QUIET: '1',
      AUTH_MODE: 'oidc',
      CORE_ISSUER: core.issuer,
      OIDC_CLIENT_ID: core.webClientId,
      OIDC_CLIENT_SECRET: core.webClientSecret,
      OIDC_NATIVE_CLIENT_ID: core.nativeClientId,
      OIDC_PROVIDER_NAME: PROVIDER,
      CORE_ACCOUNT_DELETE_APP: 'off',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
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

test('AUTH_MODE oidc: a core-created account deletes itself after confirming with the core', async ({ page }) => {
  test.setTimeout(90_000);
  const acct = core.addAccount({ email: uniqueEmail('core-delete'), name: 'Cora Core' });
  const authorize: URL[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(`${core.issuer}/auth?`)) authorize.push(new URL(r.url()));
  });

  // Sign in through the core (creates the account: its local password is random and unusable).
  await page.goto(`${appURL}/api/auth/oidc/login?return=%2F&login_hint=${encodeURIComponent(acct.email)}`);
  await expect(page).toHaveURL(/\/w\//, { timeout: 20_000 });
  const me = await page.request.get(`${appURL}/api/me`);
  expect(me.status()).toBe(200);
  const userId = ((await me.json()) as { id: string }).id;
  const ws = ((await (await page.request.get(`${appURL}/api/workspaces`)).json()) as { id: string }[])[0].id;
  const preview = (await (await page.request.get(`${appURL}/api/auth/account/deletion-preview`)).json()) as { deleteConfirm: string };
  expect(preview.deleteConfirm).toBe('reauth');

  await page.goto(`${appURL}/w/${ws}/settings`);
  const card = page.locator('section.danger-zone', { hasText: 'Delete account' });
  await card.getByRole('button', { name: 'Delete account…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
  await expect(dialog).toContainText(`sign in again with your ${PROVIDER}`);
  await expect(dialog.getByLabel('Password')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Delete my account' })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('oidc-delete-confirm.png') });

  // The step-up sign-in at the core, and back to Settings with the dialog open.
  const before = authorize.length;
  await dialog.getByRole('button', { name: `Confirm with your ${PROVIDER}` }).click();
  await expect(page).toHaveURL(/\/settings\?(.*&)?delete=1/, { timeout: 20_000 });
  const stepUp = authorize.slice(before).at(-1)!;
  expect(stepUp.searchParams.get('max_age')).toBe('0');
  expect(stepUp.searchParams.get('prompt')).toContain('login');
  expect(stepUp.searchParams.get('login_hint')).toBe(acct.email);
  const back = page.getByRole('dialog', { name: 'Delete your account?' });
  await expect(back).toContainText(`Confirmed with your ${PROVIDER}`);
  await page.screenshot({ path: test.info().outputPath('oidc-delete-confirmed.png') });
  await back.getByRole('button', { name: 'Delete my account' }).click();
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });

  // Gone: the session ended with the account, and the core account was not touched.
  expect((await page.request.get(`${appURL}/api/me`)).status()).toBe(401);
  expect(core.accounts.has(acct.sub)).toBe(true);
  expect(userId).toBeTruthy();
});
