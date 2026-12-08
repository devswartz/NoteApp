// Tasks page quick fixes: leaving a saved view clears its filters, Upcoming lists only days with tasks, saved views
// reorder (drag in the Tasks panel, or Move up / Move down in the view's menu). With E2E_SHOTS=<dir> it also saves screenshots.
import { expect, test } from '@playwright/test';
import { api, createTask, createUser, isoDay, ribbon, signInContext, taskRow, tasksUrl, SHOT } from './helpers.ts';

const shot = (name: string) => (process.env.E2E_SHOTS ? { path: `${process.env.E2E_SHOTS}/${name}.png`, ...SHOT } : undefined);
const view = (name: string, priority?: string) => ({ name, query: { filters: priority ? { priority: { values: [priority], not: false } } : {}, sort: 'due', group: 'none' } });

test('a saved view’s filters clear when you leave it; Upcoming has no empty days; saved views reorder', async ({ page, context, request }) => {
  const user = await createUser(request, 'Quinn Quick');
  await createTask(request, user, user.wsId, { title: 'Urgent thing', priority: 1, dueDate: isoDay(2) });
  await createTask(request, user, user.wsId, { title: 'Calm thing', priority: 3, dueDate: isoDay(5) });
  const urgent = await api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/task-views`, user.token, view('Urgent only', '1'));
  await api(request, 'POST', `/workspaces/${user.wsId}/task-views`, user.token, view('Second view'));
  await api(request, 'POST', `/workspaces/${user.wsId}/task-views`, user.token, view('Third view'));
  await signInContext(context, user);

  // Saved view → My Tasks: the view's filters are gone.
  await page.goto(`/w/${user.wsId}/tasks/all?view=${urgent.id}`);
  await expect(taskRow(page, 'Urgent thing')).toBeVisible();
  await expect(taskRow(page, 'Calm thing')).toHaveCount(0);
  await page.getByRole('link', { name: /^My Tasks/ }).click();
  await expect(taskRow(page, 'Calm thing')).toBeVisible();
  await expect(taskRow(page, 'Urgent thing')).toBeVisible();
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await expect(taskRow(page, 'Calm thing')).toBeVisible();

  // Upcoming: one header per day that has tasks.
  await page.goto(tasksUrl(user.wsId, 'upcoming'));
  await expect(taskRow(page, 'Calm thing')).toBeVisible();
  // Every day header has a task under it (there used to be 14 headers, most of them empty).
  const empty = await page.locator('.task-group').evaluateAll((gs) => gs.filter((g) => g.querySelector('.group-title') && !g.querySelector('.task-row')).length);
  expect(empty).toBe(0);
  if (process.env.E2E_SHOTS) {
    await expect(ribbon(page)).toBeVisible();
    await page.screenshot(shot('upcoming')!);
  }

  // Reorder: drag the third view onto the first; then Move down from the menu.
  const names = () => page.locator('.sb-item[data-view-id] .truncate').allTextContents();
  await expect.poll(names).toEqual(['Urgent only', 'Second view', 'Third view']);
  await page.locator('.sb-item[data-view-id]', { hasText: 'Third view' }).dragTo(page.locator('.sb-item[data-view-id]', { hasText: 'Urgent only' }), { targetPosition: { x: 40, y: 3 } });
  await expect.poll(names).toEqual(['Third view', 'Urgent only', 'Second view']);
  await page.reload();
  await expect.poll(names).toEqual(['Third view', 'Urgent only', 'Second view']);
  await page.locator('.sb-item[data-view-id]', { hasText: 'Third view' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move down' }).click();
  await expect.poll(names).toEqual(['Urgent only', 'Third view', 'Second view']);
});
