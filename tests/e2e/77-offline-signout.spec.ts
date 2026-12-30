// Signing out without a network, on a web session (Universal Core sign-in: an HttpOnly cookie the page cannot remove).
// The sign-out cannot reach the server, so the page remembers it (src/lib/signOutPending.ts) and finishes it at the
// server before anything uses the session again: the login screen stays and the session is over.
// The config's servers run AUTH_MODE=local, so this spec starts its own (tests/e2e/support/coreApp.ts).
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { expect, test, type BrowserContext, type Page, type WebSocketRoute } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

let server: ChildProcess;
let origin = '';

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = spawn(process.execPath, ['--import', 'tsx', 'tests/e2e/support/coreApp.ts'], { stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  server.stderr!.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-4000)));
  origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`the core app server did not start\n${err}`)), 100_000);
    server.once('exit', (code) => reject(new Error(`the core app server stopped (${code})\n${err}`)));
    createInterface({ input: server.stdout! }).on('line', (line) => {
      if (!line.startsWith('READY ')) return;
      clearTimeout(timer);
      resolve((JSON.parse(line.slice(6)) as { origin: string }).origin);
    });
  });
});
test.afterAll(() => void server?.kill());

/** Cut and restore the network, sockets included (Chromium's offline mode leaves open ones alone). */
async function network(ctx: BrowserContext) {
  let offline = false;
  const sockets = new Set<WebSocketRoute>();
  await ctx.routeWebSocket(/\/(collab\/|api\/events)/, (ws) => {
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

const accountMenu = (page: Page) => page.locator('[aria-label*="ccount"]').first();
const loginCard = (page: Page) => page.locator('.auth-card');
/** What the server says about the browser's session cookie. */
const me = async (ctx: BrowserContext) => (await ctx.request.get(`${origin}/api/me`)).status();

/** Through the mock core (it signs its one account in without asking) and back, on a web session. */
async function signIn(page: Page) {
  await page.goto(`${origin}/api/auth/oidc/login?return=${encodeURIComponent('/')}`);
  await expect(accountMenu(page)).toBeVisible({ timeout: 20_000 });
}

async function signOut(page: Page) {
  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
}

/** The core's own sign-out page asks once ("Yes, sign me out"), then comes back to the login screen. */
const coreYes = (page: Page) => page.getByRole('button', { name: 'Yes, sign me out' });
async function confirmAtCore(page: Page) {
  await expect(coreYes(page)).toBeVisible({ timeout: 20_000 });
  await coreYes(page).click();
  await expect(page).toHaveURL(new RegExp(`^${origin}/login`), { timeout: 15_000 });
}
/** Every answer to the page's own session check that said "signed in". */
function signedInAnswers(page: Page): string[] {
  const seen: string[] = [];
  page.on('response', (r) => {
    if (r.url() === `${origin}/api/me` && r.status() === 200) seen.push(r.url());
  });
  return seen;
}
const pendingEntry = (page: Page) => page.evaluate(() => localStorage.getItem('noteapp.signOutPending'));

test('signing out online ends the web session (the base case)', async ({ browser }) => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page);
  expect(await me(ctx)).toBe(200);
  await accountMenu(page).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect.poll(() => me(ctx)).toBe(401);
  await ctx.close();
});

test('signing out offline: when the network returns the sign-out is finished at the server and the login screen stays', async ({ browser }) => {
  test.setTimeout(90_000);
  const ctx = await browser.newContext();
  const setOffline = await network(ctx);
  const page = await ctx.newPage();
  await signIn(page);
  expect(await me(ctx)).toBe(200);
  // No signed-in call may be answered from here on: none goes out before the session is over.
  let signedOut = false;
  const leaked: string[] = [];
  page.on('response', (r) => {
    if (signedOut && r.url() === `${origin}/api/me` && r.status() === 200) leaked.push(r.url());
  });

  await setOffline(true);
  await signOut(page);
  signedOut = true;
  // The cookie is still there (the page cannot remove it) and the server never heard of the sign-out.
  expect((await ctx.cookies(origin)).some((c) => c.name === 'nv_session')).toBe(true);

  await setOffline(false);
  // The page loads afresh and finishes the sign-out: the session is over at the server.
  await expect.poll(() => me(ctx), { timeout: 20_000 }).toBe(401);
  // The core's own session is ended too: its sign-out page asks, then comes back to the login screen.
  await confirmAtCore(page);
  await expect(page).toHaveURL(new RegExp(`^${origin}/login`), { timeout: 15_000 });
  await expect(loginCard(page)).toBeVisible();
  await expect(accountMenu(page)).toHaveCount(0);
  expect(leaked).toEqual([]);
  // Nothing is left to finish, and the next load is signed out as well.
  expect(await page.evaluate(() => localStorage.getItem('noteapp.signOutPending'))).toBeNull();
  await page.reload();
  await expect(loginCard(page)).toBeVisible();
  expect(await me(ctx)).toBe(401);
  await ctx.close();
});

test('signing out offline and closing the tab: the next visit finishes the sign-out before showing anything', async ({ browser }) => {
  test.setTimeout(90_000);
  const ctx = await browser.newContext();
  const setOffline = await network(ctx);
  const page = await ctx.newPage();
  await signIn(page);
  await setOffline(true);
  await signOut(page);
  await page.close(); // the tab goes while the network is still down
  await setOffline(false);
  expect(await me(ctx)).toBe(200); // nothing has told the server yet

  const next = await ctx.newPage();
  const signedInAnswers: string[] = [];
  next.on('response', (r) => {
    if (r.url() === `${origin}/api/me` && r.status() === 200) signedInAnswers.push(r.url());
  });
  await next.goto(`${origin}/`);
  await expect.poll(() => me(ctx), { timeout: 20_000 }).toBe(401);
  await confirmAtCore(next);
  await expect(loginCard(next)).toBeVisible({ timeout: 15_000 });
  await expect(accountMenu(next)).toHaveCount(0);
  expect(signedInAnswers).toEqual([]);
  await ctx.close();
});

test('another tab that is signed in goes to the login screen at once, and no tab uses the session again', async ({ browser }) => {
  test.setTimeout(90_000);
  const ctx = await browser.newContext();
  const setOffline = await network(ctx);
  const one = await ctx.newPage();
  await signIn(one);
  const two = await ctx.newPage();
  await two.goto(`${origin}/`);
  await expect(accountMenu(two)).toBeVisible({ timeout: 20_000 });

  await setOffline(true);
  const after = [signedInAnswers(one), signedInAnswers(two)];
  await signOut(one);
  // Still offline: the other tab has left the account too.
  await expect(loginCard(two)).toBeVisible({ timeout: 15_000 });
  await expect(accountMenu(two)).toHaveCount(0);
  expect(await pendingEntry(two)).not.toBeNull();

  await setOffline(false);
  await expect.poll(() => me(ctx), { timeout: 20_000 }).toBe(401);
  // The tab that finished the sign-out goes on to the core's own sign-out; the other one just stays signed out.
  await expect.poll(async () => (await coreYes(one).isVisible()) || (await coreYes(two).isVisible()), { timeout: 20_000 }).toBe(true);
  await confirmAtCore((await coreYes(one).isVisible()) ? one : two);
  for (const p of [one, two]) {
    await expect(loginCard(p)).toBeVisible({ timeout: 15_000 });
    await expect(accountMenu(p)).toHaveCount(0);
  }
  expect(after).toEqual([[], []]);
  expect(await pendingEntry(one)).toBeNull();
  await ctx.close();
});

test('the server keeps answering the sign-out with an error: the login screen stays without reloading over and over, and signing in again works', async ({ browser }) => {
  test.setTimeout(120_000);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page);
  const oldRef = ((await (await ctx.request.get(`${origin}/api/me`)).json()) as { sessionRef: string }).sessionRef;
  let refused = 0;
  await ctx.route('**/api/auth/oidc/logout', (r) => {
    refused++;
    return r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"server"}' });
  });
  let loads = 0;
  page.on('load', () => loads++); // documents loaded (moving between the app's own pages is not one)

  await signOut(page);
  const seen = signedInAnswers(page); // from here on the session may not be used
  await page.waitForTimeout(12_000); // longer than the first two retries
  await expect(loginCard(page)).toBeVisible();
  await expect(accountMenu(page)).toHaveCount(0);
  expect(loads).toBeLessThanOrEqual(1); // the fresh page after signing out, nothing after it
  expect(refused).toBeGreaterThanOrEqual(2); // it keeps trying
  expect(refused).toBeLessThan(8); // ... without hammering
  expect(seen).toEqual([]); // the old session is not used meanwhile
  expect(await pendingEntry(page)).not.toBeNull();
  // A reload is signed out as well.
  await page.reload();
  await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
  await expect(accountMenu(page)).toHaveCount(0);
  expect(seen).toEqual([]);

  // Signing in again: through the core with a fresh login, and the new session (never the old one) is used.
  const toCore: string[] = [];
  page.on('request', (r) => {
    if (r.isNavigationRequest() && r.url().includes('/api/auth/oidc/login')) toCore.push(r.url());
  });
  await page.locator('.auth-core').first().click();
  await expect(accountMenu(page)).toBeVisible({ timeout: 30_000 });
  expect(toCore.some((u) => new URL(u).searchParams.get('fresh') === '1')).toBe(true);
  const now = (await (await ctx.request.get(`${origin}/api/me`)).json()) as { sessionRef: string };
  expect(now.sessionRef).not.toBe(oldRef);
  expect(await pendingEntry(page)).toBeNull();
  await ctx.close();
});

// A tab can hold an older name for the session than the browser's cookie: every sign-in makes a new session, and a tab
// that was open meanwhile is not told. Signing out there must still end the session the browser is on.
for (const offline of [false, true])
  test(`signing out ${offline ? 'offline' : 'online'} in a tab that was open while another tab signed in again: the session the browser holds is ended`, async ({ browser }) => {
    test.setTimeout(120_000);
    const ctx = await browser.newContext();
    const setOffline = await network(ctx);
    const one = await ctx.newPage();
    await signIn(one);
    const refOf = async () => ((await (await ctx.request.get(`${origin}/api/me`)).json()) as { sessionRef?: string }).sessionRef;
    const first = await refOf();
    await one.waitForTimeout(2_000); // the first tab is idle from here on
    const two = await ctx.newPage();
    await signIn(two); // the same person again: a new session replaces the cookie
    expect(await refOf()).not.toBe(first);
    await two.close();

    if (offline) await setOffline(true);
    await accountMenu(one).click();
    await one.getByRole('menuitem', { name: 'Sign out' }).click();
    if (offline) {
      await expect(loginCard(one)).toBeVisible({ timeout: 15_000 });
      expect(await me(ctx)).toBe(200); // the server has not heard yet
      await setOffline(false);
    }
    await expect.poll(() => me(ctx), { timeout: 20_000 }).toBe(401);
    await confirmAtCore(one);
    await expect(loginCard(one)).toBeVisible({ timeout: 15_000 });
    await expect(accountMenu(one)).toHaveCount(0);
    expect(await pendingEntry(one)).toBeNull();
    await ctx.close();
  });

// Something between the browser and the server answers in its place (a captive portal, a proxy, a maintenance page).
for (const kind of ['200 html', '404 html', '204 empty'] as const)
  test(`an answer to the sign-out that is not the server's own (${kind}) leaves it unfinished`, async ({ browser }) => {
    test.setTimeout(90_000);
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    await signIn(page);
    await ctx.route('**/api/auth/oidc/logout', (r) =>
      kind === '204 empty'
        ? r.fulfill({ status: 204, body: '' })
        : r.fulfill({ status: kind === '200 html' ? 200 : 404, contentType: 'text/html', body: '<html><body>Sign in to the network</body></html>' }),
    );
    await signOut(page);
    const seen = signedInAnswers(page);
    await page.waitForTimeout(3_000);
    expect(await pendingEntry(page)).not.toBeNull();
    expect(await me(ctx)).toBe(200); // the server never heard of it
    await expect(loginCard(page)).toBeVisible();
    // The server can be reached again: the next load finishes the sign-out and is signed out.
    await ctx.unroute('**/api/auth/oidc/logout');
    await page.reload();
    await expect.poll(() => me(ctx), { timeout: 20_000 }).toBe(401);
    await confirmAtCore(page);
    await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
    await expect(accountMenu(page)).toHaveCount(0);
    expect(seen).toEqual([]);
    await ctx.close();
  });
