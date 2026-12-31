// The module sign-out contract (src/modules/lifecycle.ts; `ModuleLifecycle` in @suite/contracts 0.3.0) with the real
// @suite-app/slides-web 0.1.13 package: a deck closed with changes the server has not confirmed stays connected, and
// text typed but not sent is kept, so the host asks through hasUnstoredWork() before it signs out or reloads for a new version, and calls dispose() before
// the session ends.
// The Slides BFF (/x/slides/*) is a stand-in in the browser (page.route, routeWebSocket). Its socket sends what a sync
// 0.5.11 server sends first (write access, an empty deck) and then never confirms anything: the title slide the editor
// gives a new deck is the unconfirmed change. The tests of unsent text ask for `confirms`, a server that stores and
// confirms what it gets, so that the typed text is all there is to lose. Sign-in is the e2e server's own password login. Generated data only.
// See 89-docs-unsaved-signout.spec.ts for Docs and 90-module-lifecycle.spec.ts for Files.
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { PASSWORD, createUser, api, type TestUser } from './helpers.ts';

const ORG_A = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e04';
const ORG_B = '5d0c1a52-7c1e-4e0b-8a7e-6b1f0e2d4c12';
const DECK = '7c1e2d3f-4a5b-4c6d-8e9f-0a1b2c3d4e5f';
const deck = { id: DECK, workspaceId: ORG_A, title: 'Quarter review', createdBy: 'e2e', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', role: 'owner' };
// @suite/sync frames: ACCESS write; SYNC step 1 with an empty state vector; SYNC step 2 with an empty update.
const FIRST_FRAMES = [[6, 2], [0, 0, 1, 0], [0, 1, 2, 0, 0]];

interface Bff {
  /** Every request to the stand-in: "METHOD path" (without the /x/slides prefix). */
  calls: string[];
  conns: { ws: WebSocketRoute; closedByPage: boolean }[];
  /** What became of the deck: the sockets of a deck that is not live are closed (1008) and its address says why. */
  deck: 'live' | 'trashed' | 'unshared';
  /** The workspace of the Slides session (the module switches it to the host's). */
  tenant: string;
  /** No line: every request to the stand-in fails unanswered and every new socket drops. */
  offline: boolean;
  /** Store what the editor sends, send it to later connections, and answer SAVE with SAVED. */
  confirms: boolean;
  /** Sockets stay open, but what comes in on them is neither stored nor confirmed. */
  deaf: boolean;
  /** The sync updates stored while `confirms`. */
  stored: Buffer[];
  /** Whose session the Slides BFF says the browser's cookie is now. */
  who: string;
  /** Whose session it was when each of `stored` came in: the name a real server would store it under. */
  storedAs: string[];
  /** The Slides session has ended: every request is answered 401. */
  expired: boolean;
  /** Close every open socket the way a server does when the deck goes away, or the line drops (1006). */
  closeAll(code: number): Promise<void>;
}

/** The capability, a core org on every workspace (`second` gets ORG_B, the rest ORG_A), and a Slides BFF with one deck. */
async function standInSlides(page: Page, second?: string): Promise<Bff> {
  const places = [
    { id: ORG_A, name: 'Personal' },
    { id: ORG_B, name: 'Second place' },
  ];
  const bff: Bff = {
    calls: [],
    conns: [],
    deck: 'live',
    tenant: ORG_A,
    offline: false,
    confirms: false,
    stored: [],
    deaf: false,
    who: 'e2e',
    storedAs: [],
    expired: false,
    closeAll: async (code) => {
      for (const c of [...bff.conns]) await c.ws.close({ code }).catch(() => {});
    },
  };
  const session = () => ({ user: { id: bff.who, name: bff.who, email: `${bff.who}@example.invalid` }, tenant: places.find((p) => p.id === bff.tenant), role: 'owner', active: true, workspaces: places, app: { id: 'suite_slides', name: 'Slides' } });
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:slides'] } }).catch(() => {});
  });
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as { id: string }[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: w.id === second ? ORG_B : ORG_A, kind: 'personal' })) }).catch(() => {});
  });
  await page.route('**/x/slides/**', async (route) => {
    const req = route.request();
    if (bff.offline) return route.abort('internetdisconnected').catch(() => {});
    const path = new URL(req.url()).pathname.slice('/x/slides'.length);
    bff.calls.push(`${req.method()} ${path}`);
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body }).catch(() => {});
    if (bff.expired) return json({ error: 'unauthorized' }, 401);
    if (path === '/auth/session') return json({ csrfToken: `csrf-of-${bff.who}`, user: { id: bff.who } });
    if (path === '/api/session') return json(session());
    if (path === '/api/session/workspace') {
      const want = (req.postDataJSON() as { workspaceId?: string } | null)?.workspaceId;
      if (places.some((p) => p.id === want)) bff.tenant = want!;
      return json(session());
    }
    const ws = /^\/api\/workspaces\/([^/]+)(\/.*)?$/.exec(path);
    if (!ws || req.method() !== 'GET') return json({ error: 'not_found' }, 404);
    if (ws[1] !== bff.tenant) return json({ error: 'forbidden' }, 403);
    const rest = ws[2] ?? '';
    const here = ws[1] === ORG_A && bff.deck === 'live';
    if (rest === '/documents') return json({ documents: here ? [deck] : [] });
    if (rest === '/trash') return json({ documents: [], retentionDays: 30 });
    if (rest === '/members') return json({ members: [], canManage: true });
    if (rest === `/documents/${DECK}` && ws[1] === ORG_A) return bff.deck === 'live' ? json(deck) : bff.deck === 'trashed' ? json({ error: 'in_trash' }, 410) : json({ error: 'forbidden' }, 403);
    if (rest === `/documents/${DECK}/access` && bff.confirms) return json({ role: 'owner' }); // shows the "Save version" field
    if (rest === `/documents/${DECK}/comments`) return json({ comments: [], canComment: true });
    if (rest === `/documents/${DECK}/snapshots`) return json({ snapshots: [] });
    return json({ error: 'not_found' }, 404);
  });
  await page.routeWebSocket(/\/x\/slides\/ws\//, (ws) => {
    const c = { ws, closedByPage: false };
    bff.conns.push(c);
    const opener = bff.who; // a real server takes the user of a socket from its handshake
    bff.calls.push(`WS ${new URL(ws.url()).pathname.slice('/x/slides'.length)}`);
    ws.onClose(() => void (c.closedByPage = true));
    // Unless `confirms`, nothing the editor sends is ever confirmed. Frame: type, then for SYNC (0) its step, then payload.
    ws.onMessage((m) => {
      if (!bff.confirms || typeof m === 'string') return;
      if (bff.offline || bff.deaf) return;
      if (m[0] === 0 && (m[1] === 1 || m[1] === 2)) {
        bff.stored.push(Buffer.from([0, 2, ...m.subarray(2)]));
        bff.storedAs.push(opener);
      } else if (m[0] === 2) ws.send(Buffer.from([3, ...m.subarray(1)])); // SAVE -> SAVED, same request id
    });
    if (bff.offline) return void ws.close().catch(() => {});
    if (bff.deck !== 'live') return void ws.close({ code: 1008 }).catch(() => {});
    try {
      // What was stored goes before the SYNC step 2 that tells the editor it has the whole deck.
      for (const f of [...FIRST_FRAMES.slice(0, -1).map((x) => Buffer.from(x)), ...bff.stored, Buffer.from(FIRST_FRAMES.at(-1)!)]) ws.send(f);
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
      if (this.url.includes('/x/slides/ws/')) bump('e2e.closed');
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
const slides = (page: Page) => page.locator('.suite-module[data-module="slides"]').first();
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

/** Open the deck: the editor gives the empty deck its title slide, which the stand-in server never confirms. */
async function openDeck(page: Page, user: TestUser, bff: Bff) {
  await page.goto(`/w/${user.wsId}/slides`);
  await slides(page).getByText('Quarter review').first().click();
  await expect(slides(page).getByText('Presentation title').first()).toBeVisible();
  await expect(slides(page).getByText('Saving…')).toBeVisible();
  expect(bff.conns).toHaveLength(1);
}
/** Leave Slides for Notes: the deck's editor is gone, its replica stays connected. */
async function toNotes(page: Page) {
  await views(page, 'Notes').click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
}

test('unconfirmed deck changes: sign-out asks what the module itself says, Cancel keeps everything, then it closes the deck and the next account gets a clean page', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const ada = await createUser(request, 'Ada Slides');
  const ben = await createUser(request, 'Ben Slides');
  const bff = await standInSlides(page);
  await login(page, ada);
  await openDeck(page, ada, bff);

  // With the editor open: the app asks; Cancel leaves the editor as it was.
  await clickSignOut(page);
  await expect(question(page)).toContainText('A document you edited hasn’t finished saving. Sign out anyway? Those changes will be lost.');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(slides(page).getByText('Presentation title').first()).toBeVisible();

  // Inside the app nobody asks: on to Notes, and the deck is still connected.
  await toNotes(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([asked, await counted(page, 'closed'), bff.conns[0]!.closedByPage]).toEqual([[], 0, false]);

  // Reloading by hand with Slides not on the page: the browser asks (the module's own listener); "stay" keeps it all.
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

  // Sign out for real: dispose() closes the deck's socket before the page goes; the browser is not asked again.
  await clickSignOut(page);
  await question(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => marked(page).catch(() => true)).toBe(false); // a fresh page
  expect([await counted(page, 'closed'), asked]).toEqual([1, ['beforeunload']]);

  // The next account in the same tab: nothing of the deck is there to reconnect or to ask about.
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

test('a session the server ended while a closed deck is unconfirmed: no question, the deck is closed, the page starts afresh', async ({ page, request }) => {
  test.setTimeout(60_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Lou Slides');
  const bff = await standInSlides(page);
  await login(page, user);
  await openDeck(page, user, bff);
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

test('new version with a closed deck unconfirmed: Reload asks; Cancel changes nothing; then the deck is closed and the page is loaded again', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Una Slides');
  const bff = await standInSlides(page);
  await newVersionWaiting(page);
  await login(page, user);
  await openDeck(page, user, bff);
  await toNotes(page);
  await mark(page);
  const reload = page.getByRole('button', { name: 'Reload', exact: true });
  const sentToWorker = () => page.evaluate(() => sessionStorage.getItem('e2e.sw') ?? '');

  await expect(page.getByText('A new version is available')).toBeVisible();
  const sent = await counted(page, 'beforeunload'); // the page loads so far
  await reload.click();
  await expect(question(page)).toContainText('Something you changed or uploaded hasn’t finished saving. Reload anyway? It will be lost.');
  expect(await counted(page, 'beforeunload')).toBe(sent); // the module answered; the host's own check sent no event
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(4_500); // longer than the take-over limit and the close-down limit
  expect([await marked(page), await counted(page, 'closed'), await sentToWorker(), asked]).toEqual([true, 0, '', []]);
  // Still usable: the deck opens again with what it held.
  await views(page, 'Slides').click();
  await slides(page).getByText('Quarter review').first().click();
  await expect(slides(page).getByText('Presentation title').first()).toBeVisible();
  await toNotes(page);
  const closed = await counted(page, 'closed'); // reopening the deck moved it to a new connection

  await reload.click();
  await question(page).getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => marked(page).catch(() => true), { timeout: 10_000 }).toBe(false);
  await expect(page).toHaveURL(/\/w\//); // still signed in
  expect([(await counted(page, 'closed')) - closed, await sentToWorker(), asked]).toEqual([1, 'skipWaiting;', []]);
});

for (const gone of ['trashed', 'unshared'] as const) {
  test(`a closed deck that was ${gone} with changes it can never store: sign-out asks each time it is tried, and "Sign out" goes through at once`, async ({ page, request }) => {
    test.setTimeout(90_000);
    const asked = browserQuestions(page);
    const user = await createUser(request, 'Tess Slides');
    const bff = await standInSlides(page);
    await login(page, user);
    await openDeck(page, user, bff);
    // Someone else moves the deck to the trash, or takes this person's access away: the server closes its sockets.
    bff.deck = gone;
    await bff.closeAll(1008);
    await expect.poll(() => bff.calls.filter((c) => c === `GET /api/workspaces/${ORG_A}/documents/${DECK}`).length, { timeout: 30_000 }).toBeGreaterThan(1);
    await toNotes(page);
    await page.waitForTimeout(3_000); // nothing settles it: the changes stay "unstored" for as long as the page lives
    await mark(page);

    // Cancel: still signed in, and the same question comes again on the next try (it is true, not a loop).
    for (let i = 0; i < 2; i++) {
      await clickSignOut(page);
      await expect(question(page)).toBeVisible();
      await question(page).getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      expect(await marked(page)).toBe(true);
    }
    // "Sign out": one answer is enough. The session ends, the page is loaded afresh, nobody asks again.
    await clickSignOut(page);
    await question(page).getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/, { timeout: 10_000 });
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect.poll(() => marked(page).catch(() => true)).toBe(false);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(asked).toEqual([]);

    // The same person again on the fresh page: nothing is left of it, so sign-out has nothing to ask.
    await page.getByLabel('Email').fill(user.email);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page).toHaveURL(/\/w\//);
    await clickSignOut(page);
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(asked).toEqual([]);
  });
}

test('module switch and workspace switch inside the app with an unconfirmed deck: nobody asks, the deck stays connected; once its line drops in the other workspace it waits until the first one is back', async ({ page, request }) => {
  test.setTimeout(150_000);
  const asked = browserQuestions(page);
  const ada = await createUser(request, 'Ada Moves');
  const second = await api<{ id: string }>(request, 'POST', '/workspaces', ada.token, { name: 'Second place' });
  const bff = await standInSlides(page, second.id);
  await login(page, ada);
  await openDeck(page, ada, bff);
  await mark(page);

  // Module switch (Slides -> Notes -> Slides): no question; the deck opens again with what it held, on a new connection.
  await toNotes(page);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([await counted(page, 'closed'), bff.conns[0]!.closedByPage]).toEqual([0, false]);
  await views(page, 'Slides').click();
  await slides(page).getByText('Quarter review').first().click(); // Slides shows its list again
  await expect(slides(page).getByText('Presentation title').first()).toBeVisible();
  await expect.poll(() => bff.conns.length).toBe(2);
  await expect(slides(page).getByText('Saving…')).toBeVisible();

  // Workspace switch with the editor open: the same navigation the switcher makes (a route change, no page load).
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `/w/${second.id}/slides`);
  await expect.poll(() => bff.tenant).toBe(ORG_B);
  await expect(slides(page).getByText('Quarter review')).toHaveCount(0); // the other workspace's (empty) list
  await page.waitForTimeout(1_500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([await marked(page), asked, bff.conns[1]!.closedByPage]).toEqual([true, [], false]); // still connected, still unconfirmed

  // The line drops while the person is in the second workspace: the deck does not connect under that session.
  const sockets = bff.conns.length;
  const sessionAsks = () => bff.calls.filter((c) => c === 'GET /api/session').length;
  const asksBefore = sessionAsks();
  await bff.closeAll(1006);
  await expect.poll(sessionAsks, { timeout: 40_000 }).toBeGreaterThan(asksBefore); // it asks whose session this is
  await page.waitForTimeout(3_000);
  expect(bff.conns.length).toBe(sockets);
  // Sign-out there still asks about it.
  await clickSignOut(page);
  await expect(question(page)).toBeVisible();
  await question(page).getByRole('button', { name: 'Cancel' }).click();

  // Back in the first workspace: the deck connects again by itself.
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `/w/${ada.wsId}/slides`);
  await expect.poll(() => bff.tenant).toBe(ORG_A);
  await expect.poll(() => bff.conns.length, { timeout: 60_000 }).toBeGreaterThan(sockets);
  expect([await marked(page), asked]).toEqual([true, []]);
});

// Slides 0.1.13 (ADR 0073): the copy a closed deck left in the tab opens without the server, also after the Slides
// module was left and mounted again, for as long as the page lives. `context.setOffline` is the browser's own offline;
// the Slides BFF is the stand-in, cut with `bff.offline`.
async function offlineWithKeptDeck(page: Page, user: TestUser, bff: Bff) {
  await login(page, user);
  await openDeck(page, user, bff);
  bff.offline = true;
  await page.context().setOffline(true);
  await bff.closeAll(1006);
  await toNotes(page);
  await views(page, 'Slides').click();
}

test('offline: a closed deck with unconfirmed changes opens again, also after leaving Slides', async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const user = await createUser(request, 'Oda Offline');
  const bff = await standInSlides(page);
  await offlineWithKeptDeck(page, user, bff);
  const title = slides(page).getByText('Presentation title').first();
  await expect(slides(page).getByText('These presentations have unsaved changes and open offline:')).toBeVisible();
  await slides(page).getByText('Quarter review').first().click();
  await expect(title).toBeVisible();

  bff.offline = false;
  await context.setOffline(false);
  await expect.poll(() => bff.conns.length, { timeout: 60_000 }).toBeGreaterThan(1);
  await expect(title).toBeVisible();
});

test('offline, then a session that has ended: Slides says so and waits for its "Sign in" button, which leads to the sign-in', async ({ page, context, request }) => {
  test.setTimeout(90_000);
  const user = await createUser(request, 'Ed Expired');
  const bff = await standInSlides(page);
  await offlineWithKeptDeck(page, user, bff);
  await expect(slides(page).getByText('These presentations have unsaved changes and open offline:')).toBeVisible();
  await mark(page);

  // The line is back and the session is over, for Slides and for the host. The host's events socket is a real one here
  // and was not touched by the offline emulation, so the host has not asked anything yet.
  await page.route('**/api/me', (r) => r.fulfill({ status: 401, contentType: 'application/json', body: '{"error":"expired"}' }));
  bff.expired = true;
  bff.offline = false;
  await context.setOffline(false);
  const signIn = slides(page).getByRole('button', { name: 'Sign in' });
  await expect(signIn).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(3_000);
  expect(await marked(page)).toBe(true); // nobody left the page by itself
  await signIn.click();
  await expect(page).toHaveURL(/\/login/, { timeout: 15_000 });
  await expect.poll(() => marked(page).catch(() => true)).toBe(false);
});

// The account changes in a second tab while the first holds speaker notes the server does not have. The sign-ins and
// sign-outs are the host's real ones (password login of the e2e server). Stand-ins: the Slides BFF, whose idea of the
// session user is `bff.who`, and its socket, which "stores" what it gets. Not proven here: the core sign-in of
// staging and production, the real BFF's cookie and CSRF checks, and the real sync server.
const NOTES = 'Typed before the account changed';
const notes = (page: Page) => slides(page).getByRole('textbox', { name: 'Speaker notes' });
const storedNotes = (bff: Bff) => Buffer.concat(bff.stored).includes(NOTES);

/**
 * A deck open in `page`, all saved; then notes are typed that only this tab has: with the Slides line cut, or with the
 * socket open and a server that has not stored them (`connected`).
 */
async function typeUnsent(page: Page, user: TestUser, connected = false) {
  const bff = await withConfirmingSlides(page, user);
  await slides(page).getByText('Quarter review').first().click();
  await expect(slides(page).getByText('All changes saved')).toBeVisible();
  if (connected) bff.deaf = true;
  else {
    bff.offline = true;
    await bff.closeAll(1006);
  }
  await notes(page).fill(NOTES);
  await page.waitForTimeout(500);
  expect(storedNotes(bff)).toBe(false);
  return bff;
}
async function signInHere(page: Page, user: TestUser) {
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/w\//);
}
async function signOutHere(page: Page) {
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
}
/** A second tab of the same browser, on the app as the signed-in user. */
async function secondTab(page: Page, user: TestUser) {
  const other = await page.context().newPage();
  await other.goto(`/w/${user.wsId}`);
  await expect(other.getByRole('button', { name: 'Account and settings' })).toBeVisible();
  return other;
}

test('unsent notes, the line comes back, no account change: they are saved (control for the two tests below)', async ({ page, request }) => {
  test.setTimeout(90_000);
  const ada = await createUser(request, 'Ada Control');
  const bff = await typeUnsent(page, ada);
  bff.offline = false;
  await expect.poll(() => storedNotes(bff), { timeout: 60_000 }).toBe(true);
  await expect(slides(page).getByText('All changes saved')).toBeVisible();
});

// What the notes' author loses by the host's own behaviour (unchanged by this pin): the first tab disposes its modules
// and reloads, and the package keeps unsent work in memory only.
for (const state of ['offline, line back after the other person signed in', 'offline, line back only after the first person is back', 'connected, not yet stored'] as const) {
  test(`unsaved notes (${state}) and a second tab signs out and in as someone else: the first tab starts over, nothing is stored as them, and the notes do not come back`, async ({ page, request }) => {
    test.setTimeout(150_000);
    const ada = await createUser(request, 'Ada Switch');
    const ben = await createUser(request, 'Ben Switch');
    const bff = await typeUnsent(page, ada, state === 'connected, not yet stored');
    const other = await secondTab(page, ada);
    await mark(page);

    await signOutHere(other); // asks nothing: the unsent notes are the other tab's
    await expect(page).toHaveURL(/\/login/);
    await expect.poll(() => marked(page).catch(() => true)).toBe(false); // the first tab started over, unasked
    bff.who = 'someone-else';
    bff.deaf = false;
    await signInHere(other, ben);
    const stored = bff.stored.length;
    if (state === 'offline, line back after the other person signed in') {
      bff.offline = false;
      await page.waitForTimeout(20_000);
      expect([bff.stored.length, storedNotes(bff)]).toEqual([stored, false]);
    }

    await signOutHere(other);
    bff.who = 'e2e';
    bff.offline = false;
    await page.goto('/login');
    await signInHere(page, ada);
    await page.goto(`/w/${ada.wsId}/slides`);
    await slides(page).getByText('Quarter review').first().click();
    await expect(slides(page).getByText('All changes saved')).toBeVisible();
    await page.waitForTimeout(10_000);
    await expect(notes(page)).toHaveValue('');
    expect(storedNotes(bff)).toBe(false);
    // Nothing on the device holds them either.
    expect(await page.evaluate(async (text) => {
      const kept = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage });
      return [kept.includes(text), (await indexedDB.databases()).map((d) => d.name)];
    }, NOTES)).toEqual([false, expect.not.arrayContaining([expect.stringMatching(/slides|deck/i)])]);
  });
}

test('unsaved notes, the whole browser offline when the second tab signs out: they do not come back', async ({ page, context, request }) => {
  test.setTimeout(150_000);
  const ada = await createUser(request, 'Ada Plane');
  // With the Slides socket still open, so that the page closing it can be seen.
  const bff = await typeUnsent(page, ada, true);
  const other = await secondTab(page, ada);
  await mark(page);
  await context.setOffline(true);
  await clickSignOut(other);
  // Offline, the first tab may start over at once or sign out where it stands and load again later. Either way it
  // closes its modules and leaves the deck now, and is a fresh page once the network is back.
  await expect.poll(() => bff.conns.at(-1)!.closedByPage).toBe(true);
  await expect(notes(page)).toHaveCount(0);
  await context.setOffline(false);
  bff.deaf = false;
  await expect.poll(() => marked(page).catch(() => true)).toBe(false);
  // Whatever the second tab's sign-out managed offline, the first person signs in (again) and opens the deck.
  await page.goto('/login');
  if (await page.getByLabel('Email').isVisible({ timeout: 5_000 }).catch(() => false)) await signInHere(page, ada);
  await page.goto(`/w/${ada.wsId}/slides`);
  await slides(page).getByText('Quarter review').first().click();
  await expect(slides(page).getByText('All changes saved')).toBeVisible();
  await page.waitForTimeout(10_000);
  await expect(notes(page)).toHaveValue('');
  expect(storedNotes(bff)).toBe(false);
});

// The package's own guard. To reach it in the host the first tab must not hear of the switch by any way: its `storage`
// listener is kept from running. Two ways to change the account in the second tab: the real "Sign out" and sign-in, and a
// swap that leaves the first account's session alive on the server (a removed cookie or token). With password sign-in,
// as here, both leave the deaf tab as it is. With the core's cookie session a "Sign out" also closes the first tab's
// events socket (server/events.ts), so only the swap is expected to keep the tab there: read in the code, not tested.
// By hand, in the first tab's DevTools console:
//   getEventListeners(window).storage.forEach((l) => window.removeEventListener('storage', l.listener, l.useCapture))
// Here: a listener registered before the app's, which stops the event once `deafen` has been called.
const canDeafen = (page: Page) =>
  page.addInitScript(() =>
    window.addEventListener('storage', (e) => {
      if ((window as unknown as { __deaf?: boolean }).__deaf) e.stopImmediatePropagation();
    }),
  );
const deafen = (page: Page) => page.evaluate(() => void ((window as unknown as { __deaf?: boolean }).__deaf = true));
/** The browser's sign-in changes to `user` while the previous account's session stays alive on the server. */
async function swapSignIn(other: Page, user: TestUser) {
  await other.goto('/api/health'); // the same origin without the app running
  await other.evaluate(() => localStorage.removeItem('noteapp.refreshToken'));
  await other.goto('/login');
  await signInHere(other, user);
}

for (const [how, change] of [
  ['signed out and in', async (other: Page, user: TestUser) => { await signOutHere(other); await signInHere(other, user); }],
  ['swapped without a sign-out', swapSignIn],
] as const) {
  test(`unsent notes, the first tab does not hear of the account change (${how}): Slides stores nothing as the other person, and saves when the first is back`, async ({ page, request }) => {
    test.setTimeout(150_000);
    const ada = await createUser(request, 'Ada Deaf');
    const ben = await createUser(request, 'Ben Deaf');
    await canDeafen(page);
    const bff = await typeUnsent(page, ada);
    await mark(page);
    await deafen(page);
    const other = await secondTab(page, ada);

    await change(other, ben);
    bff.who = 'someone-else';
    const asks = () => bff.calls.filter((c) => c === 'GET /api/session').length;
    const before = asks();
    const stored = bff.stored.length;
    bff.offline = false;
    await expect.poll(asks, { timeout: 60_000 }).toBeGreaterThan(before); // it asks whose session this is
    await page.waitForTimeout(10_000);
    expect([await marked(page), bff.stored.length, storedNotes(bff)]).toEqual([true, stored, false]);

    await change(other, ada);
    bff.who = 'e2e';
    await expect.poll(() => storedNotes(bff), { timeout: 60_000 }).toBe(true);
    expect([await marked(page), [...new Set(bff.storedAs)]]).toEqual([true, ['e2e']]);
  });
}

// Slides 0.1.12: text typed but not sent (a comment, a version name) is kept in the tab while its
// field is gone. Before, it went with the field on a move to another section, without a question.
const COMMENT = 'Ask Sam about the second slide';
const VERSION = 'Before the rehearsal';
const commentBox = (page: Page) => slides(page).getByRole('textbox', { name: 'Comment on this slide' });
const versionBox = (page: Page) => slides(page).getByRole('textbox', { name: 'Version name' });
const historyTab = (page: Page) => slides(page).getByRole('tab', { name: 'History' }).click();

/** Open the deck of a server that confirms, and its comments and history; nothing of the deck itself is left to save. */
async function openPanels(page: Page) {
  await slides(page).getByText('Quarter review').first().click();
  await expect(slides(page).getByText('Presentation title').first()).toBeVisible();
  await expect(slides(page).getByText('All changes saved')).toBeVisible();
  await slides(page).getByRole('button', { name: 'Comments', exact: true }).click();
}

/** A signed-in user on the deck list of a Slides whose server stores and confirms. */
async function withConfirmingSlides(page: Page, user: TestUser) {
  const bff = await standInSlides(page);
  bff.confirms = true;
  await login(page, user);
  await page.goto(`/w/${user.wsId}/slides`);
  return bff;
}

test('text typed and not sent is there again after a visit to another section', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Ines Unsent');
  const bff = await withConfirmingSlides(page, user);
  await mark(page);

  await openPanels(page);
  await commentBox(page).fill(COMMENT); // not posted
  await historyTab(page);
  await versionBox(page).fill(VERSION); // not saved

  await toNotes(page);
  await views(page, 'Slides').click();
  await openPanels(page);
  await expect.soft(commentBox(page)).toHaveValue(COMMENT);
  await historyTab(page);
  await expect.soft(versionBox(page)).toHaveValue(VERSION);

  // Nothing was sent on the way, and the app asked nothing: it was all in the same page.
  expect(bff.calls.filter((c) => !c.startsWith('GET ') && !c.startsWith('WS ') && !c.includes('/session'))).toEqual([]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([await marked(page), asked]).toEqual([true, []]);
});

for (const where of ['comment', 'version name'] as const) {
  test(`an unsent ${where} and Slides left: sign-out asks, Cancel keeps the text, "Sign out" drops it`, async ({ page, request }) => {
    test.setTimeout(90_000);
    const asked = browserQuestions(page);
    const user = await createUser(request, 'Iris Unsent');
    await withConfirmingSlides(page, user);
    await mark(page);
    const type = where === 'comment' ? commentBox : versionBox;
    const text = where === 'comment' ? COMMENT : VERSION;
    const open = async () => {
      await openPanels(page);
      if (where === 'version name') await historyTab(page);
    };

    await open();
    await type(page).fill(text);
    await toNotes(page);

    // The deck is stored: the question is about the typed text alone.
    await clickSignOut(page);
    await expect(question(page)).toBeVisible();
    await question(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(page).toHaveURL(/\/w\//);
    expect(await marked(page)).toBe(true);
    await views(page, 'Slides').click();
    await open();
    await expect(type(page)).toHaveValue(text);

    await toNotes(page);
    await clickSignOut(page);
    await question(page).getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByLabel('Email')).toBeVisible();
    await expect.poll(() => marked(page).catch(() => true)).toBe(false); // a fresh page
    expect(asked).toEqual([]);
  });
}
