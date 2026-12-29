// Documents with changes the server has not confirmed (@suite-app/docs-web keeps such a document syncing after it is
// closed, and makes the browser ask before the page is left) and the end of a session (src/lib/freshPage.ts): Sign out
// asks in the app, the page is then loaded afresh, and nothing of the document is left for the next account in the tab.
// The Docs BFF (/x/docs/*) is a stand-in (see 83-docs-module-scroll.spec.ts). Its socket sends what a sync 0.5.11 server
// sends first (write access, an empty document) and then never confirms anything; docs-web 0.1.22 lets nobody type
// before that has arrived.
import { test, expect, type Page, type WebSocketRoute } from '@playwright/test';
import { PASSWORD, createUser, type TestUser } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e02';
const DOC = '5a0e1c2d-3b4f-4a6e-8c9d-1e2f3a4b5c6d';
const doc = { id: DOC, workspaceId: ORG, title: 'Long document', createdBy: 'e2e', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', access: 'manage', restricted: false };

const conns: { ws: WebSocketRoute; frames: number; closedByPage: boolean }[] = [];
/** What the stand-in sync server does with a new connection: answer after this many ms, or never (null). */
let answerAfter: number | null = 0;
// @suite/sync frames: ACCESS write; SYNC step 1 with an empty state vector; SYNC step 2 with an empty update.
const FIRST_FRAMES = [[6, 2], [0, 0, 1, 0], [0, 1, 2, 0, 0]];

async function standInDocs(page: Page) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:docs'] } });
  });
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
  await page.route('**/x/docs/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const api = `/x/docs/api/workspaces/${ORG}`;
    const body =
      path === '/x/docs/api/session'
        ? { user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant: { id: ORG, name: 'Personal' }, role: 'owner', active: true, workspaces: [{ id: ORG, name: 'Personal' }], app: { id: 'suite_docs', name: 'Docs' } }
        : path === `${api}/capabilities`
          ? { importFormats: [], exportFormats: ['pdf'] }
          : path === `${api}/documents`
            ? { documents: [doc] }
            : path === `${api}/documents/${DOC}`
              ? doc
              : path === `${api}/documents/${DOC}/comments`
                ? { threads: [] }
                : null;
    await route.fulfill(body ? { json: body } : { status: 404, json: { error: 'not_found' } });
  });
  await page.routeWebSocket(/\/x\/docs\/ws\//, (ws) => {
    const c = { ws, frames: 0, closedByPage: false }; // nothing the editor sends is ever confirmed
    const delay = answerAfter;
    if (delay !== null) setTimeout(() => { try { for (const f of FIRST_FRAMES) ws.send(Buffer.from(f)); } catch { /* closed meanwhile */ } }, delay);
    ws.onClose(() => void (c.closedByPage = true));
    conns.push(c);
    ws.onMessage(() => void c.frames++);
  });
}

async function login(page: Page, user: TestUser) {
  await page.getByLabel('Email').fill(user.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/w\//);
}

const clickSignOut = async (page: Page) => {
  await page.getByRole('button', { name: 'Account and settings' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
};

test.beforeEach(() => {
  conns.length = 0;
  answerAfter = 0;
});

const editable = (page: Page) => page.locator('.suite-module .ProseMirror[contenteditable="true"]');

test('unconfirmed document edits: sign-out asks, reloads, and the next account gets a clean page', async ({ page, request }) => {
  test.setTimeout(90_000);
  const browserAsked: string[] = [];
  page.on('dialog', (d) => {
    browserAsked.push(d.type());
    void d.dismiss(); // "stay on this page"
  });
  const ada = await createUser(request, 'Ada Docs');
  const ben = await createUser(request, 'Ben Docs');
  await standInDocs(page);
  answerAfter = 2_500; // a slow connection: the document arrives late
  await page.goto('/login');
  await login(page, ada);
  await page.goto(`/w/${ada.wsId}/docs`);
  await page.locator('.suite-module').getByText('Long document').first().click();
  await expect.poll(() => conns.length).toBeGreaterThan(0);
  // Until the document has arrived nobody can type (docs-web 0.1.22); then the editor opens for writing.
  await expect(page.locator('.suite-module .ProseMirror').first()).toBeVisible();
  await expect(editable(page)).toHaveCount(0);
  const editor = editable(page).first();
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type('words the server never confirms');

  // Leaving the page by hand: the browser asks, and "stay" keeps the page and the text.
  await page.evaluate(() => setTimeout(() => location.reload(), 0));
  await expect.poll(() => browserAsked).toEqual(['beforeunload']);
  await expect(editor).toContainText('words the server never confirms');

  // Inside the app there is no question: close the document and go to Notes.
  await page.goBack();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
  expect(browserAsked).toHaveLength(1);

  // Sign out: the app asks. Cancel changes nothing.
  await clickSignOut(page);
  const dialog = page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/w\//);
  await page.evaluate(() => void ((window as unknown as { __old?: number }).__old = 1));

  await clickSignOut(page);
  expect(conns.some((c) => c.closedByPage)).toBe(false); // the closed document is still syncing
  // The page reports each socket it closes itself, before it goes: dispose() of the real docs-web.
  await page.evaluate(() => {
    const real = WebSocket.prototype.close;
    WebSocket.prototype.close = function (...args: [number?, string?]) {
      sessionStorage.setItem('e2e.closed', String(Number(sessionStorage.getItem('e2e.closed') ?? 0) + 1));
      return real.apply(this, args);
    };
  });
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  // The address changes a moment before the page is loaded afresh: ask again if the old page went away meanwhile.
  await expect.poll(() => page.evaluate(() => (window as unknown as { __old?: number }).__old ?? null).catch(() => 'gone')).toBeNull(); // a fresh page
  expect(await page.evaluate(() => Number(sessionStorage.getItem('e2e.closed') ?? 0))).toBeGreaterThan(0);
  expect(browserAsked).toHaveLength(1); // the browser did not ask again

  // The next account in the same tab: the old document is not there to reconnect.
  const before = conns.length;
  await login(page, ben);
  for (const c of conns) await c.ws.close({ code: 1006 }).catch(() => {});
  await page.waitForTimeout(12_000); // longer than the editor's reconnect and save timers
  expect(conns.length).toBe(before);
});

test('a document that never loads: nobody can type, and sign-out has nothing to ask', async ({ page, request }) => {
  test.setTimeout(60_000);
  const browserAsked: string[] = [];
  page.on('dialog', (d) => {
    browserAsked.push(d.type());
    void d.dismiss();
  });
  const ada = await createUser(request, 'Ada Offline');
  await standInDocs(page);
  answerAfter = null; // opened while the server cannot be reached
  await page.goto('/login');
  await login(page, ada);
  await page.goto(`/w/${ada.wsId}/docs`);
  await page.locator('.suite-module').getByText('Long document').first().click();
  await expect.poll(() => conns.length).toBeGreaterThan(0);
  await expect(page.locator('.suite-module').getByText('This document has not loaded yet')).toBeVisible();
  await expect(editable(page)).toHaveCount(0);
  await expect(page.locator('.suite-module .ProseMirror[contenteditable="false"]')).toHaveCount(1); // shown, read-only

  // Someone who starts typing before the document is there: the letters are not Notivelo's shortcuts here ("N" would
  // make a new Notes page and leave the document, "Q" a new task, "G T" go to Today, "?" open the shortcut list).
  const here = page.url();
  await page.locator('.suite-module .ProseMirror').first().click({ force: true });
  await page.keyboard.type('nq?gt a note');
  await page.waitForTimeout(500);
  expect(page.url()).toBe(here);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Combinations meant for everywhere still work, and Escape closes what they open.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByPlaceholder(/Search/).first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByPlaceholder(/Search/)).toHaveCount(0);
  expect(page.url()).toBe(here);

  // Still connecting, nothing typed: hasUnstoredWork() is false, so Sign out goes straight through.
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(browserAsked).toEqual([]);
});

test('offline after the document has loaded: typing still works and sign-out asks about it', async ({ page, request }) => {
  test.setTimeout(60_000);
  page.on('dialog', (d) => void d.dismiss());
  const ada = await createUser(request, 'Ada Dropped');
  await standInDocs(page);
  await page.goto('/login');
  await login(page, ada);
  await page.goto(`/w/${ada.wsId}/docs`);
  await page.locator('.suite-module').getByText('Long document').first().click();
  const editor = editable(page).first();
  await expect(editor).toBeVisible();
  await expect.poll(() => conns.length).toBeGreaterThan(0);

  // The connection drops and does not come back. Nothing was typed before, so all unstored work is from offline.
  answerAfter = null;
  for (const c of [...conns]) await c.ws.close({ code: 1006 }).catch(() => {});
  await editor.click();
  await page.keyboard.type('typed while offline');
  await expect(editor).toContainText('typed while offline');
  await expect(editable(page)).toHaveCount(1); // still an editor one can type in

  await page.goBack();
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
  await clickSignOut(page);
  const dialog = page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/w\//);
});
