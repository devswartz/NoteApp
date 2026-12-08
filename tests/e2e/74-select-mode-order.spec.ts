// Select mode, manual order and the workspaces link:
//   - a note's "Select tasks" mode: a click anywhere on a task line toggles it, Shift-click picks a range, the pointer
//     shows over the line and none of its text is (or can be) selected;
//   - the Tasks page: a row dragged by its grip stays where it was dropped (the view's sort becomes Manual), also after
//     a reload; Alt+↓ and the grip's Move up work too;
//   - "Manage workspaces…" at the bottom of the notebook dropdown opens Settings → Workspaces.
import { expect, test, type Page } from '@playwright/test';
import {
  addInlineTask,
  api,
  createPage,
  createTask,
  createUser,
  eventually,
  listTasks,
  openNotebookPicker,
  openPage,
  ribbon,
  signInContext,
  taskRef,
  taskRow,
  tasksUrl,
} from './helpers.ts';

async function addTasks(page: Page, titles: string[]) {
  await addInlineTask(page, titles[0]);
  const first = taskRef(page, titles[0]).locator('.task-ref-title');
  await first.click();
  await first.press('End');
  for (const t of titles.slice(1)) {
    await page.locator('.task-ref-title:focus').press('Enter');
    await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
    await page.locator('.task-ref-title:focus').fill(t);
  }
}

/** Nothing on the page is selected as text: no document selection, no selected characters in any task title. */
const textSelected = (page: Page) =>
  page.evaluate(() => {
    const doc = String(window.getSelection() ?? '');
    const titles = [...document.querySelectorAll<HTMLTextAreaElement>('textarea.task-ref-title')].some(
      (t) => document.activeElement === t && t.selectionStart !== t.selectionEnd,
    );
    return doc.trim().length > 0 || titles;
  });

const rowTitles = (page: Page) => page.locator('.task-row .task-title').allInnerTexts();

test('Select tasks: a click anywhere on a line toggles it, Shift-click picks a range, no text is selected', async ({ page, context, request }) => {
  const user = await createUser(request, 'Selma Mode');
  const { pageId } = await createPage(request, user, { page: 'Picks' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addTasks(page, ['One', 'Two', 'Three', 'Four']);
  await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 4, 'four on the page');
  // The caret sits in a title with its text selected: entering select mode must drop that.
  await taskRef(page, 'Two').locator('.task-ref-title').selectText();

  await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
  await page.locator('.rb-task-menu').getByRole('menuitem', { name: 'Select tasks' }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await expect(bar).toContainText('Click tasks to select them');
  expect(await textSelected(page)).toBe(false);

  const line = (t: string) => taskRef(page, t).locator(':scope > .task-ref-inner');
  // The pointer, not an I-beam, over the title; the title can't be selected.
  const title = taskRef(page, 'One').locator('.task-ref-title');
  expect(await title.evaluate((el) => [getComputedStyle(el).cursor, getComputedStyle(el).userSelect])).toEqual(['pointer', 'none']);

  // A click on the empty right part of the line picks it; Shift-click on another line's tick adds the range.
  const box = (await line('One').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
  await expect(taskRef(page, 'One')).toHaveClass(/is-picked/);
  await taskRef(page, 'Three').locator('.task-check').first().click({ modifiers: ['Shift'] });
  await expect(bar).toContainText('3 tasks');
  await expect(taskRef(page, 'Two')).toHaveClass(/is-picked/);
  await expect(taskRef(page, 'Four')).not.toHaveClass(/is-picked/);
  // Ticks didn't complete anything; nothing was typed into or selected in the titles.
  expect(await textSelected(page)).toBe(false);
  await expect(page.locator('.task-ref-title:focus')).toHaveCount(0);
  await expect(taskRef(page, 'Three')).not.toHaveClass(/is-done/);

  // A click on a picked line's title unpicks it.
  await taskRef(page, 'Two').locator('.task-ref-title').click();
  await expect(taskRef(page, 'Two')).not.toHaveClass(/is-picked/);
  expect(await textSelected(page)).toBe(false);

  // Leaving select mode: titles can be edited again.
  await page.keyboard.press('Escape');
  await expect(bar).toHaveCount(0);
  await taskRef(page, 'Four').locator('.task-ref-title').click();
  await expect(taskRef(page, 'Four').locator('.task-ref-title')).toBeFocused();
  expect(await title.evaluate((el) => getComputedStyle(el).cursor)).not.toBe('pointer');
});

test('Tasks page: drag a row by its grip; the order (Manual) sticks after a reload', async ({ page, context, request }) => {
  const user = await createUser(request, 'Ollie Order');
  for (const t of await listTasks(request, user)) await api(request, 'DELETE', `/tasks/${t.id}`, user.token);
  for (const t of ['Apple', 'Banana', 'Cherry', 'Damson']) await createTask(request, user, user.wsId, { title: t });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  await ribbon(page).getByRole('button', { name: 'Sort' }).click();
  await page.getByRole('menuitem', { name: 'Name' }).click();
  await expect.poll(() => rowTitles(page)).toEqual(['Apple', 'Banana', 'Cherry', 'Damson']);

  // Drag Damson's grip to the top half of Apple's row.
  const grip = taskRow(page, 'Damson').locator('.task-reorder-grip');
  await taskRow(page, 'Damson').hover();
  const g = (await grip.boundingBox())!;
  const a = (await taskRow(page, 'Apple').boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + g.width / 2, g.y - 20, { steps: 4 });
  await page.mouse.move(g.x + g.width / 2, a.y + 4, { steps: 6 });
  await expect(page.locator('.list-reorder-indicator')).toBeVisible();
  await page.mouse.up();
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Apple', 'Banana', 'Cherry']);

  // Alt+↓ on a focused row moves it one place; the grip's menu has Move up.
  await taskRow(page, 'Apple').locator('.task-title-btn').focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Banana', 'Apple', 'Cherry']);
  await taskRow(page, 'Cherry').hover();
  await taskRow(page, 'Cherry').locator('.task-reorder-grip').click();
  await page.getByRole('menuitem', { name: 'Move up' }).click();
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Banana', 'Cherry', 'Apple']);

  // All tasks opens sorted Manual from now on, in that order.
  await page.reload();
  await expect.poll(() => rowTitles(page)).toEqual(['Damson', 'Banana', 'Cherry', 'Apple']);

  // Selecting rows: once one is picked, a click anywhere on another row (its title, its tick) toggles it, with the
  // pointer over the row and no text selected; Shift-click adds a range.
  await taskRow(page, 'Damson').hover();
  await taskRow(page, 'Damson').locator('.task-select').click();
  await taskRow(page, 'Banana').locator('.task-title').click();
  await expect(taskRow(page, 'Banana')).toHaveClass(/ is-selected/);
  expect(await taskRow(page, 'Cherry').locator('.task-title').evaluate((el) => [getComputedStyle(el).cursor, getComputedStyle(el).userSelect])).toEqual(['pointer', 'none']);
  await taskRow(page, 'Apple').locator('.task-check').first().click({ modifiers: ['Shift'] });
  await expect(taskRow(page, 'Cherry')).toHaveClass(/ is-selected/);
  await expect(taskRow(page, 'Apple')).toHaveClass(/ is-selected/);
  await expect(taskRow(page, 'Apple')).not.toHaveClass(/ is-done/);
  expect(await page.evaluate(() => String(window.getSelection() ?? '').trim())).toBe('');
  await expect(page.getByRole('toolbar', { name: 'Bulk actions' })).toContainText('4 selected');
});

test('Manage workspaces… at the bottom of the notebook dropdown opens Settings → Workspaces', async ({ page, context, request }) => {
  const user = await createUser(request, 'Wanda Spaces');
  await signInContext(context, user);
  await page.goto(`/w/${user.wsId}`);
  const menu = await openNotebookPicker(page);
  const item = menu.getByRole('menuitem', { name: 'Manage workspaces…' });
  await expect(item).toBeVisible();
  await item.click();
  await expect(page).toHaveURL(/\/settings\?scope=workspaces/);
  await expect(page.getByRole('heading', { name: 'Workspaces' }).first()).toBeVisible();
});
