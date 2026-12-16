// Task rows act in place, "Select tasks" mode, and the app / Tasks / Notes / notebooks reopening where you left off
// (kept on this device).
import { expect, test } from '@playwright/test';
import { SHOT, api, createPage, createTask, createUser, isoDay, openNotebookPicker, openTaskRow, pageUrl, ribbon, signInContext, taskRow, tasksUrl } from './helpers.ts';

const shots = process.env.E2E_SHOTS;

test('row items act in place; only the open button opens the panel; Select tasks mode', async ({ page, context, request }) => {
  const user = await createUser(request, 'Ines Inline');
  for (const t of ['Inline A', 'Inline B', 'Inline C']) await createTask(request, user, user.wsId, { title: t, dueDate: isoDay(0) });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  const sheet = page.getByRole('dialog', { name: 'Task details' });

  // The due chip opens the date menu at the chip, not the panel.
  await taskRow(page, 'Inline A').locator('.chip-due').click();
  await expect(page.getByRole('menuitem', { name: /Tomorrow/ })).toBeVisible();
  await expect(sheet).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/tasks-inline-due.png`, ...SHOT });
  await page.getByRole('menuitem', { name: /Tomorrow/ }).click();
  await expect(taskRow(page, 'Inline A').locator('.chip-due')).toContainText('Tomorrow');
  await expect(sheet).toHaveCount(0);

  // The title renames in place.
  await taskRow(page, 'Inline B').locator('.task-title').click();
  const rename = page.locator('.task-row input, .task-row textarea').first();
  await expect(rename).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // A click on the row's own empty space opens the panel (docs/design/task-row-click.md), as does the open button.
  await taskRow(page, 'Inline C').dispatchEvent('click');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await openTaskRow(page, 'Inline C');
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  // Select tasks: the bar stays with nothing picked; a click anywhere on a row picks it; Done ends it.
  await ribbon(page).getByRole('button', { name: 'Select tasks' }).click();
  const bar = page.getByRole('toolbar', { name: 'Bulk actions' });
  await expect(bar).toContainText('Click tasks to select them');
  // Suggestions spec "Selectable Task": no select box in select mode; the round tick stays a round tick; every row is a
  // card with a 2px accent outline and the plain arrow cursor.
  await expect(page.locator('.task-row .task-select')).toHaveCount(0);
  await expect(taskRow(page, 'Inline A').locator('.task-check')).toBeVisible();
  await expect(taskRow(page, 'Inline A')).toHaveCSS('cursor', 'default');
  await expect(taskRow(page, 'Inline A')).toHaveCSS('outline-width', '2px');
  await expect(taskRow(page, 'Inline A')).toHaveCSS('outline-style', 'solid');
  await taskRow(page, 'Inline B').click();
  await expect(taskRow(page, 'Inline B')).toHaveClass(/\bis-selected\b/);
  await taskRow(page, 'Inline B').click(); // a second click unpicks it
  await expect(taskRow(page, 'Inline B')).not.toHaveClass(/\bis-selected\b/);
  await taskRow(page, 'Inline A').locator('.task-title').click({ force: true });
  await taskRow(page, 'Inline C').locator('.chip-due').click({ force: true });
  await expect(bar).toContainText('2 selected');
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: /Tomorrow/ })).toHaveCount(0);
  if (shots) await page.screenshot({ path: `${shots}/tasks-select-mode.png`, ...SHOT });
  await bar.getByRole('button', { name: 'Done' }).click();
  await expect(bar).toHaveCount(0);
  await expect(taskRow(page, 'Inline A')).not.toHaveClass(/\bis-selected\b/);
});

test('the app, Tasks and Notes reopen where you left off; notebooks open per the Opening setting', async ({ page, context, request }) => {
  const user = await createUser(request, 'Rhea Reopen');
  const nb = await createPage(request, user, { notebook: 'Reopen Notebook', page: 'First page' });
  const { id: second } = await api<{ id: string }>(request, 'POST', `/sections/${nb.sectionId}/pages`, user.token, { title: 'Second page' });
  const other = await createPage(request, user, { notebook: 'Other Notebook', page: 'Elsewhere' });
  await createTask(request, user, user.wsId, { title: 'Later task', dueDate: isoDay(3) });
  await signInContext(context, user);

  // Tasks: the last view used (Upcoming), not Today.
  await page.goto(tasksUrl(user.wsId, 'upcoming'));
  await expect(taskRow(page, 'Later task')).toBeVisible();
  await page.goto(`/w/${user.wsId}`);
  await expect(page).toHaveURL(/\/tasks\/upcoming/);

  // Notes: the last page open; the app reopens in Notes when that was last.
  await page.goto(pageUrl(user.wsId, second));
  await expect(page.locator('.canvas-box').first()).toBeVisible();
  await page.goto(tasksUrl(user.wsId, 'today'));
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: 'Notes', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/p/${second}`));
  await expect(page.locator('.canvas-box').first()).toBeVisible(); // the page is up (and its place remembered) before reloading
  await page.goto(`/w/${user.wsId}`);
  await expect(page).toHaveURL(new RegExp(`/p/${second}`));

  // A notebook reopens to its last page (the default); "First page" and "Notebook overview" per the setting.
  await page.goto(pageUrl(user.wsId, other.pageId));
  await expect(page.locator('.canvas-box').first()).toBeVisible();
  const openNotebook = async () => {
    const menu = await openNotebookPicker(page);
    await menu.getByText('Reopen Notebook', { exact: true }).click();
  };
  await openNotebook();
  await expect(page).toHaveURL(new RegExp(`/p/${second}`));

  await page.goto(`/w/${user.wsId}/settings?s=opening`);
  const opening = page.getByTestId('notebook-open');
  await expect(opening.getByRole('radio', { name: /Last page I had open/ })).toBeChecked();
  await opening.getByRole('radio', { name: /First page/ }).check();
  if (shots) await page.screenshot({ path: `${shots}/settings-opening.png`, ...SHOT });
  await page.reload();
  await expect(page.getByTestId('notebook-open').getByRole('radio', { name: /First page/ })).toBeChecked();
  await page.goto(pageUrl(user.wsId, other.pageId));
  await openNotebook();
  await expect(page).toHaveURL(new RegExp(`/p/${nb.pageId}`));

  await page.goto(`/w/${user.wsId}/settings?s=opening`);
  await page.getByTestId('notebook-open').getByRole('radio', { name: /Notebook overview/ }).check();
  await page.goto(pageUrl(user.wsId, second));
  await openNotebook();
  await expect(page).toHaveURL(new RegExp(`/notes\\?nb=${nb.notebookId}`));
});
