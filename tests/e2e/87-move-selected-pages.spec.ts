// "Move to…" in a page's menu moves every selected page when the page is part of the selection (like dragging them),
// and only that page when it is not.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { api, createPage, createUser, eventually, signInContext, type TestUser } from './helpers.ts';

type TreePage = { id: string; title: string; sectionId: string; position: number };
const titlesIn = async (request: APIRequestContext, user: TestUser, sectionId: string) =>
  (await api<{ pages: TreePage[] }>(request, 'GET', `/workspaces/${user.wsId}/tree`, user.token)).pages
    .filter((p) => p.sectionId === sectionId)
    .sort((a, b) => a.position - b.position)
    .map((p) => p.title);

const row = (page: Page, title: string) => page.locator('.pages-panel .page-row').filter({ has: page.locator('.sb-label', { hasText: new RegExp(`^${title}$`) }) });
const selected = (page: Page) => page.locator('.pages-panel .page-row.is-multi');

/** A notebook with pages Alpha, Bravo, Charlie, Delta in one section and an empty section "Archive"; Alpha is open. */
async function setup(page: Page, request: APIRequestContext, user: TestUser) {
  const { notebookId, sectionId, pageId } = await createPage(request, user, { notebook: 'Moves', page: 'Alpha' });
  for (const title of ['Bravo', 'Charlie', 'Delta']) await api(request, 'POST', `/sections/${sectionId}/pages`, user.token, { title });
  const archive = (await api<{ id: string }>(request, 'POST', `/notebooks/${notebookId}/sections`, user.token, { name: 'Archive' })).id;
  await page.goto(`/w/${user.wsId}/p/${pageId}`);
  await expect(row(page, 'Delta')).toBeVisible();
  return { sectionId, archive };
}

test('Move to… on a selected page moves all the selected pages, in list order, and clears the selection', async ({ page, context, request }) => {
  const user = await createUser(request, 'Mona Mover');
  await signInContext(context, user);
  const { sectionId, archive } = await setup(page, request, user);
  // Picked out of order: Charlie, then Bravo (Alpha, the open page, is part of the selection).
  await row(page, 'Charlie').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'Bravo').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(3);

  await row(page, 'Bravo').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move 3 pages to…' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('option', { name: 'Archive' }).click();

  await eventually(() => titlesIn(request, user, archive), (t) => t.length === 3, 'three pages moved');
  expect(await titlesIn(request, user, archive)).toEqual(['Alpha', 'Bravo', 'Charlie']);
  expect(await titlesIn(request, user, sectionId)).toEqual(['Delta']);
  await expect(selected(page)).toHaveCount(0);
});

test('Move to… on a page outside the selection moves only that page', async ({ page, context, request }) => {
  const user = await createUser(request, 'Odd Oneout');
  await signInContext(context, user);
  const { sectionId, archive } = await setup(page, request, user);
  await row(page, 'Bravo').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2); // Alpha (open) and Bravo

  await row(page, 'Delta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move page to…' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('option', { name: 'Archive' }).click();

  await eventually(() => titlesIn(request, user, archive), (t) => t.length === 1, 'one page moved');
  expect(await titlesIn(request, user, archive)).toEqual(['Delta']);
  expect(await titlesIn(request, user, sectionId)).toEqual(['Alpha', 'Bravo', 'Charlie']);
});
