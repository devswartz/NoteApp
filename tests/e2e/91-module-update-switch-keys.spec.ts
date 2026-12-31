// Suite modules and the host (from the review of #674): the new-version reload with module work, the workspace switch
// inside the app with an upload running, and the plain-key shortcut rule on all four module pages.
// Files' back end (/x/files/*) is a stand-in in the browser, shaped as the Files team describes their server:
// an upload tied to the old workspace carries on after a switch; other /api/v1 routes refuse a workspace id that is
// not the session's with 403 "forbidden". The service worker is a stand-in too (a waiting worker that records what
// it is sent), since a local server never has a second version waiting.
import { test, expect, type Page, type Request } from '@playwright/test';
import { PASSWORD, createUser, api, type TestUser } from './helpers.ts';

const ORG_A = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e03';
const ORG_B = '5d0c1a52-7c1e-4e0b-8a7e-6b1f0e2d4c11';
const UPLOAD = '/x/files/api/v1/files';
const MODULES = ['docs', 'sheets', 'slides', 'files'] as const;

interface Bff {
  uploads: Request[];
  calls: string[];
  /** Requests refused because they named a workspace that is not the session's. */
  refused: string[];
}

/** All four capabilities; `delayMs` holds /api/health back (the app does not know its modules until it answers). */
async function capabilities(page: Page, delayMs = 0) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), ...MODULES.map((m) => `module:${m}`)] } }).catch(() => {});
  });
}

/** A core org on every workspace: `second` gets ORG_B, the rest ORG_A. */
async function orgs(page: Page, second?: string) {
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as { id: string }[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: w.id === second ? ORG_B : ORG_A, kind: 'personal' })) });
  });
}

async function standInFiles(page: Page): Promise<Bff> {
  const bff: Bff = { uploads: [], calls: [], refused: [] };
  const places = [
    { id: ORG_A, name: 'Personal', coreOrgId: ORG_A },
    { id: ORG_B, name: 'Second place', coreOrgId: ORG_B },
  ];
  let tenant = places[0]!;
  const session = () => ({ user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant, role: 'owner', active: true, workspaces: places });
  await page.route('**/x/files/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const named = req.headers()['x-workspace-id'];
    bff.calls.push(`${req.method()} ${path}`);
    if (path === UPLOAD && req.method() === 'POST') {
      if (named && named !== tenant.id) return route.fulfill({ status: 403, json: { error: 'not_member', code: 'not_member' } });
      bff.uploads.push(req);
      return; // never answered: it carries on, also after a workspace switch
    }
    if (path === '/x/files/auth/session') return route.fulfill({ json: { csrfToken: 'csrf-from-bff' } });
    if (path === '/x/files/api/session') return route.fulfill({ json: session() });
    if (path === '/x/files/api/session/workspace') {
      const want = (req.postDataJSON() as { workspaceId?: string } | null)?.workspaceId;
      tenant = places.find((p) => p.id === want) ?? tenant;
      return route.fulfill({ json: session() });
    }
    if (path.startsWith('/x/files/api/v1/') && named && named !== tenant.id) {
      bff.refused.push(`${req.method()} ${path}`);
      return route.fulfill({ status: 403, json: { error: 'forbidden', code: 'forbidden' } });
    }
    if (path === '/x/files/api/v1/drive') return route.fulfill({ json: { workspace_id: tenant.id, level: 'manager', quota: { limit: 1e12, used: 0 }, limits: { simple_upload_max_bytes: 1e9 } } });
    if (req.method() === 'GET') return route.fulfill({ json: { path: [], items: [], level: 'manager', next_cursor: null, members: [], canManage: true } });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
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
const sentToWorker = (page: Page) => page.evaluate(() => sessionStorage.getItem('e2e.sw') ?? '');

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
const mark = (page: Page) => page.evaluate(() => void ((window as unknown as { __old?: number }).__old = 1));
const marked = (page: Page) => page.evaluate(() => (window as unknown as { __old?: number }).__old === 1);
const aborted = (page: Page) => page.evaluate(() => Number(sessionStorage.getItem('e2e.aborted') ?? 0));
function browserQuestions(page: Page): string[] {
  const asked: string[] = [];
  page.on('dialog', (d) => {
    asked.push(d.type());
    void d.dismiss();
  });
  return asked;
}
async function startUpload(page: Page, user: TestUser, bff: Bff, name = 'report.txt') {
  await page.goto(`/w/${user.wsId}/files`);
  const files = page.locator('.suite-module[data-module="files"]').first();
  await expect(files).toBeVisible();
  await files.locator('input[type="file"]').first().setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('words that never arrive') });
  await expect.poll(() => bff.uploads.length).toBe(1);
  await expect(page.getByRole('region', { name: 'Uploads' })).toContainText(name);
}
const reloadOffer = (page: Page) => page.getByRole('button', { name: 'Reload', exact: true });
const question = (page: Page) => page.getByRole('dialog', { name: 'Some changes aren’t saved yet' });

/**
 * What each module's page shows once its package has loaded and drawn it, with the stand-in back ends of this file
 * (Files: an empty folder; the others: their own "not available here" page, since /x/<id>/* answers 404).
 * The package's own key handlers are in place by then, so the keys pressed after it always meet the same page.
 */
const DRAWN: Record<(typeof MODULES)[number], string> = {
  docs: 'Workspace not available',
  sheets: 'Sheets is not available in this workspace',
  slides: 'This workspace is not available in Slides',
  files: 'This folder is empty',
};
const moduleDrawn = (page: Page, id: (typeof MODULES)[number]) =>
  expect(page.locator(`.suite-module[data-module="${id}"]`).getByText(DRAWN[id], { exact: true })).toBeVisible({ timeout: 15_000 });
/** The host's dialogs (Notivelo's own: keyboard shortcuts, search, quick add, …): every dialog outside the module's part of the page. */
const hostDialogs = (page: Page) =>
  page.getByRole('dialog').evaluateAll((all) => all.filter((d) => !d.closest('.suite-module')).map((d) => d.getAttribute('aria-label') ?? d.querySelector('h1,h2,h3')?.textContent ?? 'dialog'));

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('new version, an upload running with Files left: Reload asks; Cancel changes nothing; then it aborts the upload and loads the page again', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const ada = await createUser(request, 'Ada Updates');
  await capabilities(page);
  await orgs(page);
  const bff = await standInFiles(page);
  await newVersionWaiting(page);
  await login(page, ada);
  await startUpload(page, ada, bff);
  await views(page, 'Notes').click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
  await mark(page);

  await expect(page.getByText('A new version is available')).toBeVisible();
  await reloadOffer(page).click();
  await expect(question(page)).toContainText('Something you changed or uploaded hasn’t finished saving. Reload anyway? It will be lost.');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(4_500); // longer than the take-over limit and the close-down limit
  expect([await marked(page), await aborted(page), await sentToWorker(page), asked]).toEqual([true, 0, '', []]);
  // Still usable, and the offer is back.
  await views(page, 'Files').click();
  await expect(page.getByRole('region', { name: 'Uploads' })).toContainText('report.txt');
  await views(page, 'Notes').click();
  await expect(page.getByText('A new version is available')).toBeVisible();

  await reloadOffer(page).click();
  await question(page).getByRole('button', { name: 'Reload' }).click();
  await expect.poll(() => marked(page).catch(() => true), { timeout: 10_000 }).toBe(false);
  await expect(page).toHaveURL(/\/w\//); // still signed in
  expect([await aborted(page), await sentToWorker(page), asked]).toEqual([1, 'skipWaiting;', []]);
});

test('new version, no module ever opened: Reload tells the waiting version to take over, no question', async ({ page, request }) => {
  const asked = browserQuestions(page);
  const user = await createUser(request, 'Nan Updates');
  await capabilities(page);
  await orgs(page);
  await newVersionWaiting(page);
  await login(page, user);
  await mark(page);
  await reloadOffer(page).click();
  await expect.poll(() => sentToWorker(page)).toBe('skipWaiting;');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // As before the change: the page waits for the new version (here it never comes) and is not loaded again by the app.
  await page.waitForTimeout(4_000);
  expect([await marked(page), asked]).toEqual([true, []]);
});

for (const id of MODULES) {
  test(`new version, ${id} opened with nothing to lose: Reload asks nothing and the page is loaded again`, async ({ page, request }) => {
    const asked = browserQuestions(page);
    const user = await createUser(request, 'Ned Updates');
    await capabilities(page);
    await orgs(page);
    if (id === 'files') await standInFiles(page);
    else await page.route(`**/x/${id}/**`, (r) => r.fulfill({ status: 404, json: { error: 'not_found' } }));
    await newVersionWaiting(page);
    await login(page, user);
    await page.goto(`/w/${user.wsId}/${id}`);
    await expect(page.locator(`.suite-module[data-module="${id}"]`)).toBeVisible();
    await page.waitForTimeout(1_500); // the package has loaded
    await views(page, 'Notes').click();
    await mark(page);
    await reloadOffer(page).click();
    await expect.poll(() => marked(page).catch(() => true), { timeout: 10_000 }).toBe(false);
    await expect(page).toHaveURL(/\/w\//);
    expect([await sentToWorker(page), asked]).toEqual(['skipWaiting;', []]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
}

test('workspace switch inside the app with an upload running: no page load, no question, the upload carries on; sign-out still asks and aborts it', async ({ page, request }) => {
  test.setTimeout(90_000);
  const asked = browserQuestions(page);
  const ada = await createUser(request, 'Ada Switches');
  const second = await api<{ id: string }>(request, 'POST', '/workspaces', ada.token, { name: 'Second place' });
  await capabilities(page);
  await orgs(page, second.id);
  const bff = await standInFiles(page);
  await login(page, ada);
  await startUpload(page, ada, bff);
  await mark(page);

  // The same navigation the workspace switcher makes: a route change, no page load.
  await page.evaluate((to) => {
    history.pushState({}, '', to);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, `/w/${second.id}/files`);
  await expect(page).toHaveURL(new RegExp(`/w/${second.id}/files`));
  await expect.poll(() => bff.calls.filter((c) => c === 'POST /x/files/api/session/workspace').length).toBeGreaterThan(0);
  const uploads = page.getByRole('region', { name: 'Uploads' });
  await expect(uploads).toContainText('report.txt');
  await expect(uploads).toContainText('Another workspace');
  await page.waitForTimeout(1_500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect([await marked(page), await aborted(page), asked, bff.uploads.length]).toEqual([true, 0, [], 1]);
  expect(bff.refused, 'nothing asked the new session about the old workspace').toEqual([]);

  // On to Notes in the second workspace: the upload of the first is still work to lose.
  await views(page, 'Notes').click();
  await expect(page.locator('.suite-module')).toHaveCount(0);
  await clickSignOut(page);
  await expect(question(page)).toContainText('Something you changed or uploaded hasn’t finished saving. Sign out anyway? It will be lost.');
  await question(page).getByRole('button', { name: 'Cancel' }).click();
  expect([await marked(page), await aborted(page)]).toEqual([true, 0]);
  await clickSignOut(page);
  await question(page).getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByLabel('Email')).toBeVisible();
  expect([await marked(page), await aborted(page), asked]).toEqual([false, 1, []]);
});

for (const id of MODULES) {
  test(`plain keys on the ${id} page do nothing, Ctrl+K still works, and the keys are back in Notes`, async ({ page, request }) => {
    const user = await createUser(request, 'Kay Keys');
    await capabilities(page);
    await orgs(page);
    if (id === 'files') await standInFiles(page);
    else await page.route(`**/x/${id}/**`, (r) => r.fulfill({ status: 404, json: { error: 'not_found' } }));
    await login(page, user);
    await page.goto(`/w/${user.wsId}/${id}`);
    const here = new RegExp(`/w/${user.wsId}/${id}`);
    await expect(page.locator(`.suite-module[data-module="${id}"]`)).toHaveCount(1);
    // The module is on the page and listening before the keys go out. Pressed while its package is still loading,
    // the same keys meet a page with no module handlers yet, and the outcome depends on how fast it loaded.
    await moduleDrawn(page, id);
    await page.locator('body').click({ position: { x: 700, y: 880 } }).catch(() => {});
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    for (const key of ['n', 'q', '?', 'g', 't']) await page.keyboard.press(key);
    await page.waitForTimeout(800);
    // None of Notivelo's own plain keys did anything: no new page and no Tasks (the address), no dialog of the host's.
    await expect(page).toHaveURL(here);
    expect(await hostDialogs(page)).toEqual([]);
    await expect(page.locator(`.suite-module[data-module="${id}"]`).first()).toBeAttached(); // the packages put their own scopes inside the host's
    // The keys are the module's here. Files answers "?" with its own list of keys (inside its part of the page);
    // the other three show no dialog on their "not available" page.
    const own = page.locator('.suite-module').getByRole('dialog');
    if (id === 'files') {
      await expect(own.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeVisible();
      await expect(own).toContainText('Open folder or preview file'); // Files' list, not the host's
      await page.keyboard.press('Escape');
    }
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.keyboard.press('ControlOrMeta+k');
    await expect(page.getByRole('dialog', { name: /^(Search|Command palette)$/ })).toBeVisible(); // Files answers Ctrl+K with its own palette
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await views(page, 'Notes').click();
    await expect(page.locator('.suite-module')).toHaveCount(0);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  });
}

test('plain keys while the app does not know its modules yet (a module address opened cold, slow /api/health): N does not leave the module page', async ({ page, request }) => {
  const user = await createUser(request, 'Lee Keys');
  await capabilities(page);
  await orgs(page);
  await page.route('**/x/docs/**', (r) => r.fulfill({ status: 404, json: { error: 'not_found' } }));
  await login(page, user);
  await page.unroute('**/api/health');
  await capabilities(page, 5_000);
  await page.goto(`/w/${user.wsId}/docs`);
  await expect(page.getByText('Loading Docs…')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Account and settings' })).toBeVisible();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('n');
  await page.waitForTimeout(1_500);
  await expect(page, 'N made a Notes page and left Docs').toHaveURL(new RegExp(`/w/${user.wsId}/docs`));
  await expect(page.locator('.suite-module[data-module="docs"]')).toHaveCount(1, { timeout: 10_000 });
});
