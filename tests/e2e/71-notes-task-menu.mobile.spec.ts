// Phone: the ribbon's Task menu items are at the top of the page's ⋯ menu. "Select tasks" there starts selection mode;
// a tap on a line toggles it, Done ends the mode.
import { expect, test } from '@playwright/test';
import { addInlineTask, createPage, createUser, eventually, listTasks, openPage, signInContext, taskRef } from './helpers.ts';

test('phone: Select tasks from the page menu, taps toggle lines, Done ends it', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tia Tap');
  const { pageId } = await createPage(request, user, { page: 'Errands' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addInlineTask(page, 'Post office');
  // The next one: Enter in a task's title starts the next task.
  await taskRef(page, 'Post office').locator('.task-ref-title').click();
  await page.locator('.task-ref-title:focus').press('End');
  await page.locator('.task-ref-title:focus').press('Enter');
  await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
  await page.locator('.task-ref-title:focus').fill('Pharmacy');
  await page.locator('.task-ref-title:focus').blur();
  await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 2, 'two on the page');

  await page.getByRole('main').getByRole('button', { name: 'Page options' }).tap();
  await page.getByRole('menuitem', { name: 'Select tasks' }).tap();
  const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await expect(bar).toContainText('Tap tasks to select');
  // No select box: the round tick stays in place (Suggestions spec "Selectable Task").
  await expect(page.getByRole('checkbox', { name: 'Select task' })).toHaveCount(0);
  await expect(taskRef(page, 'Pharmacy').locator('.task-check')).toBeVisible();

  await taskRef(page, 'Pharmacy').locator('.task-ref-title').tap({ force: true }); // the line's items are inert
  await expect(bar).toContainText('1 task');
  await expect(taskRef(page, 'Pharmacy')).toHaveClass(/is-picked/);
  await taskRef(page, 'Pharmacy').locator('.task-ref-title').tap({ force: true });
  await expect(bar).toContainText('Tap tasks to select');
  await expect(page.locator('.task-ref-title:focus')).toHaveCount(0);

  await bar.getByRole('button', { name: 'Done' }).tap();
  await expect(bar).toHaveCount(0);
});
