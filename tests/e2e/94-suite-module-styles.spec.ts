// A suite module's <style> elements stay on the page after the person leaves it, so one module's CSS must not match
// inside another's. Regression (2027-01-01): after Sheets or Slides had been open, a Doc showed in an 832px column until
// reload: their `.suite-module .app-editor { max-width: 52rem }` also matched Docs' editor.
// The real module packages run and inject their own CSS; the back ends (/x/<app>/*) are stand-ins. Only Docs needs to
// get as far as an open document: the others only have to mount, which is when they add their styles. Apps are switched
// from the rail, without a page load.
import { test, expect, type Page } from '@playwright/test';
import { createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e06';
const DOC = '5a0e1c2d-3b4f-4a6e-8c9d-1e2f3a4b5c80';
const doc = { id: DOC, workspaceId: ORG, title: 'Project plan', createdBy: 'e2e', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', access: 'manage', restricted: false };
const APPS = ['docs', 'sheets', 'slides', 'files'] as const;
type App = (typeof APPS)[number];

async function standIn(page: Page) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), ...APPS.map((a) => `module:${a}`)] } });
  });
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
  await page.route('**/x/*/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const app = path.split('/')[2]!;
    const api = `/x/docs/api/workspaces/${ORG}`;
    const body =
      path === `/x/${app}/api/session`
        ? { user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant: { id: ORG, name: 'Personal' }, role: 'owner', active: true, workspaces: [{ id: ORG, name: 'Personal' }], app: { id: `suite_${app}`, name: app }, account: null }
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
  // ACCESS write, SYNC step 1, SYNC step 2: what Docs waits for before it opens the editor.
  await page.routeWebSocket(/\/x\/docs\/ws\//, (ws) => {
    for (const f of [[6, 2], [0, 0, 1, 0], [0, 1, 2, 0, 0]]) ws.send(Buffer.from(f));
  });
}

/** Switch to `app` from the rail and wait until its package has added its styles. */
async function open(page: Page, app: App) {
  await page.locator(`.rail-module[data-module="${app}"]`).click();
  await expect(page.locator(`head style#suite-module-styles-${app}`)).toHaveCount(1);
}

/** Open the document and check that its editor has the whole module area. */
async function expectFullWidthDoc(page: Page) {
  await open(page, 'docs');
  await page.locator('.suite-module').getByText(doc.title).first().click();
  const editor = page.locator('.suite-module .app-editor');
  await expect(editor.locator('.ProseMirror[contenteditable="true"]').first()).toBeVisible();
  const box = await editor.evaluate((el) => {
    const s = getComputedStyle(el);
    return { maxWidth: s.maxWidth, padding: s.padding, width: el.getBoundingClientRect().width, area: el.closest('main .suite-module, .suite-module[data-module="docs"]')!.getBoundingClientRect().width };
  });
  expect(box).toEqual({ maxWidth: 'none', padding: '0px', width: box.area, area: box.area });
  // Wide enough that a 52rem column could not pass.
  expect(box.area).toBeGreaterThan(900);
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// Styles are added once per page, in the order the apps were first opened, so both orders of each pair matter.
const ORDERS: App[][] = [
  ...(['sheets', 'slides', 'files'] as const).flatMap((other) => [
    [other, 'docs'] as App[],
    ['docs', other, 'docs'] as App[],
  ]),
  ['sheets', 'slides', 'files', 'docs'],
  ['docs', 'files', 'slides', 'sheets', 'docs'],
];

for (const order of ORDERS) {
  test(`a Doc is full width after opening ${order.join(', then ')}`, async ({ page, context, request }) => {
    const u = await createUser(request, 'Module Styles');
    await signInContext(context, u);
    await standIn(page);
    await page.goto(`/w/${u.wsId}`);
    for (const app of order.slice(0, -1)) {
      if (app === 'docs') await expectFullWidthDoc(page);
      else await open(page, app);
    }
    await expectFullWidthDoc(page);
  });
}
