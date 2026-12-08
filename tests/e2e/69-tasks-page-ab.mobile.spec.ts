// Tasks page redesign on phones (docs/design/tasks-page.md §6): the view's name in the top bar switches views, the
// filters are one scrolling strip, and "n of m tasks · Reset" sits under it. With E2E_SHOTS=<dir> it also saves
// tasks-page-built-mobile.png there.
import { expect, test } from '@playwright/test';
import { SHOT, addFilter, createUser, signInContext, taskRow, tasksUrl } from './helpers.ts';
import { seedTasks } from './tasksSeed.ts';

test('phone: the view menu in the top bar, the filter strip and its count', async ({ page, context, request }) => {
  if (process.env.E2E_SHOTS) await context.addInitScript(() => localStorage.setItem('noteapp.theme', 'light')); // as the mockup
  const user = await createUser(request, 'Pia Phone');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  await expect(taskRow(page, 'Send Q4 invoices')).toBeVisible();
  await expect(page.locator('.filter-chip.is-locked[data-filter="me"]')).toBeVisible();
  await addFilter(page, 'Tags', 'Urgent');
  await expect(page.getByTestId('filter-count')).toContainText('3 of 7 tasks');
  if (process.env.E2E_SHOTS) await page.locator(':focus').blur().catch(() => {});
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/tasks-page-built-mobile.png`, ...SHOT });
  await page.getByTestId('filter-count').getByRole('button', { name: 'Reset' }).click();
  await expect(page.getByTestId('filter-count')).toHaveCount(0);

  // The title is a menu of views.
  await page.locator('.tasks-top-title').click();
  await page.getByRole('menuitem', { name: 'Upcoming' }).click();
  await expect(page).toHaveURL(/\/tasks\/upcoming$/);
  await expect(page.locator('.tasks-top-title')).toContainText('Upcoming');
  // Search from the top bar.
  await page.getByRole('button', { name: 'Search tasks' }).click();
  await page.getByRole('searchbox', { name: 'Search tasks' }).fill('drawings');
  await expect(taskRow(page, 'Review drawings for the new press brake')).toBeVisible();
  await expect(taskRow(page, 'Send Q4 invoices')).toHaveCount(0);
});
