// The ribbon's Task menu in a note (docs/design/notes-task-dropdown.md): "Select tasks" selection mode with a bulk
// Complete, "Show completed tasks" per page, and "Open in Tasks". With SHOTS=1 the last test also writes
// docs/design/screens/notes-task-dropdown.png (the menu open over a page).
import { expect, test, type Page } from '@playwright/test';
import { SHOT, addInlineTask, createPage, createUser, eventually, listTasks, openPage, ribbon, signInContext, taskRef, taskRow } from './helpers.ts';

/** Several tasks in a row (Enter in a task's title starts the next one), then out of task mode. */
async function addTasks(page: Page, titles: string[]) {
  await addInlineTask(page, titles[0]);
  const first = taskRef(page, titles[0]).locator('.task-ref-title');
  await first.click();
  await first.press('End');
  for (const t of titles.slice(1)) {
    await page.locator('.task-ref-title:focus').press('Enter');
    await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
    await page.locator('.task-ref-title:focus').fill(t);
  }
  await page.locator('.task-ref-title:focus').press('ArrowDown');
}

/** Opens the Task menu (the arrow beside the ribbon's Task button) and picks an item. */
async function taskMenu(page: Page, item: string | RegExp) {
  await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
  await page.locator('.rb-task-menu').getByRole(typeof item === 'string' && item.startsWith('Show') ? 'menuitemcheckbox' : 'menuitem', { name: item }).click();
}

test.describe('notes: the Task menu', () => {
  test('Select tasks: no select boxes, round ticks stay, clicks anywhere pick lines, Complete completes them, Esc ends it', async ({ page, context, request }) => {
    const user = await createUser(request, 'Sela Select');
    const { pageId } = await createPage(request, user, { page: 'Launch' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Alpha', 'Beta', 'Gamma']);
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 3, 'three on the page');

    await taskMenu(page, 'Select tasks');
    const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
    await expect(bar).toContainText('Click tasks to select them');
    // Suggestions spec "Selectable Task": no select box; the round tick stays as it is; each line is a card with a 2px
    // accent outline and the pointing-hand cursor; its own controls are inert (a click lands on the line).
    await expect(page.getByRole('checkbox', { name: 'Select task' })).toHaveCount(0);
    await expect(taskRef(page, 'Beta').locator('.task-check')).toBeVisible();
    await expect(taskRef(page, 'Beta').locator('.task-ref-inner')).toHaveCSS('cursor', 'pointer');
    await expect(taskRef(page, 'Beta').locator('.task-ref-inner')).toHaveCSS('outline-width', '2px');
    await expect(taskRef(page, 'Beta').locator('.task-ref-inner')).toHaveCSS('outline-style', 'solid');

    // A click anywhere on a line (its title, even its tick) picks it, and nothing gets typed or completed.
    await taskRef(page, 'Alpha').locator('.task-ref-title').click({ force: true });
    await taskRef(page, 'Gamma').locator('.task-ref-title').click({ force: true });
    await taskRef(page, 'Beta').locator('.task-check').click({ force: true });
    await expect(taskRef(page, 'Beta')).toHaveClass(/is-picked/);
    await taskRef(page, 'Beta').locator('.task-check').click({ force: true }); // a second click unpicks it
    await expect(taskRef(page, 'Beta')).not.toHaveClass(/is-picked/);
    await expect(bar).toContainText('2 tasks');
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/web-page-select-mode.png` });
    await expect(taskRef(page, 'Alpha')).toHaveClass(/is-picked/);
    await expect(taskRef(page, 'Beta')).not.toHaveClass(/is-picked/);
    await expect(page.locator('.task-ref-title:focus')).toHaveCount(0);

    await bar.getByRole('button', { name: 'Complete' }).click();
    await eventually(
      () => listTasks(request, user),
      (ts) => ts.find((t) => t.title === 'Alpha')?.status === 'done' && ts.find((t) => t.title === 'Gamma')?.status === 'done' && ts.find((t) => t.title === 'Beta')?.status === 'open',
      'Alpha and Gamma done, Beta open',
    );
    // Still selecting (for the next pick) until Done or Esc.
    await expect(bar).toContainText('Click tasks to select them');
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await expect(page.getByRole('checkbox', { name: 'Select task' })).toHaveCount(0);
  });

  test('Show completed tasks is a per-page toggle that sticks; Open in Tasks lists this page’s tasks', async ({ page, context, request }) => {
    const user = await createUser(request, 'Hana Hide');
    const { pageId } = await createPage(request, user, { page: 'Chores' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Finished thing', 'Open thing']);
    await taskRef(page, 'Finished thing').getByRole('checkbox', { name: 'Complete task' }).click();
    await eventually(() => listTasks(request, user), (ts) => ts.find((t) => t.title === 'Finished thing')?.status === 'done', 'completed');

    await taskMenu(page, 'Show completed tasks');
    await expect(taskRef(page, 'Finished thing')).toBeHidden();
    await expect(taskRef(page, 'Open thing')).toBeVisible();
    // Remembered for this page.
    await openPage(page, user.wsId, pageId);
    await expect(taskRef(page, 'Open thing')).toBeVisible();
    await expect(taskRef(page, 'Finished thing')).toBeHidden();
    await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
    await expect(page.locator('.rb-task-menu').getByRole('menuitemcheckbox', { name: 'Show completed tasks' })).toHaveAttribute('aria-checked', 'false');
    await page.locator('.rb-task-menu').getByRole('menuitemcheckbox', { name: 'Show completed tasks' }).click();
    await expect(taskRef(page, 'Finished thing')).toBeVisible();

    await taskMenu(page, 'Open in Tasks');
    await expect(page).toHaveURL(/\/tasks\/all\?page=/);
    await expect(taskRow(page, 'Open thing')).toBeVisible();
  });

  test('screenshot: the Task menu open over a page', async ({ page, context, request }) => {
    test.skip(!process.env.SHOTS, 'screenshots only on request (SHOTS=1)');
    const user = await createUser(request, 'Dana Designer');
    const { pageId } = await createPage(request, user, { page: 'Offsite plan', notebook: 'Work' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Draft the budget', 'Book venue for offsite', 'Send the invoices']);
    await taskRef(page, 'Book venue for offsite').locator('.task-ref-title').click();
    await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
    const menu = page.locator('.rb-task-menu');
    await expect(menu).toBeVisible();
    const r = (await ribbon(page).boundingBox())!;
    const m = (await menu.boundingBox())!;
    await page.screenshot({
      path: 'docs/design/screens/notes-task-dropdown.png',
      clip: { x: Math.max(0, m.x - 260), y: r.y, width: Math.min(900, m.width + 620), height: m.y + m.height - r.y + 24 },
      ...SHOT,
    });
  });
});
