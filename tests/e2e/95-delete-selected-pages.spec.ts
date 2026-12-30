// "Delete N pages" in a page's menu moves every selected page to the Trash when the page is part of the selection
// (like "Move to…"), with one Undo that brings them all back; a page outside the selection is deleted alone.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { api, createPage, createTask, createUser, eventually, listTasks, signInContext, type TestUser } from './helpers.ts';

type TreePage = { id: string; title: string; sectionId: string; position: number };
const titlesIn = async (request: APIRequestContext, user: TestUser, sectionId: string) =>
  (await api<{ pages: TreePage[] }>(request, 'GET', `/workspaces/${user.wsId}/tree`, user.token)).pages
    .filter((p) => p.sectionId === sectionId)
    .sort((a, b) => a.position - b.position)
    .map((p) => p.title);

const row = (page: Page, title: string) => page.locator('.pages-panel .page-row').filter({ has: page.locator('.sb-label', { hasText: new RegExp(`^${title}$`) }) });
const selected = (page: Page) => page.locator('.pages-panel .page-row.is-multi');

/** A notebook with pages Alpha, Bravo, Charlie, Delta in one section; the page named by `open` is open. */
async function setup(page: Page, request: APIRequestContext, user: TestUser, open = 'Alpha') {
  const { sectionId, pageId } = await createPage(request, user, { notebook: 'Deletes', page: 'Alpha' });
  const ids: Record<string, string> = { Alpha: pageId };
  for (const title of ['Bravo', 'Charlie', 'Delta']) ids[title] = (await api<{ id: string }>(request, 'POST', `/sections/${sectionId}/pages`, user.token, { title })).id;
  await page.goto(`/w/${user.wsId}/p/${ids[open]}`);
  await expect(row(page, 'Delta')).toBeVisible();
  return { sectionId, ids };
}

test('Delete on a selected page moves all the selected pages to the Trash; one Undo restores them all', async ({ page, context, request }) => {
  const user = await createUser(request, 'Dana Deleter');
  await signInContext(context, user);
  const { sectionId, ids } = await setup(page, request, user, 'Delta');
  // Delta is open; the selection is built without it: Ctrl-click adds the open page, so take it out again.
  await row(page, 'Alpha').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'Charlie').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'Delta').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2);

  await row(page, 'Charlie').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete 2 pages' }).click();

  // No open tasks on them: no question, as with one page.
  const toast = page.locator('.toast', { hasText: '2 pages moved to Trash.' });
  await expect(toast).toBeVisible();
  await expect(row(page, 'Alpha')).toHaveCount(0);
  await expect(row(page, 'Charlie')).toHaveCount(0);
  await expect(selected(page)).toHaveCount(0);
  expect(await titlesIn(request, user, sectionId)).toEqual(['Bravo', 'Delta']);
  // The open page was not in the selection: it stays open.
  await expect(page).toHaveURL(new RegExp(`/p/${ids.Delta}$`));

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.toast', { hasText: '2 pages restored' })).toBeVisible();
  await eventually(() => titlesIn(request, user, sectionId), (t) => t.length === 4, 'both pages restored');
  await expect(row(page, 'Alpha')).toBeVisible();
  await expect(row(page, 'Charlie')).toBeVisible();
});

test('with the open page in the selection, deleting leaves it for the notes start, as deleting the open page does', async ({ page, context, request }) => {
  const user = await createUser(request, 'Olga Open');
  await signInContext(context, user);
  const { sectionId } = await setup(page, request, user);
  await row(page, 'Bravo').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2); // Alpha (open) and Bravo

  await row(page, 'Alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete 2 pages' }).click();

  await expect(page.locator('.toast', { hasText: '2 pages moved to Trash.' })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/w/${user.wsId}/notes`));
  expect(await titlesIn(request, user, sectionId)).toEqual(['Charlie', 'Delta']);
});

test('pages with open tasks: one question for all of them, with the number of pages and tasks; the tasks can be kept', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tess Tasks');
  await signInContext(context, user);
  const { sectionId, ids } = await setup(page, request, user, 'Delta');
  await createTask(request, user, user.wsId, { title: 'Call the venue', pageId: ids.Alpha });
  await createTask(request, user, user.wsId, { title: 'Send the invites', pageId: ids.Bravo });
  await page.reload();
  await expect(row(page, 'Delta')).toBeVisible();
  await row(page, 'Alpha').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'Bravo').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'Delta').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2);

  // Cancel: nothing happens.
  await row(page, 'Alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete 2 pages' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete 2 pages?' });
  await expect(dialog).toContainText('These pages have 2 open tasks.');
  await expect(dialog.getByRole('button', { name: 'Move all to Trash' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(await titlesIn(request, user, sectionId)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
  await expect(selected(page)).toHaveCount(2);

  // Keep the open tasks: the pages go, the tasks stay without a page.
  await row(page, 'Alpha').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete 2 pages' }).click();
  await page.getByRole('dialog', { name: 'Delete 2 pages?' }).getByRole('button', { name: 'Keep the 2 open tasks' }).click();
  await expect(page.locator('.toast', { hasText: '2 pages moved to Trash; 2 open tasks kept in your task list.' })).toBeVisible();
  expect(await titlesIn(request, user, sectionId)).toEqual(['Charlie', 'Delta']);
  const tasks = await listTasks(request, user);
  const mine = tasks.filter((t) => ['Call the venue', 'Send the invites'].includes(t.title));
  expect(mine.map((t) => [t.title, t.pageId, t.status]).sort()).toEqual([['Call the venue', null, 'open'], ['Send the invites', null, 'open']]);
});

test('Delete on a page outside the selection deletes only that page', async ({ page, context, request }) => {
  const user = await createUser(request, 'Odd Oneout');
  await signInContext(context, user);
  const { sectionId } = await setup(page, request, user);
  await row(page, 'Bravo').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2); // Alpha (open) and Bravo

  await row(page, 'Delta').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete page' }).click();

  await expect(page.locator('.toast', { hasText: 'Moved to Trash.' })).toBeVisible();
  expect(await titlesIn(request, user, sectionId)).toEqual(['Alpha', 'Bravo', 'Charlie']);
});

// ── The selection belongs to the page list on screen ──

type Sections = { second: string; archive: string };
/** As `setup`, plus a section "Second" with pages Xray and Yankee, and an empty section "Archive". */
async function setupTwoSections(page: Page, request: APIRequestContext, user: TestUser) {
  const { notebookId, sectionId, pageId } = await createPage(request, user, { notebook: 'Deletes', page: 'Alpha' });
  const ids: Record<string, string> = { Alpha: pageId };
  for (const title of ['Bravo', 'Charlie', 'Delta']) ids[title] = (await api<{ id: string }>(request, 'POST', `/sections/${sectionId}/pages`, user.token, { title })).id;
  const sec = async (name: string) => (await api<{ id: string }>(request, 'POST', `/notebooks/${notebookId}/sections`, user.token, { name })).id;
  const sections: Sections = { second: await sec('Second'), archive: await sec('Archive') };
  for (const title of ['Xray', 'Yankee']) await api(request, 'POST', `/sections/${sections.second}/pages`, user.token, { title });
  await page.goto(`/w/${user.wsId}/p/${pageId}`);
  await expect(row(page, 'Delta')).toBeVisible();
  return { sectionId, ids, sections };
}

/** Alpha (open) and Bravo are selected; then the list shows section "Second" and Xray and Yankee are picked there. */
async function selectThenSwitchSection(page: Page) {
  await row(page, 'Bravo').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2);
  await page.locator('.sec-row', { hasText: 'Second' }).click();
  await expect(row(page, 'Yankee')).toBeVisible();
  await expect(selected(page)).toHaveCount(0);
  await row(page, 'Xray').click({ modifiers: ['ControlOrMeta'] });
  await row(page, 'Yankee').click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(2);
}

test('pages selected in another section are not deleted: the menu counts the highlighted rows only', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sela Section');
  await signInContext(context, user);
  const { sectionId, sections } = await setupTwoSections(page, request, user);
  await selectThenSwitchSection(page);

  await row(page, 'Xray').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /^Delete \d+ pages$/ })).toHaveText('Delete 2 pages');
  await page.getByRole('menuitem', { name: 'Delete 2 pages' }).click();

  await expect(page.locator('.toast', { hasText: '2 pages moved to Trash.' })).toBeVisible();
  expect(await titlesIn(request, user, sections.second)).toEqual([]);
  expect(await titlesIn(request, user, sectionId)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);

  // Back in the first section nothing is selected any more.
  await page.locator('.sec-row').filter({ hasNotText: /Second|Archive/ }).first().click();
  await expect(row(page, 'Bravo')).toBeVisible();
  await expect(selected(page)).toHaveCount(0);
});

test('pages selected in another section are not moved by Move to…', async ({ page, context, request }) => {
  const user = await createUser(request, 'Mira Mover');
  await signInContext(context, user);
  const { sectionId, sections } = await setupTwoSections(page, request, user);
  await selectThenSwitchSection(page);

  await row(page, 'Yankee').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move 2 pages to…' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('option', { name: 'Archive' }).click();

  await eventually(() => titlesIn(request, user, sections.archive), (t) => t.length > 0, 'pages moved');
  expect(await titlesIn(request, user, sections.archive)).toEqual(['Xray', 'Yankee']);
  expect(await titlesIn(request, user, sectionId)).toEqual(['Alpha', 'Bravo', 'Charlie', 'Delta']);
});

test('a selected page that someone else deleted leaves the selection; the others can still be deleted', async ({ page, context, request }) => {
  const user = await createUser(request, 'Gwen Gone');
  await signInContext(context, user);
  const { sectionId, ids } = await setup(page, request, user, 'Delta');
  for (const title of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await row(page, title).click({ modifiers: ['ControlOrMeta'] });
  await expect(selected(page)).toHaveCount(3); // Alpha, Bravo, Charlie (Delta, the open page, taken out again)

  // Another client deletes Bravo.
  await api(request, 'DELETE', `/pages/${ids.Bravo}`, user.token);
  await expect(row(page, 'Bravo')).toHaveCount(0);
  await expect(selected(page)).toHaveCount(2);

  await row(page, 'Charlie').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete 2 pages' }).click();
  await expect(page.locator('.toast', { hasText: '2 pages moved to Trash.' })).toBeVisible();
  expect(await titlesIn(request, user, sectionId)).toEqual(['Delta']);
});
