// Phone: the toast after a batch edit sits above the bulk bar (never over Done), and the top bar's Undo / Redo take the
// batch back and re-apply it.
import { expect, test } from '@playwright/test';
import { addInlineTask, createPage, createUser, eventually, listTasks, openPage, signInContext, taskRef } from './helpers.ts';

test('phone: toast above the bar; Undo and Redo act on the batch', async ({ page, context, request }) => {
  const user = await createUser(request, 'Pia Phone');
  const { pageId } = await createPage(request, user, { page: 'Errands' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addInlineTask(page, 'Post office');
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
  await taskRef(page, 'Post office').locator('.task-ref-title').tap({ force: true });
  await taskRef(page, 'Pharmacy').locator('.task-ref-title').tap({ force: true });
  await bar.getByRole('button', { name: 'Complete' }).tap();
  const statuses = (s: string) => eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.pageId === pageId).every((t) => t.status === s), s);
  await statuses('done');

  const toast = page.locator('.toast', { hasText: 'Completed · 2 tasks' });
  await expect(async () => {
    const t = (await toast.boundingBox())!;
    const b = (await bar.boundingBox())!;
    expect(t.y + t.height).toBeLessThanOrEqual(b.y);
  }).toPass();
  await bar.getByRole('button', { name: 'Done' }).tap();
  await toast.getByRole('button', { name: 'Dismiss' }).tap();

  await page.getByRole('button', { name: 'Undo', exact: true }).tap();
  await statuses('open');
  await page.getByRole('button', { name: 'Redo', exact: true }).tap();
  await statuses('done');
});
