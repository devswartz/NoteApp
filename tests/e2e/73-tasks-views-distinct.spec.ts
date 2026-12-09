// Today, Upcoming and My Tasks are three different views (docs/design/tasks-page.md §4.1–4.3):
//   Today: overdue + due today (the only one with an Overdue group);
//   Upcoming: tomorrow through 14 days ahead, one group per day, a week strip, no Overdue or Today;
//   My Tasks: everything that's mine by workspace, then notebook › page, undated included, no date headers.
// The panel's counts are what each view lists. With E2E_SHOTS=<dir> it saves view-today/upcoming/my.png there.
import { expect, test, type Page } from '@playwright/test';
import { SHOT, api, createPage, createTask, createTeam, createUser, isoDay, listTasks, signInContext, taskRow, tasksUrl } from './helpers.ts';

const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) {
    await page.mouse.move(700, 880);
    await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, ...SHOT });
  }
};
const panelCount = (page: Page, view: RegExp) => page.locator('.sb-item', { hasText: view }).locator('.sb-badge');
const groupTitles = (page: Page) => page.locator('.task-group .group-title').allInnerTexts();

test('Today, Upcoming and My Tasks each show their own set; the panel counts match', async ({ page, context, request }) => {
  if (process.env.E2E_SHOTS) await context.addInitScript(() => localStorage.setItem('noteapp.theme', 'light'));
  const me = await createUser(request, 'Vera Views');
  const mate = await createUser(request, 'Otto Other');
  const work = await createTeam(request, me, [{ user: mate, role: 'member' }], 'Harbour Works');
  // A new account's welcome tasks would change the numbers.
  for (const ws of [me.wsId, work]) for (const t of await listTasks(request, me, ws)) await api(request, 'DELETE', `/tasks/${t.id}`, me.token);
  const rota = await createPage(request, me, { wsId: work, notebook: 'Ops', page: 'Rota' });
  const mk = (title: string, f: Record<string, unknown> = {}, ws = me.wsId) => createTask(request, me, ws, { title, ...f });
  await mk('Pay the overdue bill', { dueDate: isoDay(-2), priority: 1 });
  await mk('Water the plants', { dueDate: isoDay(0) });
  await mk('Pack for the trip', { dueDate: isoDay(1) });
  await mk('Dentist appointment', { dueDate: isoDay(5), priority: 2 });
  await mk('Renew passport', { dueDate: isoDay(20) });
  await mk('Sort the photo archive');
  await mk('Check the crane rota', { pageId: rota.pageId, dueDate: isoDay(3) }, work);
  await mk('Order rope', {}, work);
  await createTask(request, mate, work, { title: 'Mate’s own job', assigneeId: mate.id, dueDate: isoDay(2) });
  await signInContext(context, me);

  // Today: Overdue, then Today; nothing later.
  await page.goto(tasksUrl(me.wsId, 'today'));
  await expect(taskRow(page, 'Water the plants')).toBeVisible();
  await expect(taskRow(page, 'Pay the overdue bill')).toBeVisible();
  await expect(taskRow(page, 'Pack for the trip')).toHaveCount(0);
  expect((await groupTitles(page))[0]).toMatch(/^Overdue/);
  await expect(page.locator('.task-row')).toHaveCount(2);
  await expect(panelCount(page, /^Today/)).toHaveText('2');
  await shot(page, 'view-today');

  // Upcoming: tomorrow first, one group per day with tasks; no Overdue, no Today, nothing past 14 days, only mine.
  await page.locator('.sb-item', { hasText: /^Upcoming/ }).click();
  await expect(taskRow(page, 'Pack for the trip')).toBeVisible();
  await expect(taskRow(page, 'Dentist appointment')).toBeVisible();
  await expect(taskRow(page, 'Check the crane rota')).toBeVisible();
  for (const title of ['Pay the overdue bill', 'Water the plants', 'Renew passport', 'Sort the photo archive', 'Mate’s own job'])
    await expect(taskRow(page, title)).toHaveCount(0);
  const upcoming = await groupTitles(page);
  expect(upcoming[0]).toMatch(/^Tomorrow/);
  expect(upcoming.some((t) => /Overdue|Today/.test(t))).toBe(false);
  expect(upcoming).toHaveLength(3);
  // Me is locked here too, as in Today and My Tasks.
  await expect(page.locator('.filter-chip.is-locked[data-filter="me"]')).toBeVisible();
  await expect(page.getByTestId('week-strip').locator('.week-day')).toHaveCount(14);
  await expect(page.getByTestId('week-strip').locator('.week-day.has-tasks')).toHaveCount(3);
  await expect(page.locator('.task-row')).toHaveCount(3);
  await expect(panelCount(page, /^Upcoming/)).toHaveText('3');
  await shot(page, 'view-upcoming');

  // My Tasks: by workspace, then notebook › page; undated tasks in; dates inline, no date headers.
  await page.locator('.sb-item', { hasText: /^My Tasks/ }).click();
  await expect(taskRow(page, 'Sort the photo archive')).toBeVisible();
  await expect(taskRow(page, 'Order rope')).toBeVisible();
  await expect(taskRow(page, 'Renew passport')).toBeVisible();
  await expect(taskRow(page, 'Mate’s own job')).toHaveCount(0);
  await expect(page.locator('.group-workspace')).toHaveCount(2);
  await expect(page.locator('.group-workspace', { hasText: 'Harbour Works' })).toBeVisible();
  const mine = await groupTitles(page);
  expect(mine.some((t) => /^(Overdue|Today|Tomorrow)/.test(t))).toBe(false);
  expect(mine.some((t) => t.startsWith('Ops › Rota'))).toBe(true);
  // Inside a group: by due date (undated last), then priority.
  const personal = page.locator('.task-group', { has: taskRow(page, 'Sort the photo archive') }).locator('.task-title');
  await expect(personal).toHaveText(['Pay the overdue bill', 'Water the plants', 'Pack for the trip', 'Dentist appointment', 'Renew passport', 'Sort the photo archive']);
  await expect(taskRow(page, 'Pay the overdue bill').locator('.due-overdue')).toBeVisible();
  await expect(page.locator('.task-row')).toHaveCount(8);
  await expect(panelCount(page, /^My Tasks/)).toHaveText('8');
  await shot(page, 'view-my');

  // Groups collapse, and stay collapsed after a reload.
  const rotaGroup = page.locator('.task-group', { has: page.locator('.group-title', { hasText: 'Ops › Rota' }) });
  await rotaGroup.locator('.group-fold').click();
  await expect(taskRow(page, 'Check the crane rota')).toHaveCount(0);
  await page.reload();
  await expect(taskRow(page, 'Order rope')).toBeVisible();
  await expect(taskRow(page, 'Check the crane rota')).toHaveCount(0);
  await rotaGroup.locator('.group-fold').click();
  await expect(taskRow(page, 'Check the crane rota')).toBeVisible();
});
