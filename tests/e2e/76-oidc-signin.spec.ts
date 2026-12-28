// The sign-in pages per auth mode (docs/design/core-auth-migration.md §6, "oidc-only sign-in pages"). The e2e server
// runs AUTH_MODE=local; AUTH_MODE both and oidc are what /api/auth/config says, so the page's view of them is faked
// here (the server side is covered by tests/core-auth.test.ts against a mock core). Core sign-in navigations are
// caught before they leave the app.
import { expect, test, type Page } from '@playwright/test';
import { api, createUser, uniqueEmail } from './helpers.ts';

// page.route() can't see requests from a page a service worker controls: block it so the faked config always applies.
test.use({ serviceWorkers: 'block' });

const NAME = 'Notivelo account';
const RESET = 'https://id.example.com/recover';

type Extra = Record<string, unknown>;
const BOTH: Extra = { oidc: { name: NAME, issuer: 'https://id.example.com', loginUrl: '/api/auth/oidc/login' }, localPasswords: true };
const OIDC: Extra = { ...BOTH, localPasswords: false, passwordResetUrl: RESET, signup: 'open' };
const OIDC_INVITE: Extra = { ...OIDC, signup: 'invite' };
/** A core that understands `prompt=create` (the server says so once the core's discovery lists it). */
const OIDC_DIRECT: Extra = { ...OIDC, signupDirect: true };

/** Answer /api/auth/config with the real config plus `extra` (null: the real one, i.e. AUTH_MODE=local). */
async function fakeConfig(page: Page, extra: Extra | null) {
  await page.route('**/api/auth/config', async (route) => {
    const res = await route.fetch();
    const body = { ...((await res.json()) as Extra), ...(extra ?? {}) };
    await route.fulfill({ response: res, json: body });
  });
}

/** Catch the core sign-in navigation and return its URL. */
async function catchCoreLogin(page: Page) {
  const seen: string[] = [];
  await page.route('**/api/auth/oidc/login**', (route) => {
    seen.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<p>core sign-in</p>' });
  });
  return seen;
}

async function openLogin(page: Page, query: string) {
  const config = page.waitForResponse('**/api/auth/config');
  await page.goto(`/login${query}`);
  await config;
}

const card = (page: Page) => page.locator('.auth-card');

for (const [mode, query, settled] of [
  ['login', '', 'Sign in'],
  ['register', `?mode=register&email=${encodeURIComponent('reg@e2e.test')}`, 'Create account'],
  ['forgot', '?mode=forgot', 'Send reset link'],
] as const) {
  test(`AUTH_MODE local and both: the ${mode} page is the password form, and both renders exactly like local`, async ({ browser }) => {
    const html: string[] = [];
    for (const extra of [null, BOTH]) {
      const ctx = await browser.newContext({ serviceWorkers: 'block' });
      const page = await ctx.newPage();
      await fakeConfig(page, extra);
      await openLogin(page, query);
      await expect(page.getByRole('button', { name: settled, exact: true })).toBeVisible();
      await expect(page.getByLabel('Email')).toBeVisible();
      if (mode !== 'forgot') await expect(page.getByLabel('Password')).toBeVisible();
      await expect(page.getByRole('button', { name: `Sign in with ${NAME}` })).toHaveCount(0);
      await expect(page.locator('[data-testid^="login-"]')).toHaveCount(0);
      // Let the config's effects settle, then take the card as rendered.
      await page.waitForTimeout(300);
      html.push(await card(page).innerHTML());
      await ctx.close();
    }
    expect(html[1]).toBe(html[0]);
  });
}

test('AUTH_MODE oidc: sign-in is one button to the core, no password form', async ({ page }) => {
  await fakeConfig(page, OIDC);
  const seen = await catchCoreLogin(page);
  await openLogin(page, '');
  await expect(page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.getByRole('button', { name: `Sign in with ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.get('return')).toBe('/');
});

test('AUTH_MODE oidc: the first screen offers "Create account" next to sign-in, and it goes straight to the core sign-up', async ({ page }) => {
  await fakeConfig(page, OIDC_DIRECT);
  const seen = await catchCoreLogin(page);
  await openLogin(page, '');
  const signIn = page.getByRole('button', { name: `Sign in with ${NAME}` });
  const create = page.getByRole('button', { name: 'Create account', exact: true });
  await expect(signIn).toBeVisible();
  await expect(create).toBeVisible();
  // Same card, same width, sign-in first; the second button is the secondary style, not a text link.
  const [a, b] = [await signIn.boundingBox(), await create.boundingBox()];
  expect(b!.y).toBeGreaterThan(a!.y);
  expect(Math.round(b!.width)).toBe(Math.round(a!.width));
  await expect(create).toHaveClass(/btn-secondary/);
  await page.screenshot({ path: test.info().outputPath('oidc-first-screen.png') });
  await create.click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.get('signup')).toBe('1');
  expect(u.searchParams.get('return')).toBe('/');
  // Sign-in itself never asks for the sign-up page.
  await openLogin(page, '');
  await page.getByRole('button', { name: `Sign in with ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(2);
  expect(new URL(seen[1]).searchParams.has('signup')).toBe(false);
});

test('AUTH_MODE oidc: after "Create account" the new person returns to the page that asked for sign-in', async ({ page }) => {
  await fakeConfig(page, OIDC_DIRECT);
  const seen = await catchCoreLogin(page);
  // A deep link while signed out lands on /login; sign-up must bring them back to it, not to home.
  const config = page.waitForResponse('**/api/auth/config');
  await page.goto('/tasks?view=today');
  await config;
  await expect(page).toHaveURL(/\/login/);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.get('signup')).toBe('1');
  expect(u.searchParams.get('return')).toBe('/tasks?view=today');
});

test('AUTH_MODE oidc: back from a core that refused its sign-up page, the explaining page starts the normal sign-in for the same page', async ({ page }) => {
  // The server sends people here (completeLogin); this tab may still hold a config that says "direct".
  await fakeConfig(page, OIDC_DIRECT);
  const seen = await catchCoreLogin(page);
  await openLogin(page, '?mode=register&signup=explain&return=%2Ftasks%3Fview%3Dtoday');
  const box = page.getByTestId('login-core-register');
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(box).toContainText('choose “Create an account”');
  await expect(page).not.toHaveURL(/signup=|return=/);
  await box.getByRole('button', { name: `Create your ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.has('signup')).toBe(false);
  expect(u.searchParams.get('return')).toBe('/tasks?view=today');
});

test('AUTH_MODE oidc, a core without prompt=create: "Create account" opens the explaining page, whose button starts the core sign-in', async ({ page }) => {
  await fakeConfig(page, OIDC);
  const seen = await catchCoreLogin(page);
  await openLogin(page, '');
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  const box = page.getByTestId('login-core-register');
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(box).toContainText('choose “Create an account”');
  expect(seen.length).toBe(0);
  await box.getByRole('button', { name: `Create your ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  expect(new URL(seen[0]).searchParams.has('signup')).toBe(false);
});

test('AUTH_MODE oidc: a sign-up link (/login?mode=register) goes straight to the core sign-up when the core can', async ({ page }) => {
  await fakeConfig(page, OIDC_DIRECT);
  const seen = await catchCoreLogin(page);
  await openLogin(page, `?mode=register&email=${encodeURIComponent('new.person@e2e.test')}`);
  const box = page.getByTestId('login-core-register');
  await expect(box).toContainText('You’ll create it on the next page and come back here signed in.');
  await expect(box).not.toContainText('choose');
  await box.getByRole('button', { name: `Create your ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.get('signup')).toBe('1');
  expect(u.searchParams.get('login_hint')).toBe('new.person@e2e.test');
});

test('AUTH_MODE oidc + CORE_SIGNUP=invite: the first screen has no "Create account", only the invitation sentence', async ({ page }) => {
  await fakeConfig(page, { ...OIDC_INVITE, signupDirect: true }); // even if a server said so: closed stays closed
  await openLogin(page, '');
  await expect(page.getByRole('button', { name: `Sign in with ${NAME}` })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create account', exact: true })).toHaveCount(0);
  await expect(page.getByTestId('login-core-invite-hint')).toHaveText('New here? Sign-up is by invitation: open the invite link from your email.');
});

test('AUTH_MODE oidc: the register page starts the core sign-in (where they choose "Create an account")', async ({ page }) => {
  await fakeConfig(page, OIDC);
  const seen = await catchCoreLogin(page);
  await openLogin(page, `?mode=register&email=${encodeURIComponent('new.person@e2e.test')}`);
  const box = page.getByTestId('login-core-register');
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(box).toContainText('choose “Create an account”');
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await expect(box.getByRole('link')).toHaveCount(0); // no bare link to the core's /signup
  await page.screenshot({ path: test.info().outputPath('oidc-register.png') });
  await box.getByRole('button', { name: `Create your ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.get('login_hint')).toBe('new.person@e2e.test');
  expect(u.searchParams.get('return')).toBe('/');
});

test('AUTH_MODE oidc: the forgot page links to the core reset page, or offers sign-in when none is known', async ({ page }) => {
  await fakeConfig(page, OIDC);
  await openLogin(page, '?mode=forgot');
  const box = page.getByTestId('login-core-forgot');
  await expect(page.getByRole('heading', { name: 'Reset your password' })).toBeVisible();
  await expect(box).toContainText(`Passwords are managed by your ${NAME}`);
  await expect(page.getByText('send you a link')).toHaveCount(0);
  await expect(box.getByRole('link', { name: `Reset password at ${NAME}` })).toHaveAttribute('href', RESET);
  await page.screenshot({ path: test.info().outputPath('oidc-forgot.png') });

  await expect(box.getByRole('button', { name: `Sign in with ${NAME}` })).toBeVisible();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await fakeConfig(page, { ...OIDC, passwordResetUrl: undefined });
  const seen = await catchCoreLogin(page);
  await openLogin(page, '?mode=forgot');
  await expect(page.getByTestId('login-core-forgot').getByRole('link')).toHaveCount(0);
  await page.getByTestId('login-core-forgot').getByRole('button', { name: `Sign in with ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
});

test('AUTH_MODE oidc: an invite starts the core sign-in with the invite remembered', async ({ browser, request }) => {
  const owner = await createUser(request, 'Ida Inviter');
  const { id: teamId } = await api<{ id: string }>(request, 'POST', '/workspaces', owner.token, { name: 'Core Invite Team' });
  const email = uniqueEmail('core-invitee');
  const r = await api<{ inviteUrl?: string }>(request, 'POST', `/workspaces/${teamId}/members`, owner.token, { email, role: 'member' });
  const invitePath = new URL(r.inviteUrl!).pathname;
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await fakeConfig(page, OIDC);
  const seen = await catchCoreLogin(page);
  await page.goto(invitePath);
  await expect(page.getByRole('heading', { name: 'Join Core Invite Team' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in or create an account' })).toHaveCount(0);
  await expect(page.getByText('choose “Create an account”')).toBeVisible();
  await expect(page.getByRole('link', { name: `Create your ${NAME}` })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('oidc-invite.png') });
  await page.getByRole('button', { name: `Create your ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  const u = new URL(seen[0]);
  expect(u.searchParams.get('login_hint')).toBe(email);
  expect(u.searchParams.get('return')).toBe('/');
  // The invite is remembered, so home finishes it after the core sign-in.
  expect(await page.evaluate(() => Object.keys(localStorage).some((k) => k.includes('pendingInvite')))).toBe(true);
  await ctx.close();
});

test('AUTH_MODE local: the invite page still offers the password sign-up', async ({ browser, request }) => {
  const owner = await createUser(request, 'Lou Local');
  const { id: teamId } = await api<{ id: string }>(request, 'POST', '/workspaces', owner.token, { name: 'Local Invite Team' });
  const r = await api<{ inviteUrl?: string }>(request, 'POST', `/workspaces/${teamId}/members`, owner.token, { email: uniqueEmail('local-invitee'), role: 'member' });
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await fakeConfig(page, BOTH); // both behaves like local on the web
  await page.goto(new URL(r.inviteUrl!).pathname);
  await page.getByRole('button', { name: 'Sign in or create an account' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expect(page.getByLabel('Password')).toBeVisible();
  await ctx.close();
});

test('AUTH_MODE oidc + MCP_AS=own: an AI app connection signs in with the core and returns to its consent page', async ({ page, request, baseURL }) => {
  // The connector stays on Notivelo's own /oauth (owner decision 2026-12-13); only the person's sign-in is the core's.
  const reg = await request.post('/oauth/register', { data: { client_name: 'E2E Core Assistant', redirect_uris: ['https://client.e2e.example/callback'] } });
  expect(reg.status()).toBe(201);
  const clientId = (await reg.json()).client_id as string;
  await fakeConfig(page, OIDC);
  const seen = await catchCoreLogin(page);
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: 'https://client.e2e.example/callback',
    code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    code_challenge_method: 'S256',
    scope: 'notes:read notes:write',
    state: 'core-state',
    resource: `${baseURL}/mcp`,
  });
  await page.goto(`/oauth/authorize?${q}`);
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByText('Sign in to finish connecting an app')).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.getByRole('button', { name: `Sign in with ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  const back = new URL(seen[0]).searchParams.get('return') ?? '';
  expect(back).toMatch(/^\/oauth\/consent\?request=[\w-]+$/);
  // That consent request is live: once signed in (here: with a password user's token), it shows the app.
  const user = await createUser(request, 'Core Consent');
  const id = new URL(back, 'http://x').searchParams.get('request')!;
  const info = await api<{ client: { name: string } }>(request, 'GET', `/oauth/requests/${id}`, user.token);
  expect(info.client.name).toBe('E2E Core Assistant');
});

test('AUTH_MODE oidc + CORE_SIGNUP=invite: the register page has no "Create account", only the invite-only message and sign-in', async ({ page }) => {
  await fakeConfig(page, OIDC_INVITE);
  const seen = await catchCoreLogin(page);
  await openLogin(page, `?mode=register&email=${encodeURIComponent('stranger@e2e.test')}`);
  const box = page.getByTestId('login-core-invite-only');
  await expect(box).toContainText('Notivelo is invite-only right now. Ask a workspace owner to invite you; the invitation email lets you create your account.');
  await expect(page.getByTestId('login-core-register')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Create/ })).toHaveCount(0);
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('oidc-register-invite-only.png') });
  await box.getByRole('button', { name: `Sign in with ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  expect(new URL(seen[0]).searchParams.get('return')).toBe('/');
});

test('AUTH_MODE oidc + CORE_SIGNUP=invite: the invite page points to the invitation email, with sign-in for existing accounts', async ({ browser, request }) => {
  const owner = await createUser(request, 'Ina Inviter');
  const { id: teamId } = await api<{ id: string }>(request, 'POST', '/workspaces', owner.token, { name: 'Invite Only Team' });
  const email = uniqueEmail('invite-only');
  const r = await api<{ inviteUrl?: string }>(request, 'POST', `/workspaces/${teamId}/members`, owner.token, { email, role: 'member' });
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  await fakeConfig(page, OIDC_INVITE);
  const seen = await catchCoreLogin(page);
  await page.goto(new URL(r.inviteUrl!).pathname);
  await expect(page.getByRole('heading', { name: 'Join Invite Only Team' })).toBeVisible();
  await expect(page.getByTestId('invite-core-email')).toHaveText('Check your email for an invitation from Notivelo ID to create your account.');
  await expect(page.getByRole('button', { name: `Create your ${NAME}` })).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('oidc-invite-only.png') });
  await page.getByRole('button', { name: `Sign in with ${NAME}` }).click();
  await expect.poll(() => seen.length).toBe(1);
  expect(new URL(seen[0]).searchParams.get('login_hint')).toBe(email);
  expect(await page.evaluate(() => Object.keys(localStorage).some((k) => k.includes('pendingInvite')))).toBe(true);
  await ctx.close();
});
