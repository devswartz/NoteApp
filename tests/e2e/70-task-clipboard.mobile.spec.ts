// Phone: long-press a task line to start selecting lines; taps toggle; the bulk bar sits at the bottom. With SHOTS=1 it
// also writes docs/design/screens/task-p3-notes-mobile.png.
import { expect, test } from '@playwright/test';
import { SHOT, addInlineTask, createPage, createUser, eventually, listTasks, openPage, signInContext, taskRef } from './helpers.ts';

test('phone: long-press a task line selects it (selection mode), a tap adds another, Delete trashes both with Undo', async ({ page, context, request }) => {
  const user = await createUser(request, 'Pia Phone');
  const { pageId } = await createPage(request, user, { page: 'Groceries' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addInlineTask(page, 'Buy milk');
  // The next ones: Enter in a task's title starts the next task.
  await taskRef(page, 'Buy milk').locator('.task-ref-title').click();
  for (const t of ['Buy bread', 'Buy eggs']) {
    await page.locator('.task-ref-title:focus').press('End');
    await page.locator('.task-ref-title:focus').press('Enter');
    await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
    await page.locator('.task-ref-title:focus').fill(t);
  }
  await page.locator('.task-ref-title:focus').blur();
  await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).length === 3, 'three linked');

  // Long-press (touch held ~0.5 s).
  const inner = taskRef(page, 'Buy milk').locator('.task-ref-inner').first();
  const box = (await inner.boundingBox())!;
  const touch = { identifier: 1, clientX: box.x + 40, clientY: box.y + box.height / 2 };
  await inner.dispatchEvent('touchstart', { touches: [touch], changedTouches: [touch], targetTouches: [touch] });
  await page.waitForTimeout(650);
  await inner.dispatchEvent('touchend', { touches: [], changedTouches: [touch], targetTouches: [] });
  const bar = page.getByRole('toolbar', { name: 'Selected tasks' });
  await expect(bar).toContainText('1 task');
  await expect(taskRef(page, 'Buy milk')).toHaveClass(/is-picked/);

  // In selection mode a tap on a line toggles it (no keyboard, no completing).
  await taskRef(page, 'Buy eggs').locator('.task-ref-title').tap({ force: true }); // the line's items are inert
  await expect(bar).toContainText('2 tasks');
  if (process.env.SHOTS) await page.screenshot({ path: 'docs/design/screens/task-p3-notes-mobile.png', ...SHOT });

  await bar.getByRole('button', { name: 'More' }).tap();
  await page.getByRole('menuitem', { name: 'Delete' }).tap();
  await expect(taskRef(page, 'Buy milk')).toHaveCount(0);
  await expect(taskRef(page, 'Buy bread')).toBeVisible();
  await page.locator('.toast').filter({ hasText: '2 tasks moved to Trash' }).getByRole('button', { name: 'Undo' }).tap();
  await expect(taskRef(page, 'Buy milk')).toBeVisible();
  await expect(taskRef(page, 'Buy eggs')).toBeVisible();
});
