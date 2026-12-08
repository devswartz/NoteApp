// Tasks page redesign, phases C and D (docs/design/tasks-page.md §2, §4, §5; task-model phase 3): subtasks under their
// parent (dated ones also in their date group with ↳ Parent), bulk delete as one request with one Undo, cut rows that
// fade until pasted (a paste in the list takes a task off its page), and Move to page… With E2E_SHOTS=<dir> it also
// saves task-p3-tasks-desktop.png there.
import { expect, test } from '@playwright/test';
import { SHOT, api, createPage, createTask, createUser, isoDay, listTasks, ribbon, signInContext, taskRow, tasksUrl } from './helpers.ts';
import { seedTasks } from './tasksSeed.ts';

test('subtasks: undated ones fold under their parent; a dated one also gets its own row with ↳ Parent', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sue Subtask');
  for (const t of await listTasks(request, user)) await api(request, 'DELETE', `/tasks/${t.id}`, user.token);
  const parent = await createTask(request, user, user.wsId, { title: 'Plan the offsite' });
  await createTask(request, user, user.wsId, { title: 'Pick the dates', parentId: parent.id });
  await createTask(request, user, user.wsId, { title: 'Book the caterer', parentId: parent.id, dueDate: isoDay(2) });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  await expect(taskRow(page, 'Plan the offsite')).toBeVisible();
  // My Tasks opens grouped by workspace & page (v1.5.43); this is about date groups, so group by due date.
  await ribbon(page).getByRole('button', { name: 'Group by' }).click();
  await page.getByRole('menuitem', { name: 'Due date', exact: true }).click();
  // The dated subtask: its own row in its date group, with a link to its parent.
  const own = taskRow(page, 'Book the caterer');
  await expect(own).toHaveCount(1);
  await expect(own.locator('.chip-parent')).toContainText('Plan the offsite');
  await expect(page.locator('.task-group', { has: taskRow(page, 'Plan the offsite') }).locator('.task-row', { hasText: 'Book the caterer' })).toHaveCount(0);
  // The undated one is folded under the parent: "2 subtasks".
  await expect(taskRow(page, 'Pick the dates')).toHaveCount(0);
  const fold = taskRow(page, 'Plan the offsite').locator('.chip-subtasks');
  await expect(fold).toContainText('2 subtasks');
  await fold.click();
  await expect(fold).toHaveAttribute('aria-expanded', 'true');
  // Unfolded: both are listed under the parent (the dated one in both places).
  const under = page.getByRole('group', { name: 'Subtasks of “Plan the offsite”' });
  await expect(under.locator('.task-row')).toHaveCount(2);
  await expect(under.locator('.task-row').first()).toContainText('Book the caterer');
  await expect(taskRow(page, 'Book the caterer')).toHaveCount(2);
  await expect(taskRow(page, 'Pick the dates')).toHaveCount(1);
  // The group counts count each task once (the list under a parent isn't counted).
  const parentGroup = page.locator('.task-group', { has: page.locator('.task-row:not(.is-subtask-row) .task-title', { hasText: 'Plan the offsite' }) });
  await expect(parentGroup.locator('.group-count')).toHaveText('1');
});

test('bulk delete: one request, the rows go, one Undo brings them all back', async ({ page, context, request }) => {
  const user = await createUser(request, 'Bea Bulk');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  await expect(taskRow(page, 'Renew domain certificates')).toBeVisible();
  await taskRow(page, 'Renew domain certificates').locator('.task-select').click();
  await taskRow(page, 'Sort the photo archive').locator('.task-select').click();
  const bar = page.getByRole('toolbar', { name: 'Bulk actions' });
  await expect(bar).toContainText('2 selected');
  const batch = page.waitForRequest((r) => r.url().endsWith('/api/tasks/batch') && r.method() === 'POST');
  await bar.getByRole('button', { name: 'Delete' }).click();
  expect((await batch).postDataJSON()).toMatchObject({ action: 'delete' });
  await expect(taskRow(page, 'Renew domain certificates')).toHaveCount(0);
  await expect(taskRow(page, 'Sort the photo archive')).toHaveCount(0);
  const toast = page.locator('.toast', { hasText: '2 tasks moved to Trash' });
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(taskRow(page, 'Renew domain certificates')).toBeVisible();
  await expect(taskRow(page, 'Sort the photo archive')).toBeVisible();
});

test('cut fades the row until pasted; paste in the list takes it off its page; Move to page… puts one on a page', async ({ page, context, request }) => {
  const user = await createUser(request, 'Cora Cut');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  const invoices = taskRow(page, 'Send Q4 invoices');
  await expect(invoices.locator('.chip-link')).toContainText('Billing');
  // Cut from the ribbon (the focused row): the row fades, nothing else changes yet.
  await invoices.locator('.task-select').click();
  await ribbon(page).getByRole('button', { name: 'Cut', exact: true }).click();
  await expect(invoices).toHaveClass(/is-cut/);
  await expect(invoices.locator('.chip-link')).toContainText('Billing');
  // Esc cancels it.
  await page.keyboard.press('Escape');
  await expect(invoices).not.toHaveClass(/is-cut/);
  // Cut again and paste into the list: the task leaves its page and stops fading.
  await invoices.locator('.task-select').click();
  await ribbon(page).getByRole('button', { name: 'Cut', exact: true }).click();
  await expect(invoices).toHaveClass(/is-cut/);
  await ribbon(page).getByRole('button', { name: 'Paste', exact: true }).click();
  await expect(page.locator('.toast', { hasText: 'Task moved' })).toBeVisible();
  await expect(invoices).not.toHaveClass(/is-cut/);
  await expect(invoices.locator('.chip-link')).toHaveCount(0);
  const t = (await listTasks(request, user)).find((x) => x.title === 'Send Q4 invoices')!;
  expect(t.pageId).toBeNull();

  // Move to page… (M) puts a standalone task on a page.
  await createPage(request, user, { notebook: 'Office', page: 'Offsite plans' });
  await page.reload();
  const venue = taskRow(page, 'Book venue for offsite');
  await venue.locator('.task-title-btn').focus();
  await page.keyboard.press('m');
  const dialog = page.getByRole('dialog', { name: /Move task to page/ });
  await dialog.getByRole('textbox', { name: 'Find a page' }).fill('Offsite');
  await dialog.getByRole('option', { name: /Offsite plans/ }).click();
  await expect(venue.locator('.chip-link')).toContainText('Offsite plans');
});

test('screenshot: a cut row, a selection and the bulk bar (E2E_SHOTS only)', async ({ page, context, request }) => {
  test.skip(!process.env.E2E_SHOTS, 'screenshots only');
  await context.addInitScript(() => localStorage.setItem('noteapp.theme', 'light')); // as the mockup
  const user = await createUser(request, 'Dana Desk');
  await seedTasks(request, user);
  const parent = (await listTasks(request, user)).find((x) => x.title === 'Draft the quarterly plan')!;
  await createTask(request, user, user.wsId, { title: 'Collect last year’s numbers', parentId: parent.id });
  await createTask(request, user, user.wsId, { title: 'Ask finance for the budget', parentId: parent.id, dueDate: isoDay(1) });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  await taskRow(page, 'Book venue for offsite').locator('.task-select').click();
  await ribbon(page).getByRole('button', { name: 'Cut', exact: true }).click();
  await taskRow(page, 'Book venue for offsite').locator('.task-select').click();
  await taskRow(page, 'Draft the quarterly plan').first().locator('.chip-subtasks').click();
  await taskRow(page, 'Send Q4 invoices').locator('.task-select').click();
  await taskRow(page, 'Renew domain certificates').locator('.task-select').click();
  await page.mouse.move(700, 400);
  await page.mouse.wheel(0, -5000);
  await page.mouse.move(0, 0);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/task-p3-tasks-desktop.png`, ...SHOT });
  await page.getByRole('toolbar', { name: 'Bulk actions' }).locator('.bulk-more').click();
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/task-p3-tasks-bulk-more.png`, ...SHOT });
});
