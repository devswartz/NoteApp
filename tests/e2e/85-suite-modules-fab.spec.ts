// The phone tab bar's floating + (quick add task) must not sit on top of an item open in a suite module: a workbook
// (/sheets/doc/<id>), a deck (/slides#/doc/<id>) or a file preview (/files#/file/<id>). It stays on each module's list.
// The same for Docs is in 83-docs-module-scroll.spec.ts. The real module packages run; their back ends (/x/<app>/*) are
// stand-ins, so only enough is answered to show a list and open one item.
import { test, expect, type Page } from '@playwright/test';
import { createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e03';
const ID = '5a0e1c2d-3b4f-4a6e-8c9d-1e2f3a4b5c7e';
const AT = '2026-01-01T00:00:00.000Z';

const session = (app: string) => ({ user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant: { id: ORG, name: 'Personal' }, role: 'owner', active: true, workspaces: [{ id: ORG, name: 'Personal' }], app: { id: app, name: app }, account: null });

/** `answer` gets the BFF path below /x/<app>; undefined is a 404. */
async function standIn(page: Page, app: string, answer: (path: string) => unknown) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), `module:${app}`] } });
  });
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
  await page.route(`**/x/${app}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname.slice(`/x/${app}`.length);
    const body = path === '/api/session' ? session(`suite_${app}`) : answer(path);
    await route.fulfill(body === undefined ? { status: 404, json: { error: 'not_found' } } : { json: body });
  });
  await page.routeWebSocket(new RegExp(`/x/${app}/ws/`), () => {});
}

async function phone(page: Page, context: Parameters<typeof signInContext>[0], request: Parameters<typeof createUser>[0], name: string) {
  const u = await createUser(request, name);
  await signInContext(context, u);
  await page.setViewportSize({ width: 390, height: 844 });
  return { u, fab: page.locator('.tabbar').getByRole('button', { name: 'Add task' }) };
}

const tab = (page: Page, label: string) => page.locator('.tabbar .tab').filter({ hasText: new RegExp(`^${label}$`) });

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('Sheets at 390x844: no floating + button over an open workbook; the list has it', async ({ page, context, request }) => {
  const { u, fab } = await phone(page, context, request, 'Sheets Fab');
  const book = { id: ID, workspaceId: ORG, title: 'Test workbook', createdBy: 'e2e', createdAt: AT, updatedAt: AT, access: 'manage', role: 'owner', restricted: false };
  const docs = `/api/workspaces/${ORG}/documents`;
  await standIn(page, 'sheets', (p) => (p === docs ? { documents: [book] } : p === `${docs}/${ID}` ? book : undefined));

  await page.goto(`/w/${u.wsId}/sheets`);
  const item = page.locator('.suite-module').getByText('Test workbook').first();
  await expect(item).toBeVisible();
  await expect(fab).toBeVisible();

  await item.click();
  await expect(page).toHaveURL(new RegExp(`/sheets/doc/${ID}$`));
  await expect(page.locator('.suite-module').getByRole('button', { name: 'Share' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('open-workbook.png') });
  await expect(fab).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/sheets$`));
  await expect(item).toBeVisible();
  await expect(fab).toBeVisible();
  await page.goForward();
  await expect(fab).toHaveCount(0);
  await tab(page, 'Tasks').click();
  await expect(fab).toBeVisible();
});

test('Slides at 390x844: no floating + button over an open deck (hash route); the list has it', async ({ page, context, request }) => {
  const { u, fab } = await phone(page, context, request, 'Slides Fab');
  const deck = { id: ID, workspaceId: ORG, title: 'Test deck', createdBy: 'e2e', createdAt: AT, updatedAt: AT, access: 'manage', role: 'owner', restricted: false };
  const docs = `/api/workspaces/${ORG}/documents`;
  await standIn(page, 'slides', (p) => (p === docs ? { documents: [deck] } : p === `${docs}/${ID}` ? deck : undefined));

  await page.goto(`/w/${u.wsId}/slides`);
  const item = page.locator('.suite-module').getByText('Test deck').first();
  await expect(item).toBeVisible();
  await expect(fab).toBeVisible();

  await item.click(); // the module sets location.hash
  await expect(page).toHaveURL(new RegExp(`/slides#/doc/${ID}$`));
  await expect(page.locator('.suite-module').getByRole('button', { name: 'Comments' })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('open-deck.png') });
  await expect(fab).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/slides(#/)?$`));
  await expect(item).toBeVisible();
  await expect(fab).toBeVisible();
  await page.goForward();
  await expect(fab).toHaveCount(0);

  // Tapping the Slides tab again drops the hash, but the module keeps the deck on screen: still no button.
  await tab(page, 'Slides').click();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/slides$`));
  await expect(page.locator('.suite-module').getByRole('button', { name: 'Comments' })).toBeVisible();
  await expect(fab).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/slides#/doc/${ID}$`));
  await expect(fab).toHaveCount(0);

  // The module's own way back (no browser history step).
  await page.evaluate(() => (location.hash = '#/'));
  await expect(fab).toBeVisible();

  // Leaving by the app's own navigation (pushState, no hashchange) while a deck is open.
  await item.click();
  await expect(fab).toHaveCount(0);
  await tab(page, 'Tasks').click();
  await expect(page).toHaveURL(/\/tasks/);
  await expect(fab).toBeVisible();

  // A direct link to a deck.
  await page.goto(`/w/${u.wsId}/slides#/doc/${ID}`);
  await expect(page.locator('.suite-module')).toBeVisible();
  await expect(fab).toHaveCount(0);
});

// Files needs no hiding: its preview is a full-screen viewer that already covers the button (and the tab bar). This
// fails if a new @suite-app/files-web stops doing that.
test('Files at 390x844: the list has the floating + button; an open file preview covers it', async ({ page, context, request }) => {
  const { u, fab } = await phone(page, context, request, 'Files Fab');
  const file = { id: ID, kind: 'file', name: 'Test note.txt', parent: null, size: 12, mime: 'text/plain', owner: 'e2e', created_at: AT, updated_at: AT, trashed_at: null, starred: false, level: 'manage', version: 1, checksum: null };
  await standIn(page, 'files', (p) =>
    p === '/auth/session' ? { csrf: 'e2e' }
    : p === '/api/v1/folders/root/children' ? { items: [file], path: [], level: 'manage' }
    : p === `/api/v1/files/${ID}` ? file
    : p === '/api/v1/drive' ? { usage: { used_bytes: 12, quota_bytes: 1_000_000 }, limits: { simple_upload_max_bytes: 1_000_000 } }
    : undefined,
  );

  await page.goto(`/w/${u.wsId}/files`);
  const item = page.locator('.suite-module').getByText('Test note.txt').first();
  await expect(item).toBeVisible();
  await expect(fab).toBeVisible();
  const box = (await fab.boundingBox())!;

  // The row's ⋮ menu, as on a touch screen.
  await page.locator('.suite-module [role="option"]').getByRole('button').last().click();
  await page.getByRole('menuitem', { name: /^(Preview|Open)( Enter)?$/ }).click();
  const viewer = page.getByRole('dialog', { name: 'Preview of Test note.txt' });
  await expect(viewer).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/files#/file/${ID}$`));
  const covered = () => viewer.evaluate((v, [x, y]) => v.contains(document.elementFromPoint(x, y)), [box.x + box.width / 2, box.y + box.height / 2] as const);
  expect(await covered()).toBe(true);
  await page.screenshot({ path: test.info().outputPath('open-file.png'), animations: 'disabled' });

  await viewer.getByRole('button', { name: 'Close preview' }).click();
  await expect(viewer).toHaveCount(0);
  await expect(fab).toBeVisible();
});
