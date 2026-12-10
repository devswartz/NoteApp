// Tasks quick fixes on a phone: Upcoming lists only days with tasks.
import { expect, test } from '@playwright/test';
import { createTask, createUser, isoDay, signInContext, taskRow, tasksUrl } from './helpers.ts';

test('mobile: Upcoming lists only days with tasks', async ({ page, context, request }) => {
  const user = await createUser(request, 'Mina Quick');
  await createTask(request, user, user.wsId, { title: 'Urgent thing', priority: 1, dueDate: isoDay(2) });
  await createTask(request, user, user.wsId, { title: 'Calm thing', priority: 3, dueDate: isoDay(6) });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'upcoming'));
  await expect(taskRow(page, 'Calm thing')).toBeVisible();
  // Every day header has a task under it (there used to be 14 headers, most of them empty).
  const empty = await page.locator('.task-group').evaluateAll((gs) => gs.filter((g) => g.querySelector('.group-title') && !g.querySelector('.task-row')).length);
  expect(empty).toBe(0);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/upcoming-mobile.png` });

});
