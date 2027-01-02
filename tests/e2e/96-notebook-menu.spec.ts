// The notebook dropdown's right-click menu acts on the notebook it was opened on, not on the open one: in the same
// workspace and in another. The header's own menu and "⋯" still act on the open notebook.
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { api, createPage, createTeam, createUser, openNotebookPicker, openPage, signInContext, workspaceGroup, type TestUser } from './helpers.ts';

interface Nb {
  id: string;
  name: string;
  color: string;
}
const notebooks = async (request: APIRequestContext, user: TestUser) =>
  (await api<{ workspaces: { notebooks: Nb[] }[] }>(request, 'GET', '/tree', user.token)).workspaces.flatMap((w) => w.notebooks);
const byId = async (request: APIRequestContext, user: TestUser, id: string) => (await notebooks(request, user)).find((n) => n.id === id);

/** "Alpha" (open) and "Bravo" in the user's own workspace, "Charlie" in another one. */
async function setup(page: Page, context: BrowserContext, request: APIRequestContext) {
  const user = await createUser(request, 'Wren Menu');
  const alpha = await createPage(request, user, { notebook: 'Alpha', page: 'A page' });
  const bravo = await createPage(request, user, { notebook: 'Bravo', page: 'B page' });
  const team = await createTeam(request, user, [], 'Other Crew');
  const charlie = await createPage(request, user, { wsId: team, notebook: 'Charlie', page: 'C page' });
  await signInContext(context, user);
  await page.addInitScript(() => {
    window.print = () => {};
  });
  await openPage(page, user.wsId, alpha.pageId);
  const before = (await byId(request, user, alpha.notebookId))!;
  return { user, alpha, bravo, team, charlie, before };
}

const header = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' }).locator('.nb-picker');
const row = async (page: Page, ws: string, name: string) => {
  await openNotebookPicker(page);
  return workspaceGroup(page, ws).getByRole('menuitem', { name: new RegExp(name) });
};
const choose = async (page: Page, ws: string, name: string, item: string) => {
  await (await row(page, ws, name)).click({ button: 'right' });
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};

for (const [ws, name, which] of [
  ["Wren's Space", 'Bravo', 'bravo'],
  ['Other Crew', 'Charlie', 'charlie'],
] as const) {
  test(`every item of a non-active notebook's menu acts on it (${ws})`, async ({ page, context, request }) => {
    const s = await setup(page, context, request);
    const target = s[which].notebookId;
    const url = page.url();

    // Rename: a dialog naming it, not the header's field; the open notebook stays open and unchanged.
    await choose(page, ws, name, 'Rename');
    const rename = page.getByRole('dialog', { name: `Rename “${name}”` });
    await expect(rename.getByRole('textbox')).toHaveValue(name);
    await expect(page.locator('input.sb-rename')).toHaveCount(0);
    await rename.getByRole('textbox').fill(`${name} renamed`);
    await rename.getByRole('button', { name: 'Rename' }).click();
    await expect.poll(async () => (await byId(request, s.user, target))?.name).toBe(`${name} renamed`);
    expect((await byId(request, s.user, s.alpha.notebookId))?.name).toBe('Alpha');
    await expect(header(page)).toContainText('Alpha');
    expect(page.url()).toBe(url);
    const now = `${name} renamed`;

    // Colour: its own tick, and only it changes.
    await (await row(page, ws, now)).click({ button: 'right' });
    await page.getByRole('button', { name: 'Colour #ef4444' }).click();
    await expect.poll(async () => (await byId(request, s.user, target))?.color).toBe('#ef4444');
    expect((await byId(request, s.user, s.alpha.notebookId))?.color).toBe(s.before.color);

    await page.keyboard.press('Escape');
    await choose(page, ws, now, 'New section');
    await expect(page.getByRole('dialog', { name: `New section in ${now}` })).toBeVisible();
    await page.keyboard.press('Escape');

    await choose(page, ws, now, 'Share…');
    await expect(page.getByRole('dialog', { name: `Share “${now}”` })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await choose(page, ws, now, 'Move to workspace…');
    await expect(page.getByRole('dialog', { name: `Move “${now}” to workspace…` })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await choose(page, ws, now, 'Print…');
    const print = page.getByRole('dialog', { name: 'Print notebook' });
    await expect(print).toContainText(`“${now}”`);
    await print.getByRole('button', { name: 'Contents only' }).click();
    await expect(page.locator('#print-root .print-title')).toHaveText(now);
    await expect(page.locator('#print-root .toc-title')).toContainText([which === 'bravo' ? 'B page' : 'C page']);

    await choose(page, ws, now, 'Delete notebook');
    const del = page.getByRole('dialog', { name: `Delete “${now}”?` });
    await del.getByRole('button', { name: 'Move to Trash' }).click();
    await expect.poll(async () => (await byId(request, s.user, target)) ?? null).toBeNull();
    expect((await byId(request, s.user, s.alpha.notebookId))?.name).toBe('Alpha');
    await expect(header(page)).toContainText('Alpha');
    expect(page.url()).toBe(url);
  });
}

test('right-clicking another row retargets the open menu; the keyboard opens the row’s menu; the header keeps its own', async ({ page, context, request }) => {
  await setup(page, context, request);
  const del = page.getByRole('menuitem', { name: 'Delete notebook' });

  // A second right-click while a menu is open: one menu, for the second row. The menu opens at the pointer, so the
  // first click is at a row's right end and the second at a left end, clear of it.
  const bravo = await row(page, "Wren's Space", 'Bravo');
  const { width } = (await bravo.boundingBox())!;
  await bravo.click({ button: 'right', position: { x: width - 4, y: 8 } });
  await expect(del).toHaveCount(1);
  await workspaceGroup(page, 'Other Crew').getByRole('menuitem', { name: /Charlie/ }).click({ button: 'right', position: { x: 4, y: 8 } });
  await expect(del).toHaveCount(1);
  await del.click();
  await expect(page.getByRole('dialog', { name: 'Delete “Charlie”?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Keyboard (Shift+F10 / the menu key) on a focused row, chosen with Enter: the list closes under the dialog.
  await (await row(page, "Wren's Space", 'Bravo')).focus();
  await page.keyboard.press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).press('Enter');
  await expect(page.getByRole('dialog', { name: 'Rename “Bravo”' })).toBeVisible();
  await expect(page.locator('.nb-menu')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A workspace heading in the dropdown is not a notebook: no menu.
  await openNotebookPicker(page);
  await page.getByRole('button', { name: 'Other Crew', exact: true }).click({ button: 'right' });
  await expect(del).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The "⋯" button and the header are the open notebook's, even after another row's menu; its rename is in place.
  await header(page).getByRole('button', { name: 'Notebook options' }).click();
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await expect(page.locator('input.sb-rename')).toHaveValue('Alpha');
  await page.keyboard.press('Escape');
  await header(page).click({ button: 'right' });
  await del.click();
  await expect(page.getByRole('dialog', { name: 'Delete “Alpha”?' })).toBeVisible();
});

test('a view-only notebook of another workspace offers no Rename or colours', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Olga Menu');
  const user = await createUser(request, 'Vic Viewer');
  const own = await createPage(request, user, { notebook: 'Alpha', page: 'A page' });
  const team = await createTeam(request, owner, [{ user, role: 'viewer' }], 'Read Crew');
  await createPage(request, owner, { wsId: team, notebook: 'Handbook', page: 'H page' });
  await signInContext(context, user);
  await openPage(page, user.wsId, own.pageId);
  await (await row(page, 'Read Crew', 'Handbook')).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Print…' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Rename' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Colour' })).toHaveCount(0);
});
