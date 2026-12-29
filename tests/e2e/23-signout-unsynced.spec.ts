// Unsent edits and the end of a session (src/store/session.ts, src/lib/unsynced.ts): a lost session wipes nothing, and a
// sign-out asks first and keeps unsent edits for the account that made them.
import { expect, test, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test';
import { PASSWORD, createPage, createTeam, createUser, focusEnd, openPage, pageUrl, signInContext, firstEditor, type TestUser } from './helpers.ts';

/** Cut and restore the network, sockets included (Chromium's offline mode leaves open ones alone). */
async function network(ctx: BrowserContext, page: Page) {
  let offline = false;
  const sockets = new Set<WebSocketRoute>();
  await page.routeWebSocket(/\/(collab\/|api\/events)/, (ws) => {
    if (offline) return void ws.close({ code: 4000, reason: 'e2e offline' });
    ws.connectToServer();
    sockets.add(ws);
  });
  return async (off: boolean) => {
    offline = off;
    await ctx.setOffline(off);
    if (off) for (const ws of sockets) await ws.close({ code: 4000, reason: 'e2e offline' });
    sockets.clear();
  };
}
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
const copies = (page: Page, id: string) =>
  page.evaluate(async (p) => (await indexedDB.databases()).map((d) => d.name!).filter((n) => n.startsWith(`noteapp-page-${p}`)).sort(), id);
const marked = (page: Page) => page.evaluate(() => localStorage.getItem('noteapp.unsynced'));

test('signing out offline asks, keeps the edits, hides them from another account and sends them for the same one', async ({ browser, request }) => {
  test.setTimeout(90_000);
  const alice = await createUser(request, 'Ada Unsent');
  const bob = await createUser(request, 'Ben Other');
  const wsId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  const { pageId } = await createPage(request, alice, { wsId, page: 'Shared notes' });

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const setOffline = await network(ctx, page);
  await page.goto('/login');
  await login(page, alice);
  await openPage(page, wsId, pageId);
  await focusEnd(page);
  await page.keyboard.type('Sent line.');
  await expect.poll(() => marked(page)).toBeNull();

  await setOffline(true);
  await focusEnd(page);
  await page.keyboard.type(' Unsent line.');
  await expect.poll(() => marked(page)).not.toBeNull();

  // Cancel: nothing happens.
  await clickSignOut(page);
  const dialog = page.getByRole('dialog', { name: 'You have 1 unsynced change' });
  await expect(dialog).toContainText('Sign out anyway? They’ll be kept on this device and sent when you sign in again as this account.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(firstEditor(page)).toContainText('Unsent line.');

  await clickSignOut(page);
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  expect(await copies(page, pageId)).toEqual([`noteapp-page-${pageId}`]);

  // Bob, in the same tab: neither sees nor sends them. Back online, the page loads afresh by itself (src/lib/freshPage.ts).
  await page.evaluate(() => void ((window as unknown as { __old?: number }).__old = 1));
  await setOffline(false);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __old?: number }).__old === 1).catch(() => true)).toBe(false);
  await login(page, bob);
  await openPage(page, wsId, pageId);
  await expect(firstEditor(page)).toContainText('Sent line.');
  await expect(firstEditor(page)).not.toContainText('Unsent line.');
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible(); // the page has loaded afresh
  expect(await copies(page, pageId)).toEqual([`noteapp-page-${pageId}`]);

  // Alice again: sent without opening the page.
  await login(page, alice);
  await expect.poll(() => marked(page), { timeout: 20_000 }).toBeNull();
  const other = await browser.newContext();
  await signInContext(other, bob);
  const seen = await other.newPage();
  await openPage(seen, wsId, pageId);
  await expect(firstEditor(seen)).toContainText('Sent line. Unsent line.');
  await ctx.close();
  await other.close();
});

test('a refused session wipes nothing: sign in again and the unsent edits are sent', async ({ browser, request }) => {
  const user = await createUser(request, 'Lou Lost');
  const { pageId } = await createPage(request, user, { page: 'Kept notes' });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  const setOffline = await network(ctx, page);
  await page.goto('/login');
  await login(page, user);
  await openPage(page, user.wsId, pageId);
  await setOffline(true);
  await focusEnd(page);
  await page.keyboard.type('Before the session ended.');
  await expect.poll(() => marked(page)).not.toBeNull();

  await page.route('**/api/auth/refresh', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"expired"}' }));
  await setOffline(false);
  await page.goto(pageUrl(user.wsId, pageId));
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByText('You’ve been signed out. Sign in again to continue')).toBeVisible();
  expect(await copies(page, pageId)).toHaveLength(1);
  await page.unroute('**/api/auth/refresh');

  await login(page, user);
  await expect(page.getByText('You’ve been signed out.')).toHaveCount(0);
  await openPage(page, user.wsId, pageId);
  await expect(firstEditor(page)).toContainText('Before the session ended.');
  await expect.poll(() => marked(page), { timeout: 20_000 }).toBeNull();
  await ctx.close();
});

test('signing out with everything sent doesn’t ask and removes the local copies', async ({ browser, request }) => {
  const user = await createUser(request, 'Cleo Clean');
  const { pageId } = await createPage(request, user, { page: 'Sent notes' });
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto('/login');
  await login(page, user);
  await openPage(page, user.wsId, pageId);
  await focusEnd(page);
  await page.keyboard.type('All of it.'); // signed out right away: sent first, so nothing to ask
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
  await expect(page.getByLabel('Email')).toBeVisible(); // the page has loaded afresh
  await expect.poll(() => copies(page, pageId)).toEqual([]);
  expect(await marked(page)).toBeNull();
  await ctx.close();
});
