// A page's tasks go to the Trash with it (Devon, 2026-12-07; docs/design/task-model.md §6): they leave every task view, live,
// and come back when the page is restored. Deleting a page with open tasks asks first, and "Keep the open tasks" keeps them
// as standalone tasks.
import { expect, test } from '@playwright/test';
import { api, createPage, createTeam, createUser, listTasks, openPage, signInContext, taskRow, tasksUrl } from './helpers.ts';

const today = () => new Date().toISOString().slice(0, 10);

test('a page with two tasks goes to Trash: its tasks leave the lists for everyone, live; Restore brings them back', async ({ page, browser, context, request }) => {
  const owner = await createUser(request, 'Tina Trash');
  const other = await createUser(request, 'Omar Other');
  const ws = await createTeam(request, owner, [{ user: other, role: 'member' }], 'Trash Team');
  const { pageId } = await createPage(request, owner, { wsId: ws, notebook: 'Trashy', page: 'Has tasks' });
  const mk = (title: string, assigneeId: string) => api(request, 'POST', `/workspaces/${ws}/tasks`, owner.token, { title, pageId, assigneeId, dueDate: today() });
  await mk('Task for Tina', owner.id);
  await mk('Task for Omar', other.id);
  await signInContext(context, owner);
  const bc = await browser.newContext();
  await signInContext(bc, other);
  const op = await bc.newPage();
  await page.goto(tasksUrl(ws, 'all'));
  await op.goto(tasksUrl(ws, 'all'));
  for (const p of [page, op]) await expect(taskRow(p, 'Task for Omar')).toBeVisible();

  await api(request, 'DELETE', `/pages/${pageId}`, owner.token);
  for (const p of [page, op]) {
    await expect(taskRow(p, 'Task for Tina'), 'live, no reload').toHaveCount(0);
    await expect(taskRow(p, 'Task for Omar')).toHaveCount(0);
  }
  await api(request, 'POST', `/trash/page/${pageId}/restore`, owner.token);
  for (const p of [page, op]) {
    await expect(taskRow(p, 'Task for Tina')).toBeVisible();
    await expect(taskRow(p, 'Task for Omar')).toBeVisible();
  }
  await bc.close();
});

test('deleting a page with open tasks asks; "Keep the open task" keeps it in the task list without a page', async ({ page, context, request }) => {
  const user = await createUser(request, 'Una Keeper');
  const { pageId } = await createPage(request, user, { notebook: 'Keepers', page: 'Short lived' });
  await api(request, 'POST', `/workspaces/${user.wsId}/tasks`, user.token, { title: 'Outlives the page', pageId, assigneeId: user.id });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  await expect(taskRow(page, 'Outlives the page')).toBeVisible(); // the tab knows the page's tasks
  await openPage(page, user.wsId, pageId);
  await page.getByRole('button', { name: 'Page options', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete page' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('1 open task');
  await dialog.getByRole('button', { name: 'Keep the 1 open task' }).click();
  await expect(page.locator('.toast')).toContainText('Moved to Trash');
  await expect.poll(async () => {
    const t = (await listTasks(request, user)).find((x) => x.title === 'Outlives the page');
    return t ? t.pageId : 'gone';
  }).toBeNull();
  await page.goto(tasksUrl(user.wsId, 'all'));
  await expect(taskRow(page, 'Outlives the page')).toBeVisible();
});
