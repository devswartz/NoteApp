// The Files suite module in the web app (combined-app plan, Phase 1; src/modules/). It shows only where the server's
// /api/health lists `module:files` (SUITE_MODULES on the server). The e2e server sets none, as production does, so the
// "on" cases add the capability (and a core org on the workspace) to the server's own answers in the browser, and the
// Files BFF (/x/files/*) is a stand-in: the test checks the real @suite-app/files-web package mounts and calls it.
import { test, expect, type Page } from '@playwright/test';
import { createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e01';
const railEntry = (page: Page, label: string) => page.locator('.rail .rail-views .rail-btn').filter({ has: page.locator('.rail-label', { hasText: new RegExp(`^${label}$`) }) });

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

test('off (production): no Files entry, and /files leads back into the workspace', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files Off');
  await signInContext(context, u);
  const health = page.waitForResponse((r) => r.url().endsWith('/api/health'));
  await page.goto(`/w/${u.wsId}/notes`);
  await expect(railEntry(page, 'Notes')).toBeVisible();
  expect(((await (await health).json()) as { features: string[] }).features).not.toContain('module:files');
  await expect(railEntry(page, 'Tasks')).toBeVisible();
  await expect(railEntry(page, 'Files')).toHaveCount(0);

  let bff = 0;
  page.on('request', (r) => void (new URL(r.url()).pathname.startsWith('/x/files/') && bff++));
  await page.goto(`/w/${u.wsId}/files`);
  await expect(page).not.toHaveURL(/\/files/);
  await expect(page.locator('.suite-module')).toHaveCount(0);
  expect(bff).toBe(0);
});

test('on, workspace without a core org: the entry shows, alike the others, and says "not available yet"', async ({ page, context, request }) => {
  const u = await createUser(request, 'Files NoOrg');
  await signInContext(context, u);
  await filesCapability(page);
  await page.goto(`/w/${u.wsId}/notes`);
  const files = railEntry(page, 'Files');
  await expect(files).toBeVisible();

  // The same look as Tasks: same element, classes, size and type; an icon and a label.
  const look = (sel: ReturnType<typeof railEntry>) =>
    sel.evaluate((el) => {
      const cs = getComputedStyle(el);
      const label = getComputedStyle(el.querySelector('.rail-label')!);
      return { tag: el.tagName, cls: el.className.replace('is-active', '').trim(), w: el.getBoundingClientRect().width, h: el.getBoundingClientRect().height, font: label.font, color: cs.color, svg: !!el.querySelector('svg') };
    });
  expect(await look(files)).toEqual(await look(railEntry(page, 'Tasks')));

  await files.click();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/files$`));
  await expect(files).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText("Files isn't available in this workspace yet.")).toBeVisible();
  await expect(page.locator('.suite-module')).toHaveCount(0);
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
  await expect(railEntry(page, 'Files')).toBeVisible();
  const before = chunks.length;
  await railEntry(page, 'Files').click();

  const host = page.locator('.suite-module[data-module="files"]').first();
  await expect(host).toBeVisible();
  // The module's own answer to a refused session: proof that the real package rendered, not the host's fallback.
  await expect(host.getByRole('alert')).toHaveText('This workspace is not available in Files.');
  expect(calls).toContain('GET /x/files/api/session');
  expect(calls.every((c) => / \/x\/files\//.test(c))).toBe(true);
  // A chunk was fetched on opening Files (the module is not in the main bundle).
  expect(chunks.length).toBeGreaterThan(before);
});
