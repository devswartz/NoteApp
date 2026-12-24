// Dragging in the navigation pane, with real mouse drags: a drag must actually start (also with no favourites, when the
// "Favourites" drop heading only appears during a page drag), a moved page leaves the pane where it was, and no drop
// outline survives the drag.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { api, createPage, createUser, eventually, signInContext } from './helpers.ts';

async function setup(page: Page, context: Parameters<typeof signInContext>[0], request: Parameters<typeof createUser>[0], width: number) {
  await page.setViewportSize({ width, height: 900 });
  const user = await createUser(request, 'Dana Drag');
  const a = await createPage(request, user, { notebook: 'Work', page: 'Alpha' });
  await api(request, 'POST', `/sections/${a.sectionId}/pages`, user.token, { title: 'Beta' });
  const section = (name: string) => api<{ id: string }>(request, 'POST', `/notebooks/${a.notebookId}/sections`, user.token, { name });
  const archived = await section('Archived');
  const other = await section('Other');
  await signInContext(context, user);
  await page.goto(`/w/${user.wsId}/p/${a.pageId}`);
  const nav = page.getByRole('navigation', { name: 'Sidebar' });
  const row = (id: string) => nav.locator(`[data-node="${id}"]`);
  await expect(row(other.id)).toBeVisible();
  await expect(nav.locator('.page-row').filter({ hasText: 'Alpha' })).toBeVisible();
  const sections = () => api<{ sections: { id: string; position: number }[] }>(request, 'GET', `/workspaces/${user.wsId}/tree`, user.token)
    .then((t) => t.sections.sort((x, y) => x.position - y.position).map((s) => s.id));
  return { a, archived, other, nav, row, sections };
}

/** Press on `from` and move far enough to start the drag, then over `to` (`at` = how far down the row). */
async function dragOver(page: Page, from: Locator, to: Locator, at = 0.5) {
  const f = (await from.boundingBox())!;
  await page.mouse.move(f.x + 40, f.y + f.height / 2);
  await page.mouse.down();
  await page.mouse.move(f.x + 50, f.y + f.height / 2 + 6, { steps: 3 });
  const t = (await to.boundingBox())!;
  await page.mouse.move(t.x + 40, t.y + t.height * at, { steps: 8 });
  await page.mouse.move(t.x + 42, t.y + t.height * at, { steps: 2 });
}

const lit = (page: Page) => page.locator('.is-drop, .is-drop-before, .is-drop-after');

for (const width of [1440, 1100]) {
  test(`a page dragged to another section leaves the pane on its source section (${width}px)`, async ({ page, context, request }) => {
    const { archived, nav, row, a } = await setup(page, context, request, width);
    await dragOver(page, nav.locator('.page-row').filter({ hasText: 'Alpha' }), row(archived.id));
    await expect(row(archived.id)).toHaveClass(/is-drop/);
    await page.mouse.up();
    await expect(row(a.sectionId)).toHaveAttribute('aria-selected', 'true');
    await expect(row(archived.id)).toHaveAttribute('aria-selected', 'false');
    await expect(lit(page)).toHaveCount(0);
  });
}

test('sections can be dragged into order, and no outline stays after a drop, Esc or a release outside', async ({ page, context, request }) => {
  const { archived, other, row, sections, a } = await setup(page, context, request, 1440);

  await dragOver(page, row(other.id), row(archived.id), 0.1);
  await expect(row(archived.id)).toHaveClass(/is-drop-before/);
  await page.mouse.up();
  await eventually(sections, (ids) => ids.indexOf(other.id) < ids.indexOf(archived.id), 'section reordered');
  await expect(lit(page)).toHaveCount(0);

  await dragOver(page, row(a.sectionId), row(archived.id));
  await expect(row(archived.id)).toHaveClass(/is-drop/);
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(lit(page)).toHaveCount(0);

  await dragOver(page, row(a.sectionId), row(archived.id));
  await expect(row(archived.id)).toHaveClass(/is-drop/);
  await page.mouse.move(900, 600, { steps: 6 });
  await expect(lit(page)).toHaveCount(0);
  await page.mouse.up();
  await expect(lit(page)).toHaveCount(0);
});

test('a pinned page dropped on the Favourites heading stays pinned', async ({ page, context, request }) => {
  const { nav } = await setup(page, context, request, 1440);
  const treeRow = nav.getByRole('tree', { name: 'Pages' }).locator('.page-row').filter({ hasText: 'Alpha' });
  await treeRow.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to favourites' }).click();
  const heading = nav.locator('.sb-heading').filter({ hasText: 'Favourites' });
  const favGroup = nav.locator('.sb-group').filter({ has: page.locator('.sb-heading-btn', { hasText: 'Favourites' }) });
  await expect(favGroup.locator('.page-row').filter({ hasText: 'Alpha' })).toBeVisible();

  // The tree's own row, not the favourite's.
  await dragOver(page, treeRow, heading);
  await expect(heading).toHaveClass(/is-drop/);
  await page.mouse.up();
  await expect(lit(page)).toHaveCount(0);
  await expect(favGroup.locator('.page-row').filter({ hasText: 'Alpha' })).toBeVisible();
});
