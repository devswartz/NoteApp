// One loaded page serves one session (src/lib/freshPage.ts): when the session ends, the page is loaded afresh, so
// nothing the previous account's page held in memory is there for the next one.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, createUser, type TestUser } from './helpers.ts';

type Held = { __held?: number };
/** Stands for anything a page holds in memory (a module, a socket, a document): gone only with a page load. */
const hold = (page: Page) => page.evaluate(() => void ((window as unknown as Held).__held = 1));
const held = (page: Page) => page.evaluate(() => (window as unknown as Held).__held === 1);
/**
 * Stands for a module with changes it has not stored yet: it makes the browser ask before the page is left. The
 * handlers are the ones the modules ship (read from their packages), each asking in its own way.
 */
const ASKING = {
  // @suite-app/docs-web 0.1.19 (src/unsaved.ts), while an edit is not confirmed by the server.
  docs: () =>
    window.addEventListener('beforeunload', (e) => {
      e.preventDefault();
      e.returnValue = '';
    }),
  // @suite-app/slides-web 0.1.8 (DocumentEditor), for a deck that was closed under unsaved changes.
  slides: () => window.addEventListener('beforeunload', (e) => e.preventDefault()),
  // The Sheets editor's close service (@suite-app/sheets-web 0.1.13): a text as returnValue, returned too.
  sheetsText: () =>
    window.addEventListener('beforeunload', (e) => {
      const text = 'You have unsaved changes';
      (e as unknown as { returnValue: string }).returnValue = text;
      return text;
    }),
  // The oldest way: a text returned from window.onbeforeunload.
  onbeforeunload: () => void (window.onbeforeunload = () => 'You have unsaved changes'),
} as const;
const unsavedWork = (page: Page, how: keyof typeof ASKING = 'docs') => page.evaluate(ASKING[how]);

async function login(page: Page, user: TestUser) {
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/w\//);
}
const clickSignOut = async (page: Page) => {
  await page.locator('[aria-label*="ccount"]').first().click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
};
/** The login page of a freshly loaded page. */
async function freshLogin(page: Page) {
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => held(page).catch(() => true)).toBe(false);
}

test('signing out loads the page afresh, and the next account starts on a clean page', async ({ page, request }) => {
  const ada = await createUser(request, 'Ada Fresh');
  const ben = await createUser(request, 'Ben Fresh');
  await page.goto('/login');
  await login(page, ada);
  await hold(page);

  await clickSignOut(page);
  await freshLogin(page);

  await login(page, ben);
  expect(await held(page)).toBe(false);
  // Signed in: the page stays (no reload loop).
  await hold(page);
  await page.waitForTimeout(1500);
  expect(await held(page)).toBe(true);
});

for (const how of Object.keys(ASKING) as (keyof typeof ASKING)[])
  test(`unsaved work in a module (asking as “${how}”): sign-out asks first, and the browser’s own question never holds the page back`, async ({ page, request }) => {
    await unsavedSignOut(page, await createUser(request, `Una ${how}`), how);
  });

async function unsavedSignOut(page: Page, user: TestUser, how: keyof typeof ASKING) {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss(); // "stay on this page"
  });
  await page.goto('/login');
  await login(page, user);
  await hold(page);
  await unsavedWork(page, how);

  // Cancel: still signed in, on the same page.
  await clickSignOut(page);
  const dialog = page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });
  await expect(dialog).toContainText('Sign out anyway? Those changes will be lost.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/w\//);
  expect(await held(page)).toBe(true);

  await clickSignOut(page);
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await freshLogin(page);
  expect(asked).toEqual([]);
}

test('a module that listens but has nothing unsaved: sign-out does not ask', async ({ page, request }) => {
  const user = await createUser(request, 'Nia Nothing');
  await page.goto('/login');
  await login(page, user);
  await hold(page);
  // What the modules' handlers do when everything is stored: nothing.
  await page.evaluate(() => window.addEventListener('beforeunload', () => {}));
  await clickSignOut(page);
  await freshLogin(page);
});

test('a session the server ended loads the page afresh, once, with the notice', async ({ page, request }) => {
  const user = await createUser(request, 'Lou Ended');
  await page.goto('/login');
  await login(page, user);
  await hold(page);
  await unsavedWork(page);
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss();
  });

  await page.route('**/api/**', (r) => (new URL(r.request().url()).pathname === '/api/health' ? r.fallback() : r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"expired"}' })));
  // Any call the server now refuses ends the session: one the app makes by itself, or the one behind this click.
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Tasks', exact: true }).click({ timeout: 2000 }).catch(() => {});
  await freshLogin(page);
  await expect(page.getByText('You’ve been signed out. Sign in again to continue')).toBeVisible();
  expect(asked).toEqual([]);

  // The login page stays as it is: no second reload.
  await hold(page);
  await page.waitForTimeout(2000);
  expect(await held(page)).toBe(true);
  await page.unroute('**/api/**');
});

test('signing out in one tab loads the other tab afresh', async ({ context, request }) => {
  const user = await createUser(request, 'Tia Tabs');
  const one = await context.newPage();
  await one.goto('/login');
  await login(one, user);
  const two = await context.newPage();
  await two.goto('/');
  await expect(two).toHaveURL(/\/w\//);
  await hold(two);

  await clickSignOut(one);
  await freshLogin(one);
  await freshLogin(two);
});

test('signing out offline: the page reloads when the network is back', async ({ context, page, request }) => {
  const user = await createUser(request, 'Olaf Offline');
  await page.goto('/login');
  await login(page, user);
  await hold(page);

  await context.setOffline(true);
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await held(page)).toBe(true); // an offline reload might not come back: it waits

  await context.setOffline(false);
  await freshLogin(page);
});

test('a server that keeps ending the session: one reload, then the login page stays, and signing in starts on a fresh page', async ({ page, request }) => {
  const user = await createUser(request, 'Lia Loop');
  await page.goto('/login');
  await login(page, user);
  let loads = 0;
  page.on('load', () => loads++);
  // Refreshing the session still works; every other call is refused. So each fresh page signs itself in again and
  // loses that session at once.
  await page.route('**/api/**', (r) => {
    const p = new URL(r.request().url()).pathname;
    return p === '/api/health' || p === '/api/auth/refresh' ? r.fallback() : r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"expired"}' });
  });
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Tasks', exact: true }).click({ timeout: 2000 }).catch(() => {});

  // One reload; the second loss leaves the page where it is: signed out, with the login form and the notice.
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => loads).toBe(1);
  await expect(page.getByText('You’ve been signed out. Sign in again to continue').first()).toBeVisible();
  await page.waitForTimeout(6000);
  expect(loads).toBe(1);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.body).visibility)).toBe('visible');

  // The server behaves again. This page saw a session end without a reload, so the next session starts on a fresh one.
  await page.unroute('**/api/**');
  await hold(page);
  await login(page, user);
  await expect.poll(() => held(page).catch(() => true)).toBe(false);
  expect(loads).toBe(2);
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/w\//);
  expect(loads).toBe(2);
});

test('signing in while the reload waits for the network: told to wait, and the page stays', async ({ context, page, request }) => {
  const user = await createUser(request, 'Wim Waits');
  await page.goto('/login');
  await login(page, user);
  await hold(page);

  await context.setOffline(true);
  await clickSignOut(page);
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByText('You’re offline. Sign in when you’re connected again.')).toBeVisible();
  await page.waitForTimeout(1000);
  expect(await held(page)).toBe(true); // not reloaded into the browser's "no connection" page
  await expect(page.getByLabel('Email')).toBeVisible();

  await context.setOffline(false);
  await freshLogin(page);
  await login(page, user);
});

test('“Switch account” on an invite, where the core is the only way in: straight to the core sign-in', async ({ page, request }) => {
  const user = await createUser(request, 'Sam Switch');
  await page.goto('/login');
  await login(page, user);

  // An invite for another address, on a server whose only sign-in is the core.
  await page.route('**/api/auth/config', async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), oidc: { name: 'Core' }, localPasswords: false } });
  });
  await page.route('**/api/invites/tok-switch', (r) =>
    r.fulfill({ json: { workspaceId: 'ws-invited', workspaceName: 'Invited Team', invitedByName: 'Ina', email: 'someone.else@example.com', role: 'member', expired: false } }),
  );
  const core: string[] = [];
  await page.route('**/api/auth/oidc/login**', (r) => {
    core.push(r.request().url());
    return r.fulfill({ contentType: 'text/html', body: '<title>core</title><h1>Core sign-in</h1>' });
  });
  await page.goto('/invite/tok-switch');
  const configured = page.waitForResponse('**/api/auth/config');
  await expect(page.getByRole('button', { name: 'Switch account' })).toBeVisible();
  await configured;
  await hold(page);

  await page.getByRole('button', { name: 'Switch account' }).click();
  await expect(page.getByRole('heading', { name: 'Core sign-in' })).toBeVisible();
  await page.waitForTimeout(1500); // and it stays there: no reload of the invite page wins over it
  await expect(page.getByRole('heading', { name: 'Core sign-in' })).toBeVisible();
  expect(core).toHaveLength(1);
  const to = new URL(core[0]);
  expect(to.searchParams.get('return')).toBe('/');
  expect(to.searchParams.get('login_hint')).toBe('someone.else@example.com');
  // The invite is remembered for after the sign-in, and nobody is signed in here any more.
  expect(await page.evaluate(() => [localStorage.getItem('noteapp.pendingInvite'), localStorage.getItem('noteapp.signedInUser')])).toEqual(['tok-switch ws-invited', null]);
});
