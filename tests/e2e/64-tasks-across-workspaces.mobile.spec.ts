// Unified workspaces, chunk D, on a phone (iPhone 13): one task list across workspaces, workspace chips that scroll
// sideways without widening the page, one-line workspace labels on rows, quick add's workspace and audience.
// With SCREENS=1 it also saves docs/design/screens/task-filter-mobile.png.
import { expect, test } from '@playwright/test';
import { api, createTask, createTeam, createUser, isoDay, signInContext, taskRow, tasksUrl, wsChips, SHOT } from './helpers.ts';

test('mobile: workspace chips scroll sideways and narrow the one task list; quick add picks the workspace', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Mona Mobile');
  const harbour = await createTeam(request, owner, [], 'Harbour Maintenance Crew');
  const choir = await createTeam(request, owner, [], 'Saturday Choir Committee');
  await createTeam(request, owner, [], 'Allotment Society');
  await createTask(request, owner, owner.wsId, { title: 'Renew passport', dueDate: isoDay(0), audience: 'private' });
  await createTask(request, owner, harbour, { title: 'Grease the winch', dueDate: isoDay(0), audience: 'workspace' });
  await createTask(request, owner, choir, { title: 'Print the hymn sheets', dueDate: isoDay(0), audience: 'workspace' });

  await signInContext(context, owner);
  await page.goto(tasksUrl(owner.wsId, 'today'));
  await expect(taskRow(page, 'Renew passport')).toBeVisible();
  await expect(taskRow(page, 'Grease the winch')).toBeVisible();
  await expect(taskRow(page, 'Print the hymn sheets')).toBeVisible();

  // The chips scroll inside the filter strip; the page itself never scrolls sideways.
  const chips = wsChips(page);
  await expect(chips).toBeVisible();
  const { scroll, client } = await page.locator('.tv-strip').evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(scroll).toBeGreaterThan(client);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // A row's workspace label stays on one line.
  const label = taskRow(page, 'Grease the winch').getByTestId('task-ws-label');
  await expect(label).toHaveText('Harbour Maintenance Crew');
  const box = await label.boundingBox();
  expect(box!.height).toBeLessThan(24);
  if (process.env.SCREENS) await page.screenshot({ path: 'docs/design/screens/task-filter-mobile.png', ...SHOT });

  // Narrow to the choir (scrolled into view by the tap).
  await chips.getByRole('button', { name: 'Saturday Choir Committee' }).tap();
  await expect(taskRow(page, 'Renew passport')).toHaveCount(0);
  await expect(taskRow(page, 'Grease the winch')).toHaveCount(0);
  await expect(taskRow(page, 'Print the hymn sheets')).toBeVisible();

  // Quick add from the tab bar: with one workspace chosen, a new task goes there, for "Only us".
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Add task' }).tap();
  const qa = page.getByRole('dialog', { name: 'Quick add task' });
  await expect(qa.getByTestId('qa-ws-name')).toHaveText('Saturday Choir Committee');
  await expect(qa.getByTestId('qa-audience')).toHaveText('Only us');
  await qa.locator('.qa-input').fill('Book the hall today');
  await qa.getByRole('button', { name: 'Add task' }).tap();
  await expect(taskRow(page, 'Book the hall')).toBeVisible();
  // (The row shows before the server has it.)
  await expect
    .poll(async () => (await api<{ title: string; audience?: string }[]>(request, 'GET', `/workspaces/${choir}/tasks`, owner.token)).find((t) => t.title === 'Book the hall')?.audience)
    .toBe('private');

  // Remembered after a reload.
  await page.reload();
  await expect(taskRow(page, 'Print the hymn sheets')).toBeVisible();
  await expect(taskRow(page, 'Renew passport')).toHaveCount(0);
  await chips.getByRole('button', { name: 'All workspaces' }).tap();
  await expect(taskRow(page, 'Renew passport')).toBeVisible();
});
