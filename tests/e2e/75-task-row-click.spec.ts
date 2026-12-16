// A click on a Tasks-view row's empty space opens the task panel; the title text renames, the tick toggles
// (docs/design/task-row-click.md).
import { expect, test } from '@playwright/test';
import { createTask, createUser, eventually, listTasks, signInContext, taskRow, tasksUrl } from './helpers.ts';

async function setup(page: import('@playwright/test').Page, context: import('@playwright/test').BrowserContext, request: import('@playwright/test').APIRequestContext, title: string) {
  const user = await createUser(request, 'Row Clicker');
  await createTask(request, user, user.wsId, { title });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  await expect(taskRow(page, title)).toBeVisible();
  return user;
}

test('clicking the empty space of a row opens the task panel', async ({ page, context, request }) => {
  await setup(page, context, request, 'Open by empty click');
  const row = taskRow(page, 'Open by empty click');
  const box = (await row.boundingBox())!;
  // Far right of the title, left of the open button: empty row space (the title button only spans its text).
  await row.click({ position: { x: box.width - 120, y: box.height / 2 } });
  await expect(page.getByRole('dialog', { name: 'Task details' })).toBeVisible();
  await expect(page.locator('#task-title')).toHaveValue('Open by empty click');
});

test('clicking the title renames in place and does not open the panel', async ({ page, context, request }) => {
  await setup(page, context, request, 'Rename me');
  await taskRow(page, 'Rename me').locator('.task-title').click();
  await expect(taskRow(page, 'Rename me').locator('input.task-title-input')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Task details' })).toHaveCount(0);
});

test('the done circle toggles and does not open the panel', async ({ page, context, request }) => {
  const user = await setup(page, context, request, 'Tick me');
  await taskRow(page, 'Tick me').getByRole('checkbox').click();
  await eventually(() => listTasks(request, user), (ts) => ts.find((t) => t.title === 'Tick me')?.status === 'done', 'completed');
  await expect(page.getByRole('dialog', { name: 'Task details' })).toHaveCount(0);
});
