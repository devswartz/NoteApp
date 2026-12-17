// /open/<app>/<coreOrgId>#<item route> (src/pages/OpenLink.tsx, src/openLink.ts): the link the Suite apps' AI tools return.
// Like 80-files-module, the "module on" cases add the capability and a core org to the server's own answers in the browser.
//
// Docs (@suite-app/docs-web) takes the #/doc/<id> it is opened with off the URL and moves to its own route,
// /w/<wsId>/docs/doc/<id> (its in-app links use that form too). So a docs link ends there, with that doc open. The
// /w/<wsId>/docs#/doc/<id> URL in between lasts only until the module's chunk mounts: asserting it raced the chunk
// load (dispatch run 50157164303, 2026-12-17). These tests check where the user ends up and that the doc is shown.
import { test, expect, type Page } from '@playwright/test';
import { PASSWORD, createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e01';

async function docsOn(page: Page) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:docs'] } });
  });
}
async function coreOrg(page: Page) {
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
}

const DOC = 'abc123';
const TITLE = 'Quarterly plan';

/**
 * The docs back end the e2e server doesn't have (/x/docs, SUITE_MODULES is empty): a session on the core org and one
 * document, enough for the module to open it. The body comes over the collaboration socket, which isn't stubbed, so the
 * doc's title (from GET …/documents/<id>) is what shows that this doc opened.
 */
async function docsBackEnd(page: Page) {
  await page.route('**/x/docs/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/x\/docs/, '');
    const user = { id: 'core-user', name: 'Open User', email: 'open@e2e.test' };
    const session = { active: true, role: 'member', tenant: { id: ORG, name: 'Personal' }, user, csrfToken: 'e2e' };
    if (path === '/api/session' || path === '/auth/session') return route.fulfill({ json: session });
    if (path === '/api/session/workspace') return route.fulfill({ json: session });
    if (path.endsWith('/members')) return route.fulfill({ json: { members: [] } });
    if (path.endsWith('/documents')) return route.fulfill({ json: { documents: [doc()] } });
    if (path.endsWith(`/documents/${DOC}`)) return route.fulfill({ json: doc() });
    return route.fulfill({ status: 404, json: { error: 'not_found' } });
  });
}
const doc = () => ({ id: DOC, title: TITLE, access: 'edit', createdBy: 'core-user', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z' });

async function docsModule(page: Page) {
  await docsOn(page);
  await coreOrg(page);
  await docsBackEnd(page);
}

/** The docs link's end state: the module's own route for the doc, and that doc open. */
async function expectDocOpen(page: Page, wsId: string) {
  await expect(page).toHaveURL(new RegExp(`/w/${wsId}/docs/doc/${DOC}$`));
  await expect(page.getByRole('textbox', { name: 'Document title' })).toHaveValue(TITLE);
}

async function signIn(page: Page, email: string) {
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
}

// The page goes on loading after a test's last check: a handler still in route.fetch() when the test ends threw
// "route.fetch: Test ended" and failed the run although every test passed (dispatch run 50130445215, 2026-12-17).
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('signed in: /open/docs/<orgId>#/doc/<id> opens that doc in the matching workspace', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open Link');
  await signInContext(context, u);
  await docsModule(page);
  await page.goto(`/open/docs/${ORG}#/doc/${DOC}`);
  await expectDocOpen(page, u.wsId);
});

test('signed in, no workspace for that org: "You don\'t have access" with a link home', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open NoAccess');
  await signInContext(context, u);
  await docsOn(page);
  await coreOrg(page);
  await page.goto('/open/docs/11111111-1111-1111-1111-111111111111#/doc/x');
  await expect(page.getByRole('heading', { name: /don.t have access to this workspace/ })).toBeVisible();
  await page.getByRole('link', { name: /home/ }).click();
  await expect(page).toHaveURL(/\/w\//);
});

test('unknown app, and a module the server has not switched on: friendly "not available"', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open NotAvail');
  await signInContext(context, u);
  await coreOrg(page);
  await page.goto(`/open/mail/${ORG}#/x`);
  await expect(page.getByTestId('open-unavailable')).toBeVisible();
  await page.goto(`/open/docs/${ORG}#/doc/1`); // SUITE_MODULES is empty on the e2e server
  await expect(page.getByTestId('open-unavailable')).toBeVisible();
});

test('signed out: sign in, and come back to the doc the /open link named (its hash kept through sign-in)', async ({ page, request }) => {
  const u = await createUser(request, 'Open RoundTrip');
  await docsModule(page);
  await page.goto(`/open/docs/${ORG}#/doc/${DOC}`);
  await signIn(page, u.email);
  await expectDocOpen(page, u.wsId);
});

test('the old hash form /w/<wsId>/docs#/doc/<id> still opens the doc', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open HashForm');
  await signInContext(context, u);
  await docsModule(page);
  await page.goto(`/w/${u.wsId}/docs#/doc/${DOC}`);
  await expectDocOpen(page, u.wsId);
});

test('/w/<wsId>/docs/doc/<id>: served as the app, opens the doc cold and after a reload', async ({ page, context, request }) => {
  const u = await createUser(request, 'Open PathForm');
  const res = await request.get(`/w/${u.wsId}/docs/doc/${DOC}`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('text/html');
  await signInContext(context, u);
  await docsModule(page);
  await page.goto(`/w/${u.wsId}/docs/doc/${DOC}`);
  await expectDocOpen(page, u.wsId);
  await page.reload();
  await expectDocOpen(page, u.wsId);
});

test('signed out on /w/<wsId>/docs/doc/<id>: sign in, and come back to that doc', async ({ page, request }) => {
  const u = await createUser(request, 'Open PathSignIn');
  await docsModule(page);
  await page.goto(`/w/${u.wsId}/docs/doc/${DOC}`);
  await signIn(page, u.email);
  await expectDocOpen(page, u.wsId);
});
