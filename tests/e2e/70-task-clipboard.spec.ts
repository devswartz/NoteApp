// Task model phase 3 in notes (docs/design/task-model.md §3-§5): cut works like Excel (the line stays, faded, until
// pasted; the paste is a server move), copy then paste makes a copy, Copy link pastes a chip, bulk selection of task
// lines with one Delete and one Undo, and "Break free from page".
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { addInlineTask, api, createPage, createUser, eventually, firstEditor, listTasks, openPage, settleCaret, signInContext, taskRef, type TestUser } from './helpers.ts';
import { stubClipboard } from './clipboard.ts';

async function secondPage(request: APIRequestContext, user: TestUser, sectionId: string, title: string) {
  return (await api<{ id: string }>(request, 'POST', `/sections/${sectionId}/pages`, user.token, { title })).id;
}

/** The ⋯ menu of a task line, then one of its items. */
async function lineMenu(page: Page, title: string, item: string) {
  const line = taskRef(page, title);
  await line.locator('.task-ref-inner').first().hover();
  await line.getByRole('button', { name: /More: cut, copy/ }).first().click();
  // (Items read "Copy Ctrl+C": match the label alone.)
  await page.getByRole('menuitem').filter({ has: page.locator('.menu-label', { hasText: new RegExp(`^${item}$`) }) }).click();
}

/** Several tasks in a row (Enter in a task's title starts the next one), then out of task mode. */
async function addTasks(page: Page, titles: string[]) {
  await addInlineTask(page, titles[0]);
  if (titles.length < 2) return;
  const first = taskRef(page, titles[0]).locator('.task-ref-title');
  await first.click();
  await first.press('End');
  for (const t of titles.slice(1)) {
    await page.locator('.task-ref-title:focus').press('Enter');
    const input = page.locator('.task-ref-title:focus');
    await expect(input).toHaveValue('');
    await input.fill(t);
  }
  await page.locator('.task-ref-title:focus').press('ArrowDown');
}

/** Puts the caret at the end of the first box and pastes. */
async function pasteAtEnd(page: Page) {
  await firstEditor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await settleCaret(page);
  await page.keyboard.press('ControlOrMeta+v');
}

test.describe('tasks in notes: clipboard, bulk, break free', () => {
  test('cut a task line, paste it on another page: it waits faded, then moves (the same task, one line)', async ({ page, context, request }) => {
    const user = await createUser(request, 'Cleo Cutter');
    const { pageId, sectionId } = await createPage(request, user, { page: 'Source page' });
    const target = await secondPage(request, user, sectionId, 'Target page');
    await stubClipboard(page);
    await signInContext(context, user);

    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Move me over', 'Stay here']);
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 2, 'both on the page');
    const before = (await listTasks(request, user)).find((t) => t.title === 'Move me over')!;

    await lineMenu(page, 'Move me over', 'Cut');
    // Excel-style: nothing has changed yet, the line waits faded.
    await expect(taskRef(page, 'Move me over')).toHaveClass(/is-cut/);
    await expect(taskRef(page, 'Stay here')).not.toHaveClass(/is-cut/);
    expect((await listTasks(request, user)).find((t) => t.id === before.id)?.pageId).toBe(pageId);

    await openPage(page, user.wsId, target);
    await pasteAtEnd(page);
    await expect(taskRef(page, 'Move me over')).toBeVisible();
    await expect(taskRef(page, 'Move me over')).not.toHaveClass(/is-cut/);
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.title === 'Move me over').length === 1 && ts.find((t) => t.id === before.id)?.pageId === target, 'moved, same id, no copy');

    await openPage(page, user.wsId, pageId);
    await expect(taskRef(page, 'Stay here')).toBeVisible();
    await expect(taskRef(page, 'Move me over')).toHaveCount(0);
  });

  test('Esc cancels a cut: the line stops fading and stays where it is', async ({ page, context, request }) => {
    const user = await createUser(request, 'Esme Escape');
    const { pageId } = await createPage(request, user);
    await stubClipboard(page);
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Second thoughts');
    await firstEditor(page).click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+x');
    await expect(taskRef(page, 'Second thoughts')).toHaveClass(/is-cut/);
    await page.keyboard.press('Escape');
    await expect(taskRef(page, 'Second thoughts')).not.toHaveClass(/is-cut/);
    await expect(taskRef(page, 'Second thoughts')).toBeVisible();
  });

  test('copy then paste makes a copy (a new task); Copy link pastes a chip and no task', async ({ page, context, request }) => {
    const user = await createUser(request, 'Coby Copier');
    const { pageId } = await createPage(request, user);
    await stubClipboard(page);
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Twin me');
    await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Twin me' && t.pageId === pageId), 'linked');

    await lineMenu(page, 'Twin me', 'Copy');
    await pasteAtEnd(page);
    await expect(taskRef(page, 'Twin me')).toHaveCount(2);
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.title === 'Twin me' && t.pageId === pageId).length === 2, 'two tasks');

    await lineMenu(page, 'Twin me', 'Copy link');
    await pasteAtEnd(page);
    await expect(page.locator('.ProseMirror .task-link', { hasText: 'Twin me' })).toBeVisible();
    await page.waitForTimeout(500);
    expect((await listTasks(request, user)).filter((t) => t.title === 'Twin me')).toHaveLength(2);
  });

  test('bulk select task lines (Ctrl-click, Shift-click), delete them to Trash in one go, Undo brings them back', async ({ page, context, request }) => {
    const user = await createUser(request, 'Bella Bulk');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['One', 'Two', 'Three', 'Keep']);
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 4, 'four linked');

    await taskRef(page, 'One').getByRole('checkbox', { name: 'Complete task' }).click({ modifiers: ['ControlOrMeta'] });
    await taskRef(page, 'Three').getByRole('checkbox', { name: 'Select task' }).click({ modifiers: ['Shift'] });
    const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
    await expect(bar).toContainText('3 tasks');
    await expect(taskRef(page, 'Two')).toHaveClass(/is-picked/);
    // Nothing was completed by those clicks.
    expect((await listTasks(request, user)).every((t) => t.status === 'open')).toBe(true);

    await bar.getByRole('button', { name: 'Delete' }).click();
    await expect(taskRef(page, 'One')).toHaveCount(0);
    await expect(taskRef(page, 'Three')).toHaveCount(0);
    await expect(taskRef(page, 'Keep')).toBeVisible();
    await eventually(() => listTasks(request, user), (ts) => !ts.some((t) => ['One', 'Two', 'Three'].includes(t.title)) && ts.some((t) => t.title === 'Keep'), 'three in Trash');

    await page.locator('.toast').filter({ hasText: '3 tasks moved to Trash' }).getByRole('button', { name: 'Undo' }).click();
    await expect(taskRef(page, 'One')).toBeVisible();
    await expect(taskRef(page, 'Two')).toBeVisible();
    await expect(taskRef(page, 'Three')).toBeVisible();
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 4, 'back on the page');
  });

  test('break free from page: the line leaves, the task stays (without a page)', async ({ page, context, request }) => {
    const user = await createUser(request, 'Fred Free');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Let me go');
    await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Let me go' && t.pageId === pageId), 'linked');

    await lineMenu(page, 'Let me go', 'Break free from page');
    await expect(taskRef(page, 'Let me go')).toHaveCount(0);
    await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Let me go' && t.pageId === null), 'standalone');
  });
});
