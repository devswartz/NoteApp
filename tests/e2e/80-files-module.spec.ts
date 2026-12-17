// The Files suite module in the web app (combined-app plan, Phase 1; src/modules/). It shows only where the server's
// /api/health lists `module:files` (SUITE_MODULES on the server). The e2e server sets none, as production does, so the
// "on" cases add the capability (and a core org on the workspace) to the server's own answers in the browser, and the
// Files BFF (/x/files/*) is a stand-in: the test checks the real @suite-app/files-web package mounts and calls it.
import { test, expect, type Page } from '@playwright/test';
import { createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e01';
const railEntry = (page: Page, label: string) => page.locator('.rail .rail-views .rail-btn').filter({ has: page.locator('.rail-label', { hasText: new RegExp(`^${label}$`) }) });
/** The Files entry: in the left rail, directly under Notes and Tasks, like them. */
const filesRow = (page: Page) => railEntry(page, 'Files');

/** /api/health as the server answers it, plus `module:files`. */
async function filesCapability(page: Page) {
  await page.route('**/api/health', async (route) => {
    const res = await route.fetch();
    const body = (await res.json()) as { features?: string[] };
    await route.fulfill({ response: res, json: { ...body, features: [...(body.features ?? []), 'module:files'] } });
  });
}

/** GET /api/workspaces as the server answers it, with every workspace mapped to a core org. */
async function coreOrg(page: Page) {
  await page.route('**/api/workspaces', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const res = await route.fetch();
    const list = (await res.json()) as Record<string, unknown>[];
    await route.fulfill({ response: res, json: list.map((w) => ({ ...w, orgId: ORG, kind: 'personal' })) });
  });
}

// A route handler still in route.fetch() when a test ends throws "route.fetch: Test ended" and fails the run
// although the test passed (see 82-open-link.spec.ts).
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

test('off (production): no Files entry, and /files leads back into the workspace', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files Off');
  await signInContext(context, u);
  const health = page.waitForResponse((r) => r.url().endsWith('/api/health'));
  await page.goto(`/w/${u.wsId}/notes`);
  await expect(railEntry(page, 'Notes')).toBeVisible();
  expect(((await (await health).json()) as { features: string[] }).features).not.toContain('module:files');
  await expect(railEntry(page, 'Tasks')).toBeVisible();
  await expect(railEntry(page, 'Files')).toHaveCount(0);
  await expect(page.locator('.rail [data-module]')).toHaveCount(0);

  let bff = 0;
  page.on('request', (r) => void (new URL(r.url()).pathname.startsWith('/x/files/') && bff++));
  await page.goto(`/w/${u.wsId}/files`);
  await expect(page).not.toHaveURL(/\/files/);
  await expect(page.locator('.suite-module')).toHaveCount(0);
  expect(bff).toBe(0);
});

test('on, workspace without a core org: no rail entry, and the page says "not available yet"', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files NoOrg');
  await signInContext(context, u);
  await filesCapability(page);
  await page.goto(`/w/${u.wsId}/tasks/today`);
  await expect(page.locator('.rail .rail-views .rail-btn').first()).toBeVisible();
  await expect(filesRow(page)).toHaveCount(0);
  await page.goto(`/w/${u.wsId}/files`);
  await expect(page.getByText("Files isn't available in this workspace yet.")).toBeVisible();
  await expect(page.locator('.suite-module')).toHaveCount(0);
});

test('on, workspace with a core org: a rail entry under Notes and Tasks like theirs', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files RailOrg');
  await signInContext(context, u);
  await filesCapability(page);
  await coreOrg(page);
  await page.goto(`/w/${u.wsId}/tasks/today`);
  const files = filesRow(page);
  await expect(files).toBeVisible();
  // Directly under Notes and Tasks in the rail; not in the sidebar's panel any more.
  expect(await page.locator('.rail .rail-views .rail-btn .rail-label').allTextContents()).toEqual(['Notes', 'Tasks', 'Files']);
  await expect(page.locator('.sidebar').getByText('Files', { exact: true })).toHaveCount(0);

  // The same look as Notes (not selected) and, once open, as Tasks was (selected): element, classes, size, font,
  // colours and icon size.
  const look = (sel: ReturnType<typeof railEntry>) =>
    sel.evaluate((el) => {
      const cs = getComputedStyle(el);
      const svg = el.querySelector('svg')!.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      return { tag: el.tagName, active: el.classList.contains('is-active'), w: r.width, h: r.height, font: cs.font, color: cs.color, bg: cs.backgroundColor, radius: cs.borderRadius, pad: cs.padding, icon: [svg.width, svg.height] };
    });
  await page.mouse.move(400, 400);
  expect(await look(files)).toEqual(await look(railEntry(page, 'Notes')));
  const selectedLook = await look(railEntry(page, 'Tasks'));
  expect(selectedLook.active).toBe(true);

  await files.click();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/files$`));
  await expect(files).toHaveAttribute('aria-current', 'page');
  await expect(railEntry(page, 'Tasks')).not.toHaveAttribute('aria-current', 'page');
  await page.mouse.move(400, 400);
  expect(await look(files)).toEqual(selectedLook);
  await page.locator('.rail').screenshot({ path: test.info().outputPath('rail-with-files.png') });
});

test('on, phone: a Files tab beside Notes and Tasks in the tab bar', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files Phone');
  await signInContext(context, u);
  await filesCapability(page);
  await coreOrg(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/w/${u.wsId}/tasks/today`);
  const tabs = page.locator('.tabbar .tab');
  await expect(tabs.filter({ hasText: /^Files$/ })).toBeVisible();
  expect((await tabs.allTextContents()).map((s) => s.trim())).toEqual(['Notes', 'Tasks', 'Files', 'Search']);
  await tabs.filter({ hasText: /^Files$/ }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/files$`));
  await expect(tabs.filter({ hasText: /^Files$/ })).toHaveClass(/is-active/);
  await page.locator('.tabbar').screenshot({ path: test.info().outputPath('tabbar-with-files.png') });
});

test('on, workspace with a core org: lazy-loads @suite-app/files-web and mounts it on same-origin /x/files', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files On');
  await signInContext(context, u);
  await filesCapability(page);
  await coreOrg(page);
  // Stand-in BFF: the module's CSRF bootstrap, then a session that doesn't include this org (so the module shows its own
  // "not available" message rather than needing the whole Files API).
  const calls: string[] = [];
  await page.route('**/x/files/**', async (route) => {
    const url = new URL(route.request().url());
    calls.push(`${route.request().method()} ${url.pathname}`);
    if (url.pathname === '/x/files/auth/session') return route.fulfill({ json: { csrfToken: 'csrf-from-bff' } });
    return route.fulfill({ status: 403, json: { error: 'Not a member', code: 'forbidden' } });
  });
  const chunks: string[] = [];
  page.on('request', (r) => r.resourceType() === 'script' && chunks.push(new URL(r.url()).pathname));

  await page.goto(`/w/${u.wsId}/notes`);
  await expect(filesRow(page)).toBeVisible();
  const before = chunks.length;
  await filesRow(page).click();

  const host = page.locator('.suite-module[data-module="files"]').first();
  await expect(host).toBeVisible();
  // The module's own answer to a refused session: proof that the real package rendered, not the host's fallback.
  await expect(host.getByRole('alert')).toHaveText('This workspace is not available in Files.');
  expect(calls).toContain('GET /x/files/api/session');
  expect(calls.every((c) => / \/x\/files\//.test(c))).toBe(true);
  // A chunk was fetched on opening Files (the module is not in the main bundle).
  expect(chunks.length).toBeGreaterThan(before);
  // ...and the service worker doesn't precache it (src/sw/precache.ts): suite modules download only when opened.
  const sw = await (await request.get('/sw.js')).text();
  let moduleChunks = 0;
  for (const c of chunks.slice(before)) {
    if (!(await (await request.get(c)).text()).includes('No workspace yet')) continue;
    moduleChunks++;
    expect(sw, `${c} is in the precache`).not.toContain(`"${c}"`);
  }
  expect(moduleChunks).toBeGreaterThan(0);
});

test('on, signed in without a Files workspace (403 no_workspace): the module’s own empty state, not a sign-out', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files NoWs');
  await signInContext(context, u);
  await filesCapability(page);
  await coreOrg(page);
  await page.route('**/x/files/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/x/files/auth/session') return route.fulfill({ json: { csrfToken: 'csrf-from-bff' } });
    return route.fulfill({ status: 403, json: { error: 'no_workspace', code: 'no_workspace', user: { id: u.id, name: 'Files NoWs', email: u.email } } });
  });
  await page.goto(`/w/${u.wsId}/files`);
  const host = page.locator('.suite-module[data-module="files"]').first();
  await expect(host.getByTestId('no-workspace')).toBeVisible();
  await expect(host.getByText('No workspace yet')).toBeVisible();
  // Still signed in to Notivelo, still on Files.
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/files$`));
  await expect(filesRow(page)).toHaveAttribute('aria-current', 'page');
});

test('on, a module open: it takes the whole area right of the rail, keeps the dark theme, and Notes comes back as it was', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files Layout');
  await signInContext(context, u);
  await context.addInitScript(() => localStorage.setItem('noteapp.theme', 'dark'));
  await filesCapability(page);
  await coreOrg(page);
  await page.route('**/x/files/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/x/files/auth/session') return route.fulfill({ json: { csrfToken: 'csrf-from-bff' } });
    return route.fulfill({ status: 403, json: { error: 'Not a member', code: 'forbidden' } });
  });
  const html = page.locator('html');

  await page.goto(`/w/${u.wsId}/notes`);
  await expect(railEntry(page, 'Notes')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.ribbon').first()).toBeVisible();
  await expect(page.locator('.sidebar .sb-panel')).toBeVisible();
  await expect(html).toHaveAttribute('data-theme', 'dark');

  await filesRow(page).click();
  await expect(page.locator('.suite-module[data-module="files"]').first()).toBeVisible();
  // Like Tasks: no Notes ribbon, no notebook/sections panel, no page list; Files is the active rail entry.
  await expect(page.locator('.ribbon')).toHaveCount(0);
  await expect(page.locator('.sidebar')).toHaveCount(0);
  await expect(page.locator('.pages-panel')).toHaveCount(0);
  await expect(filesRow(page)).toHaveAttribute('aria-current', 'page');
  await expect(railEntry(page, 'Notes')).not.toHaveAttribute('aria-current', 'page');
  await expect(railEntry(page, 'Notes')).not.toHaveClass(/is-active/);
  // The module fills everything right of the rail.
  const rail = (await page.locator('.rail').boundingBox())!;
  const main = (await page.locator('.main').boundingBox())!;
  const vw = page.viewportSize()!.width;
  expect(Math.abs(main.x - (rail.x + rail.width))).toBeLessThanOrEqual(1);
  expect(Math.abs(main.x + main.width - vw)).toBeLessThanOrEqual(1);

  // A module that rewrites <html>'s theme (as sheets-web 0.1.1's ThemeProvider did): Notivelo keeps its own.
  await page.evaluate(() => {
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.setAttribute('data-contrast', 'more');
    document.documentElement.classList.add('univer-dark');
  });
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).not.toHaveAttribute('data-contrast', /.*/);
  await page.screenshot({ path: test.info().outputPath('files-full-area.png') });

  // Back to Notes from the rail: ribbon and panels as they were, still dark, no module classes left on <html>.
  await railEntry(page, 'Notes').click();
  await expect(railEntry(page, 'Notes')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.ribbon').first()).toBeVisible();
  await expect(page.locator('.sidebar .sb-panel')).toBeVisible();
  await expect(html).toHaveAttribute('data-theme', 'dark');
  await expect(html).not.toHaveClass(/univer-/);
});
