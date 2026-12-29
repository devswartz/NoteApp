// The host contract for the Docs suite module (combined-app plan; src/modules/): the shell gives the module a box with a
// definite height, and an open document scrolls inside it. A module release or a shell style that breaks either one
// leaves a long document stuck under the fold. The server's answers get `module:docs` and a core org, and the Docs BFF
// (/x/docs/*) is a stand-in, so the document starts empty and the test types its own into the real @suite-app/docs-web
// editor.
import { test, expect, type Page } from '@playwright/test';
import { createUser, signInContext } from './helpers.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e02';
const DOC = '5a0e1c2d-3b4f-4a6e-8c9d-1e2f3a4b5c6d';
const doc = { id: DOC, workspaceId: ORG, title: 'Long document', createdBy: 'e2e', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', access: 'manage', restricted: false };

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
        ? { user: { id: 'e2e', name: 'e2e', email: 'e2e@example.invalid' }, tenant: { id: ORG, name: 'Personal' }, role: 'owner', active: true, workspaces: [{ id: ORG, name: 'Personal' }], app: { id: 'suite_docs', name: 'Documents' }, account: null }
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
  // What a sync 0.5.11 server sends first: ACCESS write, SYNC step 1 (empty state vector), SYNC step 2 (empty update).
  // docs-web 0.1.22 opens the editor for writing only once that has arrived.
  await page.routeWebSocket(/\/x\/docs\/ws\//, (ws) => {
    for (const f of [[6, 2], [0, 0, 1, 0], [0, 1, 2, 0, 0]]) ws.send(Buffer.from(f));
  });
}

test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'ignoreErrors' });
});

// The phone tab bar's + (quick add task) would sit on top of the page of an open document.
test('at 390x844 an open document has no floating + button; the list and Notes still do', async ({ page, context, request }) => {
  const u = await createUser(request, 'Docs Fab');
  await signInContext(context, u);
  await standInDocs(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const fab = page.locator('.tabbar').getByRole('button', { name: 'Add task' });

  await page.goto(`/w/${u.wsId}/docs`);
  const item = page.locator('.suite-module').getByText('Long document').first();
  await expect(item).toBeVisible();
  await expect(fab).toBeVisible();

  await item.click();
  await expect(page).toHaveURL(new RegExp(`/docs/doc/${DOC}$`));
  await expect(page.locator('.suite-module .ProseMirror[contenteditable="true"]').first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('open-doc.png') });
  await expect(fab).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/docs$`));
  await expect(fab).toBeVisible();

  await page.locator('.tabbar .tab').filter({ hasText: /^Notes$/ }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${u.wsId}/notes`));
  await expect(fab).toBeVisible();
});

for (const size of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`a long document scrolls inside the module at ${size.width}x${size.height}`, async ({ page, context, request }) => {
    const u = await createUser(request, `Docs Scroll ${size.width}`);
    await signInContext(context, u);
    await standInDocs(page);
    await page.setViewportSize(size);
    await page.goto(`/w/${u.wsId}/docs/doc/${DOC}`);

    const editor = page.locator('.suite-module .ProseMirror[contenteditable="true"]').first();
    await editor.click();
    for (let i = 1; i <= 60; i++) {
      await page.keyboard.insertText(`Line ${i}`);
      await page.keyboard.press('Enter');
    }
    await page.keyboard.insertText('The last line');

    const canvas = page.locator('.suite-module .app-editor__canvas');
    const first = editor.getByText('Line 1', { exact: true });
    const last = editor.getByText('The last line');
    await canvas.hover();
    // In steps: the last page is a full sheet, so the very bottom can lie below the last line.
    const wheelUntilVisible = async (line: typeof first, dy: number) => {
      for (let i = 0; i < 40; i++) {
        if (await line.evaluate((el) => { const r = el.getBoundingClientRect(); const c = el.closest('.app-editor__canvas')!.getBoundingClientRect(); return r.top >= c.top && r.bottom <= c.bottom; })) break;
        await page.mouse.wheel(0, dy);
        await page.waitForTimeout(100);
      }
      await expect(line).toBeInViewport();
    };
    await wheelUntilVisible(first, -300);
    await expect(last).not.toBeInViewport();
    await wheelUntilVisible(last, 300);
    // The canvas scrolled, not the page or a box around it: the toolbar is still there.
    await expect(page.locator('.suite-module .app-editor__chrome')).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
  });
}
