// The module sign-out contract (src/modules/lifecycle.ts; `ModuleLifecycle` in @suite/contracts 0.3.0) with the real
// @suite-app/sheets-web 0.1.17 package: a workbook closed with changes the server has not confirmed stays connected,
// so the host asks through hasUnstoredWork() before it signs out or reloads for a new version, and calls dispose()
// before the session ends.
// The Sheets BFF (/x/sheets/*) is a stand-in in the browser (page.route, routeWebSocket). Its socket sends what a sync
// server sends first (write access, an empty workbook) and then never confirms anything: what the test types into a
// cell is the unconfirmed change (the first sheet the editor gives a new workbook does not count as one). Sign-in is the e2e server's own password login. Generated data only.
// See 92-slides-lifecycle.spec.ts for Slides.
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { PASSWORD, createUser, type TestUser } from './helpers.ts';

const ORG_A = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e04';
const BOOK = '7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const book = { id: BOOK, workspaceId: ORG_A, title: 'Quarter budget', createdBy: 'e2e', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };
// @suite/sync frames: ACCESS write; SYNC step 1 with an empty state vector; SYNC step 2 with an empty update.
const FIRST_FRAMES = [[6, 2], [0, 0, 1, 0], [0, 1, 2, 0, 0]];

interface Bff {
  /** Every request to the stand-in: "METHOD path" (without the /x/sheets prefix). */
  calls: string[];
  conns: { ws: WebSocketRoute; closedByPage: boolean }[];
  /** Close every open socket the way a server or a dropped line does. */
  closeAll(code: number): Promise<void>;
}

/** The capability, a core org on every workspace, and a Sheets BFF with one new (empty) workbook. */
async function standInSheets(page: Page): Promise<Bff> {
  const places = [{ id: ORG_A, name: 'Personal' }];
  const bff: Bff = {
    calls: [],
    conns: [],
    closeAll: async (code) => {
      for (const c of [...bff.conns]) await c.ws.close({ code }).catch(() => {});
    },
  };
  const session = { user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant: places[0], role: 'owner', active: true, workspaces: places, app: { id: 'suite_sheets', name: 'Sheets' } };
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:sheets'] } }).catch(() => {});
  });
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as { id: string }[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG_A, kind: 'personal' })) }).catch(() => {});
  });
  await page.route('**/x/sheets/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.slice('/x/sheets'.length);
    bff.calls.push(`${req.method()} ${path}`);
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body }).catch(() => {});
    if (path === '/auth/session') return json({ csrfToken: 'csrf-from-bff' });
    if (path === '/api/session') return json(session);
    const ws = /^\/api\/workspaces\/([^/]+)(\/.*)?$/.exec(path);
    if (!ws || req.method() !== 'GET') return json({ error: 'not_found' }, 404);
    const rest = ws[2] ?? '';
    if (rest === '/documents') return json({ documents: [book] });
    if (rest === '/trash') return json({ documents: [], canPurge: true });
    if (rest === '/members') return json({ members: [], canManage: true });
    if (rest === `/documents/${BOOK}`) return json(book);
    if (rest === `/documents/${BOOK}/comments`) return json({ threads: [], canComment: true, me: 'e2e', canModerate: true });
    if (rest === `/documents/${BOOK}/versions`) return json({ versions: [], canRestore: true });
    return json({ error: 'not_found' }, 404);
  });
  await page.routeWebSocket(/\/x\/sheets\/ws\//, (ws) => {
    const c = { ws, closedByPage: false };
    bff.conns.push(c);
    bff.calls.push(`WS ${new URL(ws.url()).pathname.slice('/x/sheets'.length)}`);
    ws.onClose(() => void (c.closedByPage = true));
    ws.onMessage(() => {}); // nothing the editor sends is ever confirmed
    try {
      for (const f of FIRST_FRAMES) ws.send(Buffer.from(f));
    } catch {
      /* closed meanwhile */
    }
  });
  // Counted in the page and kept over a reload: sockets the page closed itself (dispose), and `beforeunload` events
  // the page was sent (the host's fallback for modules without hasUnstoredWork sends one; a real unload does too).
  await page.addInitScript(() => {
    const bump = (key: string) => sessionStorage.setItem(key, String(Number(sessionStorage.getItem(key) ?? 0) + 1));
    const real = WebSocket.prototype.close;
    WebSocket.prototype.close = function (...args: [number?, string?]) {
      if (this.url.includes('/x/sheets/ws/')) {
        bump('e2e.closed');
        // Kept for this page: the socket and the state close() found it in (see the offline sign-out test).
        const w = window as unknown as { __e2eClosed?: { ws: WebSocket; from: number }[] };
        (w.__e2eClosed ??= []).push({ ws: this, from: this.readyState });
      }
      return real.apply(this, args);
    };
    window.addEventListener('beforeunload', () => bump('e2e.beforeunload'), true);
  });
  return bff;
}

async function login(page: Page, user: TestUser) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/w\//);
}
const clickSignOut = async (page: Page) => {
  await page.getByRole('button', { name: 'Account and settings' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
};
const views = (page: Page, name: string) => page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name, exact: true });
const question = (page: Page) => page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });
const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { __old?: number }).__old = 1));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { __old?: number }).__old === 1);
const counted = (page: Page, key: 'closed' | 'beforeunload') => page.evaluate((k) => Number(sessionStorage.getItem(`e2e.${k}`) ?? 0), key);
const sheets = (page: Page) => page.locator('.suite-module[data-module="sheets"]').first();
function browserQuestions(page: Page): string[] {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss(); // "stay on this page"
  });
  return asked;
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

/** A new version waiting: the app offers "Reload". What the waiting worker is sent is kept in sessionStorage (e2e.sw). */
async function newVersionWaiting(page: Page) {
  await page.addInitScript(() => {
    const worker = {
      state: 'installed',
      addEventListener() {},
      removeEventListener() {},
      postMessage: (m: unknown) => sessionStorage.setItem('e2e.sw', `${sessionStorage.getItem('e2e.sw') ?? ''}${String(m)};`),
    };
    const reg = { waiting: worker, installing: null, active: worker, addEventListener() {}, removeEventListener() {}, update: async () => {} };
    const container = {
      controller: worker,
      register: async () => reg,
      getRegistration: async () => reg,
      getRegistrations: async () => [reg],
      ready: new Promise(() => {}),
      addEventListener() {}, // the new version never takes the page over: the app has to load it again itself
      removeEventListener() {},
    };
    Object.defineProperty(Navigator.prototype, 'serviceWorker', { configurable: true, get: () => container });
  });
}

/** Type into a cell of the open grid (the second row of the second column); it stays open unless `enter`. */
async function typeInCell(page: Page, enter = true) {
  await sheets(page).getByTestId('workbook-grid').locator('canvas[id^="univer-sheet-main-canvas"]').click({ position: { x: 180, y: 55 } });
  await page.keyboard.type('Rent');
  if (enter) await page.keyboard.press('Enter');
}
/** Open the workbook; with `edit`, type a value the stand-in server never confirms. */
async function openBook(page: Page, user: TestUser, bff: Bff, edit = true) {
  await page.goto(`/w/${user.wsId}/sheets`);
  await sheets(page).getByText('Quarter budget').first().click();
  await expect(sheets(page).getByTestId('workbook-grid')).toHaveAttribute('data-ready', 'true', { timeout: 30_000 });
  expect(bff.conns).toHaveLength(1);
  if (edit) {
    await typeInCell(page);
    await expect(sheets(page).getByText('Saving…')).toBeVisible();
  }
}
/** Leave Sheets for Notes: the workbook's editor is gone, its replica stays connected. */
async function toNotes(page: Page) {
  await views(page, 'Notes').click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
}

test('unconfirmed workbook changes: sign-out asks what the module itself says, Cancel keeps everything, then it closes the workbook and the next account gets a clean page', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const ada = await createUser(request, 'Ada Sheets');
  const ben = await createUser(request, 'Ben Sheets');
  const bff = await standInSheets(page);
  await login(page, ada);
  await openBook(page, ada, bff);

  // With the editor open: the app asks; Cancel leaves the editor as it was.
  await clickSignOut(page);
  await expect(question(page)).toContainText('A document you edited hasn’t finished saving. Sign out anyway? Those changes may be lost.');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(sheets(page).getByTestId('workbook-grid')).toBeVisible();

  // Inside the app nobody asks: on to Notes, and the workbook is still connected.
  await toNotes(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([asked, await counted(page, 'closed'), bff.conns[0]!.closedByPage]).toEqual([[], 0, false]);

  // Reloading by hand with Sheets not on the page: the browser asks (the module's own listener); "stay" keeps it all.
  await mark(page);
  await page.evaluate(() => setTimeout(() => location.reload(), 0));
  await expect.poll(() => asked).toEqual(['beforeunload']);
  expect([await marked(page), await counted(page, 'closed')]).toEqual([true, 0]);

  // Sign out: the answer comes from hasUnstoredWork(), so the host's own `beforeunload` check is not needed and the
  // page is sent no such event (only the reload by hand above sent one).
  const sent = await counted(page, 'beforeunload');
  await clickSignOut(page);
  await expect(question(page)).toBeVisible();
  expect(await counted(page, 'beforeunload')).toBe(sent);
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/w\//);
  expect([await marked(page), await counted(page, 'closed'), bff.conns[0]!.closedByPage]).toEqual([true, 0, false]);

  // Sign out for real: dispose() closes the workbook's socket before the page goes; the browser is not asked again.
  await clickSignOut(page);
  await question(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => marked(page).catch(() => true)).toBe(false); // a fresh page
  expect([await counted(page, 'closed'), asked]).toEqual([1, ['beforeunload']]);

  // The next account in the same tab: nothing of the workbook is there to reconnect or to ask about.
  const before = bff.calls.length;
  await page.getByLabel('Email').fill(ben.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/w\//);
  await bff.closeAll(1006);
  await page.waitForTimeout(8_000); // longer than the provider's first reconnects
  expect(bff.calls.slice(before)).toEqual([]);
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a session the server ended while a closed workbook is unconfirmed: no question, the workbook is closed, the page starts afresh', async ({ page, request }) => {
  test.setTimeout(60_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Lou Sheets');
  const bff = await standInSheets(page);
  await login(page, user);
  await openBook(page, user, bff);
  await toNotes(page);
  await mark(page);

  await page.route('**/api/**', (r) => {
    const path = new URL(r.request().url()).pathname;
    return path === '/api/health' || path.startsWith('/x/') ? r.fallback() : r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"expired"}' });
  });
  await views(page, 'Tasks').click({ timeout: 2000 }).catch(() => {});
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => marked(page).catch(() => true)).toBe(false);
  await expect(page.getByText('You’ve been signed out. Sign in again to continue')).toBeVisible();
  expect([asked, await counted(page, 'closed')]).toEqual([[], 1]);
});

test('new version with a closed workbook unconfirmed: Reload asks; Cancel changes nothing; then the workbook is closed and the page is loaded again', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Una Sheets');
  const bff = await standInSheets(page);
  await newVersionWaiting(page);
  await login(page, user);
  await openBook(page, user, bff);
  await toNotes(page);
  await mark(page);
  const reload = page.getByRole('button', { name: 'Reload', exact: true });
  const sentToWorker = () => page.evaluate(() => sessionStorage.getItem('e2e.sw') ?? '');

  await expect(page.getByText('A new version is available')).toBeVisible();
  const sent = await counted(page, 'beforeunload'); // the page loads so far
  await reload.click();
  await expect(question(page)).toContainText('Something you changed or uploaded hasn’t finished saving. Reload anyway? It may be lost.');
  expect(await counted(page, 'beforeunload')).toBe(sent); // the module answered; the host's own check sent no event
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(4_500); // longer than the take-over limit and the close-down limit
  expect([await marked(page), await counted(page, 'closed'), await sentToWorker(), asked]).toEqual([true, 0, '', []]);
  // Still usable: the workbook opens again with what it held.
  await views(page, 'Sheets').click();
  await sheets(page).getByText('Quarter budget').first().click();
  await expect(sheets(page).getByTestId('workbook-grid')).toBeVisible();
  await toNotes(page);
  const closed = await counted(page, 'closed'); // reopening the workbook moved it to a new connection

  await reload.click();
  await question(page).getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => marked(page).catch(() => true), { timeout: 10_000 }).toBe(false);
  await expect(page).toHaveURL(/\/w\//); // still signed in
  expect([(await counted(page, 'closed')) - closed, await sentToWorker(), asked]).toEqual([1, 'skipWaiting;', []]);
});

for (const opened of ['list', 'workbook'] as const) {
  test(`nothing unstored (only the ${opened} opened): sign-out has nothing to ask`, async ({ page, request }) => {
    const asked = browserQuestions(page);
    const user = await createUser(request, 'Ivo Sheets');
    const bff = await standInSheets(page);
    await login(page, user);
    if (opened === 'workbook') await openBook(page, user, bff, false);
    else {
      await page.goto(`/w/${user.wsId}/sheets`);
      await expect(sheets(page).getByText('Quarter budget').first()).toBeVisible();
    }
    await clickSignOut(page);
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(asked).toEqual([]);
  });
}

test('text typed into a cell that is still open: sign-out asks before anything is closed', async ({ page, request }) => {
  const user = await createUser(request, 'Cy Sheets');
  const bff = await standInSheets(page);
  await login(page, user);
  await openBook(page, user, bff, false);
  await typeInCell(page, false);
  await clickSignOut(page);
  await expect(question(page)).toContainText('A document you edited hasn’t finished saving. Sign out anyway? Those changes may be lost.');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(sheets(page).getByTestId('workbook-grid')).toBeVisible();
  expect([await counted(page, 'closed'), bff.conns[0]!.closedByPage]).toEqual([0, false]);
});

// The Sheets team's check for a sign-out without a network (sheets-web 0.1.16): after dispose() the module sends
// nothing more and has called close() on the workbook's socket. So behind the login screen that socket must be closing
// or closed (readyState 2 or 3) with one close() call that found it open; still open (1) would mean dispose() never
// ran and edits would keep being sent. What the browser was handed before that may still arrive when the network
// returns: nothing here claims it is gone.
test('signing out without a network: the workbook is closed (dispose) before the login screen, and stays closed when the network returns', async ({ page, request, context }) => {
  test.setTimeout(90_000);
  const user = await createUser(request, 'Off Sheets');
  const bff = await standInSheets(page);
  await login(page, user);
  await openBook(page, user, bff);
  await mark(page);
  const sockets = () =>
    page.evaluate(() => ((window as unknown as { __e2eClosed?: { ws: WebSocket; from: number }[] }).__e2eClosed ?? []).map((c) => ({ from: c.from, now: c.ws.readyState })));
  expect(await sockets()).toEqual([]); // open and in use

  await context.setOffline(true);
  await clickSignOut(page);
  // The order stays: the module is asked, the person is asked, then unmount, dispose, sign out.
  await expect(question(page)).toContainText('A document you edited hasn’t finished saving. Sign out anyway? Those changes may be lost.');
  expect(await sockets()).toEqual([]); // nothing is closed before the answer
  await question(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByLabel('Email')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.suite-module')).toHaveCount(0);

  // Behind the login screen, still the same page (it waits for the network before it loads afresh).
  expect(await marked(page)).toBe(true);
  const closed = await sockets();
  expect(closed).toHaveLength(1);
  expect(closed[0]!.from).toBe(1); // close() found it open: dispose() closed it, not a dropped line
  expect([2, 3]).toContain(closed[0]!.now); // CLOSING or CLOSED, never OPEN
  expect(await counted(page, 'closed')).toBe(1);

  // The network returns: a fresh page on the login screen, and nothing of the workbook connects again.
  const before = bff.calls.length;
  await context.setOffline(false);
  await expect.poll(() => marked(page).catch(() => true), { timeout: 15_000 }).toBe(false);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.waitForTimeout(8_000); // longer than the provider's first reconnects
  expect(bff.calls.slice(before).filter((c) => c.startsWith('WS '))).toEqual([]);
  expect(await counted(page, 'closed')).toBe(1);
});
