// The module sign-out contract (src/modules/lifecycle.ts; `ModuleLifecycle` in @suite/contracts 0.3.0) with the real
// @suite-app/files-web 0.7.0 package: its uploads keep running after Files is left, so the host asks through
// hasUnstoredWork() before it signs out, and calls dispose() before the session ends.
// The Files BFF (/x/files/*) is a stand-in in the browser (page.route): an empty drive whose upload request never
// answers (or fails). Sign-in is the e2e server's own password login. See 89-docs-unsaved-signout.spec.ts for Docs.
import { test, expect, type Page, type Request, type Route } from '@playwright/test';
import { PASSWORD, createUser, api, type TestUser } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e03';
const UPLOAD = '/x/files/api/v1/files';

interface Bff {
  /** Upload requests the module sent, in order. */
  uploads: Request[];
  /** Every request to the stand-in: "METHOD path". */
  calls: string[];
}

/** The capability, a core org on every workspace, and a Files BFF with an empty drive. `upload`: what a POST of a file gets. */
async function standInFiles(page: Page, upload: 'never answers' | 'fails'): Promise<Bff> {
  const bff: Bff = { uploads: [], calls: [] };
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:files'] } });
  });
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
  const session = { user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant: { id: ORG, name: 'Personal', coreOrgId: ORG }, role: 'owner', active: true, workspaces: [{ id: ORG, name: 'Personal', coreOrgId: ORG }] };
  await page.route('**/x/files/**', async (route: Route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    bff.calls.push(`${req.method()} ${path}`);
    if (path === UPLOAD && req.method() === 'POST') {
      bff.uploads.push(req);
      if (upload === 'fails') return route.fulfill({ status: 500, json: { error: 'storage_unavailable' } });
      return; // never answered: the upload stays "uploading" until the page aborts it
    }
    if (path === '/x/files/auth/session') return route.fulfill({ json: { csrfToken: 'csrf-from-bff' } });
    if (path === '/x/files/api/session' || path === '/x/files/api/session/workspace') return route.fulfill({ json: session });
    if (path === '/x/files/api/v1/drive') return route.fulfill({ json: { workspace_id: ORG, level: 'manager', quota: { limit: 1e12, used: 0 }, limits: { simple_upload_max_bytes: 1e9 } } });
    if (req.method() === 'GET') return route.fulfill({ json: { path: [], items: [], level: 'manager', next_cursor: null, members: [], canManage: true } });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
  // Uploads the page itself aborted, counted in the page and kept over a reload (a request cut off by a page load
  // tells nothing: the abort has to come from the module, before the page goes).
  await page.addInitScript((upload) => {
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && new URL(url, location.href).pathname === upload)
        init.signal?.addEventListener('abort', () => sessionStorage.setItem('e2e.aborted', String(Number(sessionStorage.getItem('e2e.aborted') ?? 0) + 1)));
      return real(input, init);
    };
  }, UPLOAD);
  return bff;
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
const views = (page: Page, name: string) => page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name, exact: true });
const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { __old?: number }).__old = 1));
/** How many uploads the page has aborted itself (see standInFiles). */
const aborted = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('e2e.aborted') ?? 0));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { __old?: number }).__old === 1);
/** What the browser asked ("Leave site?"); every question is answered "stay". */
function browserQuestions(page: Page): string[] {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss();
  });
  return asked;
}
/** Start an upload in Files (the module's own file input) and leave it running. */
async function startUpload(page: Page, user: TestUser, bff: Bff, name = 'report.txt') {
  await page.goto(`/w/${user.wsId}/files`);
  const files = page.locator('.suite-module[data-module="files"]').first();
  await expect(files).toBeVisible();
  await files.locator('input[type="file"]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('words that never arrive') });
  await expect.poll(() => bff.uploads.length).toBe(1);
  await expect(page.getByRole('region', { name: 'Uploads' })).toContainText(name);
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('an upload still running after Files is left: no question inside the app, the browser asks on reload, sign-out asks, then aborts it and starts afresh', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const ada = await createUser(request, 'Ada Uploads');
  const ben = await createUser(request, 'Ben Uploads');
  const second = await api<{ id: string }>(request, 'POST', '/workspaces', ada.token, { name: 'Second place' });
  const bff = await standInFiles(page, 'never answers');
  await page.goto('/login');
  await login(page, ada);
  await startUpload(page, ada, bff);

  // Leaving Files for Notes and Tasks: no question from anyone, and the upload goes on.
  await views(page, 'Notes').click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
  await views(page, 'Tasks').click();
  await expect(page).toHaveURL(/\/tasks/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([asked, await aborted(page)]).toEqual([[], 0]);

  // An address typed for another workspace is a page load: the browser asks, and "stay" keeps the page and the upload.
  await mark(page);
  await page.goto(`/w/${second.id}/notes`, { waitUntil: 'commit' }).catch(() => {});
  await expect.poll(() => asked).toEqual(['beforeunload']);
  expect(await marked(page)).toBe(true);
  expect(await aborted(page)).toBe(0);
  asked.length = 0;

  // Reloading by hand with Files not on the page: the browser asks (the module's own listener); "stay" keeps it all.
  await page.evaluate(() => setTimeout(() => location.reload(), 0));
  await expect.poll(() => asked).toEqual(['beforeunload']);
  expect([await marked(page), await aborted(page)]).toEqual([true, 0]);

  // Sign out: the app asks, in its own words. Cancel changes nothing.
  await clickSignOut(page);
  const dialog = page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });
  await expect(dialog).toContainText('Something you changed or uploaded hasn’t finished saving. Sign out anyway? It will be lost.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(/\/tasks/);
  expect([await marked(page), await aborted(page)]).toEqual([true, 0]);
  // ...and Files is still usable: the upload is where it was.
  await page.goBack().catch(() => {});
  await views(page, 'Files').click();
  await expect(page.getByRole('region', { name: 'Uploads' })).toContainText('report.txt');
  await views(page, 'Notes').click();

  // Sign out for real: the upload is aborted (dispose), then the page is loaded afresh. The browser is not asked again.
  await clickSignOut(page);
  await dialog.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  expect(await marked(page)).toBe(false);
  expect(await aborted(page)).toBe(1);
  expect(asked).toHaveLength(1);

  // The next account in the same tab: nothing of the old account's Files is running or asking.
  const before = bff.calls.length;
  const loads: string[] = [];
  page.on('framenavigated', (f) => void (f === page.mainFrame() && loads.push(new URL(f.url()).pathname)));
  await login(page, ben);
  await page.waitForTimeout(3_000);
  expect(bff.calls.slice(before)).toEqual([]);
  expect(loads.length, `the page settles: ${loads.join(' ')}`).toBeLessThan(6);
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('a failed upload, Files left: sign-out asks until the upload is dismissed', async ({ page, request }) => {
  test.setTimeout(60_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Fay Failed');
  const bff = await standInFiles(page, 'fails');
  await page.goto('/login');
  await login(page, user);
  await page.goto(`/w/${user.wsId}/files`);
  const files = page.locator('.suite-module[data-module="files"]').first();
  await files.locator('input[type="file"]').first().setInputFiles({ name: 'lost.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
  await expect(page.getByRole('button', { name: 'Retry lost.txt' })).toBeVisible();
  await views(page, 'Notes').click();
  await expect(page.locator('.suite-module')).toHaveCount(0);

  await clickSignOut(page);
  const dialog = page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Dismissed in Files: nothing is left to lose, and sign-out goes straight through.
  await views(page, 'Files').click();
  await page.getByRole('button', { name: 'Dismiss lost.txt' }).click();
  await views(page, 'Notes').click();
  await clickSignOut(page);
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(asked).toEqual([]);
  expect(bff.uploads.length).toBeGreaterThan(0);
});

test('a session the server ended while an upload runs: no question, the upload is aborted, the page starts afresh', async ({ page, request }) => {
  test.setTimeout(60_000);
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Lou Uploads');
  const bff = await standInFiles(page, 'never answers');
  await page.goto('/login');
  await login(page, user);
  await startUpload(page, user, bff);
  await views(page, 'Notes').click();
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
  expect(asked).toEqual([]);
  expect(await aborted(page)).toBe(1);
});
