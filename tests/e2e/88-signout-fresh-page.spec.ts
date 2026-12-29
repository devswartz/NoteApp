// One loaded page serves one session (src/lib/freshPage.ts): when the session ends, the page is loaded afresh, so
// nothing the previous account's page held in memory is there for the next one.
import { expect, test, type Page } from '@playwright/test';
import { PASSWORD, createUser, type TestUser } from './helpers.ts';

type Held = { __held?: number };
/** Stands for anything a page holds in memory (a module, a socket, a document): gone only with a page load. */
const hold = (page: Page) => page.evaluate(() => void ((window as unknown as Held).__held = 1));
const held = (page: Page) => page.evaluate(() => (window as unknown as Held).__held === 1);
/** Stands for a module with changes it has not stored yet: it makes the browser ask before the page is left. */
const unsavedWork = (page: Page) =>
  page.evaluate(() =>
    window.addEventListener('beforeunload', (e) => {
      e.preventDefault();
      e.returnValue = '';
    }),
  );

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

test('unsaved work in a module: sign-out asks first, and the browser’s own question never holds the page back', async ({ page, request }) => {
  const user = await createUser(request, 'Una Unsaved');
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss(); // "stay on this page"
  });
  await page.goto('/login');
  await login(page, user);
  await hold(page);
  await unsavedWork(page);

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
