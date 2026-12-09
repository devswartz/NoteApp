// Tasks page phases C and D on phones (docs/design/tasks-page.md §6): a long press starts selection mode; the bar
// offers Complete · Due · Assign · Move · ⋯ (Cut, Copy, Detach, … Delete); the top bar's ⋯ offers Paste once tasks are
// cut. With E2E_SHOTS=<dir> it also saves task-p3-tasks-mobile-select.png there.
import { expect, test } from '@playwright/test';
import { SHOT, createUser, signInContext, taskRow, tasksUrl } from './helpers.ts';
import { seedTasks } from './tasksSeed.ts';

test('phone: long press selects, the bar moves, cuts and deletes; Paste in the top bar', async ({ page, context, request }) => {
  if (process.env.E2E_SHOTS) await context.addInitScript(() => localStorage.setItem('noteapp.theme', 'light'));
  const user = await createUser(request, 'Pip Phone');
  await seedTasks(request, user);
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'my'));
  const row = taskRow(page, 'Renew domain certificates');
  await expect(row).toBeVisible();
  // A long press (touch) selects the row and shows the round checks.
  await row.scrollIntoViewIfNeeded();
  const box = (await row.locator('.task-title').boundingBox())!;
  const cdp = await context.newCDPSession(page);
  const at = { x: box.x + 20, y: box.y + box.height / 2 };
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
  await page.waitForTimeout(700);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  const bar = page.getByRole('toolbar', { name: 'Bulk actions' });
  await expect(bar).toContainText('1 selected');
  await expect(row).toHaveClass(/is-selected/);
  // The press's own click didn't reach the tick that slid under the finger.
  await expect(row).not.toHaveClass(/is-done|is-lingering/);
  // A tap now toggles another row.
  await taskRow(page, 'Sort the photo archive').locator('.task-title').tap({ force: true }); // row items are inert while selecting
  await expect(bar).toContainText('2 selected');
  await expect(bar.getByRole('button', { name: /Move/ })).toBeVisible();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/task-p3-tasks-mobile-select.png`, ...SHOT });
  // ⋯ holds Cut, Copy, Delete and the rest.
  await bar.locator('.bulk-more').tap();
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Cut' }).tap();
  await expect(row).toHaveClass(/is-cut/);
  // The top bar's ⋯ offers Paste.
  await page.getByRole('button', { name: 'View options' }).tap();
  await expect(page.getByRole('menuitem', { name: /^Paste 2 tasks/ })).toBeVisible();
});
