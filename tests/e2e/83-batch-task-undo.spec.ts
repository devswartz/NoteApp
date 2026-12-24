// Batch task edits are one step on the undo stack (Ctrl/⌘+Z, the ribbon's Undo; redo re-applies), and the toast that
// offers Undo never sits on the bulk bar (its Done).
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createPage, createTask, createUser, eventually, listTasks, openPage, ribbon, signInContext, taskRef, taskRow, tasksUrl, addInlineTask } from './helpers.ts';

type T = { title: string; status: string; priority?: number };

/** The toast clears the bar: nothing of it over any of the bar. */
async function expectAbove(toast: Locator, bar: Locator) {
  await expect(async () => {
    const t = (await toast.boundingBox())!;
    const b = (await bar.boundingBox())!;
    expect(t.y + t.height).toBeLessThanOrEqual(b.y);
  }).toPass();
}

async function addTasks(page: Page, titles: string[]) {
  await addInlineTask(page, titles[0]);
  await taskRef(page, titles[0]).locator('.task-ref-title').click();
  await page.locator('.task-ref-title:focus').press('End');
  for (const t of titles.slice(1)) {
    await page.locator('.task-ref-title:focus').press('Enter');
    await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
    await page.locator('.task-ref-title:focus').fill(t);
  }
  await page.locator('.task-ref-title:focus').press('ArrowDown');
}

test('on a page: the toast is above the bar; Ctrl+Z and the ribbon take back the batch, redo re-applies it', async ({ page, context, request }) => {
  const user = await createUser(request, 'Bea Batch');
  const { pageId } = await createPage(request, user, { page: 'Launch' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addTasks(page, ['Alpha', 'Beta', 'Gamma']);
  await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 3, 'three on the page');
  const is = (want: Record<string, string>, label: string) =>
    eventually(() => listTasks(request, user), (ts) => Object.entries(want).every(([n, s]) => (ts as T[]).find((t) => t.title === n)?.status === s), label);

  await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
  await page.locator('.rb-task-menu').getByRole('menuitem', { name: 'Select tasks' }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await taskRef(page, 'Alpha').locator('.task-ref-title').click({ force: true });
  await taskRef(page, 'Gamma').locator('.task-ref-title').click({ force: true });
  await bar.getByRole('button', { name: 'Complete' }).click();
  await is({ Alpha: 'done', Gamma: 'done', Beta: 'open' }, 'completed');

  const toast = page.locator('.toast', { hasText: 'Completed · 2 tasks' });
  await expectAbove(toast, bar);
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toHaveCount(0);
  await toast.getByRole('button', { name: 'Dismiss' }).click();

  await page.keyboard.press('ControlOrMeta+z');
  await is({ Alpha: 'open', Gamma: 'open' }, 'Ctrl+Z reopens both at once');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await is({ Alpha: 'done', Gamma: 'done' }, 'redo completes both again');
  await ribbon(page).getByRole('button', { name: /^Undo/ }).click();
  await is({ Alpha: 'open', Gamma: 'open' }, "the ribbon's Undo takes it back");
});

test('on a page: a batch delete comes back with Ctrl+Z, lines and all, and redo deletes it again', async ({ page, context, request }) => {
  const user = await createUser(request, 'Del Batch');
  const { pageId } = await createPage(request, user, { page: 'Chores' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addTasks(page, ['One', 'Two', 'Three']);
  await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 3, 'three on the page');
  await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
  await page.locator('.rb-task-menu').getByRole('menuitem', { name: 'Select tasks' }).click();
  const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await taskRef(page, 'One').locator('.task-ref-title').click({ force: true });
  await taskRef(page, 'Two').locator('.task-ref-title').click({ force: true });
  await bar.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(taskRef(page, 'One')).toHaveCount(0);
  await eventually(() => listTasks(request, user), (ts) => !ts.some((t) => t.title === 'One' || t.title === 'Two'), 'two deleted');
  await bar.getByRole('button', { name: 'Done' }).click();

  await page.keyboard.press('ControlOrMeta+z');
  await expect(taskRef(page, 'One')).toBeVisible();
  await expect(taskRef(page, 'Two')).toBeVisible();
  await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 3, 'back on the page');
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect(taskRef(page, 'One')).toHaveCount(0);
  await eventually(() => listTasks(request, user), (ts) => !ts.some((t) => t.title === 'One' || t.title === 'Two'), 'deleted again');
});

test('in Tasks: Ctrl+Z takes back the whole batch and redo re-applies it', async ({ page, context, request }) => {
  const user = await createUser(request, 'Lia List');
  for (const title of ['Batch A', 'Batch B']) await createTask(request, user, user.wsId, { title });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  for (const t of ['Batch A', 'Batch B']) await taskRow(page, t).locator('.task-title').click({ modifiers: ['ControlOrMeta'], force: true });
  const bar = page.getByRole('toolbar', { name: 'Bulk actions' });
  await bar.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Priority 1' }).click();
  const priorities = (p: number) =>
    eventually(() => listTasks(request, user), (ts) => (ts as T[]).filter((t) => t.title.startsWith('Batch ')).every((t) => t.priority === p), `priority ${p}`);
  await priorities(1);
  const toast = page.locator('.toast', { hasText: 'Priority set · 2 tasks' });
  await expectAbove(toast, bar);
  await toast.getByRole('button', { name: 'Dismiss' }).click();

  await page.keyboard.press('ControlOrMeta+z');
  await priorities(4);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await priorities(1);
});
