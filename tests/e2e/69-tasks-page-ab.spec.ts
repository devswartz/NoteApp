// Tasks page redesign, phases A and B (docs/design/tasks-page.md): the filter bar's "n of m · Reset", search in every
// view, the Completed toggle, and a saved view's "modified · Save" state. With E2E_SHOTS=<dir> it also saves
// tasks-page-built.png (desktop) there.
import { expect, test } from '@playwright/test';
import { SHOT, addFilter, createUser, ribbon, signInContext, taskRow, tasksUrl } from './helpers.ts';
import { seedTasks } from './tasksSeed.ts';

const count = (page: import('@playwright/test').Page) => page.getByTestId('filter-count');

test('filter bar: "n of m · Reset", search in every view, the Completed toggle', async ({ page, context, request }) => {
  const user = await createUser(request, 'Dana Desk');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  await expect(taskRow(page, 'Send Q4 invoices')).toBeVisible();
  // As it opens: no count, nothing to reset; Me is locked in My Tasks.
  await expect(count(page)).toHaveCount(0);
  await expect(page.locator('.filter-chip.is-locked[data-filter="me"]')).toBeVisible();
  await expect(ribbon(page).getByRole('button', { name: 'Reset', exact: true })).toHaveAttribute('aria-disabled', 'true');

  // A filter narrows it: "3 of 7", the ribbon's Filter shows how many are on, the panel's row a dot.
  await addFilter(page, 'Tags', 'Urgent');
  await expect(count(page)).toContainText('3 of 7');
  await expect(ribbon(page).getByRole('button', { name: /^Filter/ }).locator('.rb-count')).toHaveText('1');
  await expect(page.getByRole('link', { name: /^My Tasks/ }).locator('.sb-filtered')).toBeVisible();
  await expect(taskRow(page, 'Book venue for offsite')).toHaveCount(0);
  await count(page).getByRole('button', { name: 'Reset' }).click();
  await expect(count(page)).toHaveCount(0);
  await expect(taskRow(page, 'Book venue for offsite')).toBeVisible();

  // Search works in every view, not just All tasks.
  await page.goto(tasksUrl(user.wsId, 'today'));
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('invoices');
  await expect(taskRow(page, 'Send Q4 invoices')).toBeVisible();
  await expect(taskRow(page, 'Draft the quarterly plan')).toHaveCount(0);
  await expect(count(page)).toContainText('1 of 4');
  // Leaving a view clears its ad-hoc filters and search.
  await page.getByRole('link', { name: /^Upcoming/ }).click();
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('');
  // Upcoming is mine by its base, like Today and My Tasks: a locked Me.
  await expect(page.locator('.filter-chip.is-locked[data-filter="me"]')).toBeVisible();
  await expect(page.locator('.filter-chip[data-filter="assignee"]')).toHaveCount(0);

  // Completed: off by default; on, a collapsed "Completed · 1" section at the bottom of the view.
  await page.getByRole('link', { name: /^Today/ }).click();
  await expect(page.getByRole('button', { name: /^Completed/ }).filter({ hasText: '· 1' })).toHaveCount(0);
  await ribbon(page).getByRole('button', { name: 'Completed' }).click();
  await expect(ribbon(page).getByRole('button', { name: 'Completed' })).toHaveAttribute('aria-pressed', 'true');
  const section = page.locator('.completed-toggle');
  await expect(section).toContainText('Completed');
  await expect(section).toContainText('· 1');
  await expect(taskRow(page, 'Sent the contracts')).toHaveCount(0);
  await section.click();
  await expect(taskRow(page, 'Sent the contracts')).toBeVisible();
  // Changing the layout alone offers Reset without a count.
  await expect(count(page).getByRole('button', { name: 'Reset' })).toBeVisible();
  await ribbon(page).getByRole('button', { name: 'Completed' }).click();
  await expect(taskRow(page, 'Sent the contracts')).toHaveCount(0);
});

test('saved views: save any view, "modified · Save", Reset to the stored version', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sam Saver');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'upcoming'));
  await expect(taskRow(page, 'Review drawings for the new press brake')).toBeVisible();
  await addFilter(page, 'Tags', 'Urgent');
  // Save from Upcoming (not just All tasks).
  await ribbon(page).getByRole('button', { name: 'Save view' }).click();
  await page.getByRole('menuitem', { name: 'Save as new view…' }).click();
  await page.getByLabel('Name').fill('Urgent soon');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page).toHaveURL(/\/tasks\/upcoming\?view=/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Urgent soon');
  await expect(page.locator('.view-head > p')).toContainText('Saved view · Upcoming');
  await expect(page.locator('.sb-item[data-view-id]', { hasText: 'Urgent soon' })).toHaveClass(/is-active/);

  // Change it: "modified" with Save and Reset.
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('invoices');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('modified');
  await expect(taskRow(page, 'Review drawings for the new press brake')).toHaveCount(0);
  await page.locator('.view-modified-actions').getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Urgent soon');
  await expect(taskRow(page, 'Review drawings for the new press brake')).toBeVisible();

  // Save the change: it sticks (reload, and leaving and coming back).
  await ribbon(page).getByRole('button', { name: 'Sort' }).click();
  await page.getByRole('menuitem', { name: 'Priority' }).click();
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('drawings');
  await page.locator('.view-modified-actions').getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Urgent soon');
  await page.reload();
  await expect(taskRow(page, 'Review drawings for the new press brake')).toBeVisible();
  await expect(taskRow(page, 'Send Q4 invoices')).toHaveCount(0);
  await expect(page.getByRole('searchbox', { name: 'Search tasks' })).toHaveValue('drawings');
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await expect(taskRow(page, 'Send Q4 invoices')).toBeVisible();
  await page.locator('.sb-item[data-view-id]', { hasText: 'Urgent soon' }).click();
  await expect(page).toHaveURL(/\/tasks\/upcoming\?view=/);
  await expect(taskRow(page, 'Send Q4 invoices')).toHaveCount(0);
});

test('Team is All tasks grouped by assignee, with each person’s numbers in the header', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tia Team');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'team'));
  const head = page.locator('.group-title', { hasText: 'Tia Team' });
  await expect(head).toContainText('7 open');
  await expect(head).toContainText('2 overdue');
  await expect(head).toContainText('1 done this week');
  await expect(ribbon(page).getByRole('button', { name: 'Group by' })).toContainText('Assignee');
});

test('screenshot: My Tasks, filtered, two selected (E2E_SHOTS only)', async ({ page, context, request }) => {
  test.skip(!process.env.E2E_SHOTS, 'screenshots only');
  await context.addInitScript(() => localStorage.setItem('noteapp.theme', 'light')); // as the mockup
  const user = await createUser(request, 'Devon Demo');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  await expect(taskRow(page, 'Send Q4 invoices')).toBeVisible();
  await addFilter(page, 'Due', 'Next 7 days');
  await taskRow(page, 'Call supplier about steel lead times').hover();
  await taskRow(page, 'Call supplier about steel lead times').locator('.task-select').click();
  await taskRow(page, 'Draft the quarterly plan').locator('.task-select').click();
  await page.mouse.move(700, 880);
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/tasks-page-built.png`, ...SHOT });
  await page.goto(tasksUrl(user.wsId, 'today'));
  await expect(taskRow(page, 'Send Q4 invoices')).toBeVisible();
  await page.screenshot({ path: `${process.env.E2E_SHOTS}/tasks-page-built-today.png`, ...SHOT });
});
