// Screenshots for docs/design/screens/task-p3-*.png (task-model phase 3 in notes). Only with SHOTS=1:
//   SHOTS=1 E2E_BASE_URL=http://127.0.0.1:<port> npx playwright test tests/e2e/70-task-p3-shots --project=chromium
import { expect, test, type Page } from '@playwright/test';
import { SHOT, addInlineTask, api, createPage, createUser, eventually, firstEditor, isoDay, listTasks, openPage, settleCaret, signInContext, taskRef } from './helpers.ts';
import { stubClipboard } from './clipboard.ts';

test.skip(!process.env.SHOTS, 'screenshots only on request (SHOTS=1)');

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

async function lineMenu(page: Page, title: string, item: string) {
  const line = taskRef(page, title);
  await line.locator('.task-ref-inner').first().hover();
  await line.getByRole('button', { name: /More: cut, copy/ }).first().click();
  await page.getByRole('menuitem').filter({ has: page.locator('.menu-label', { hasText: new RegExp(`^${item}$`) }) }).click();
}

test('notes: subtasks vs checklist, a link chip, a cut line, two lines picked with the bulk bar', async ({ page, context, request }) => {
  const user = await createUser(request, 'Dana Designer');
  const { pageId } = await createPage(request, user, { page: 'Offsite plan', notebook: 'Work' });
  await stubClipboard(page);
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await firstEditor(page).click();
  await settleCaret(page);
  await page.keyboard.type('Before Friday, check ');
  await addTasks(page, ['Draft the budget', 'Book venue for offsite', 'Send the invoices', 'Call supplier about steel']);

  // Two subtasks (real tasks) and a checklist (light lines) under the first task.
  const plan = taskRef(page, 'Draft the budget');
  await plan.locator('.task-ref-inner').first().hover();
  await plan.getByRole('button', { name: 'Add subtask under this task' }).click();
  await page.locator('.task-ref-title:focus').fill('Collect last year’s numbers');
  await page.locator('.task-ref-title:focus').press('Enter');
  await page.locator('.task-ref-title:focus').fill('Ask finance for the forecast');
  await page.locator('.task-ref-title:focus').press('Escape');
  await plan.locator('.task-ref-inner').first().hover();
  await plan.getByRole('button', { name: 'Add checklist under this task' }).first().click();
  await page.keyboard.type('Agenda');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Slides');
  await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Ask finance for the forecast'), 'subtasks saved');
  const sub = (await listTasks(request, user)).find((t) => t.title === 'Ask finance for the forecast')!;
  await api(request, 'PATCH', `/tasks/${sub.id}`, user.token, { dueDate: isoDay(2) });

  // A link chip to a task, in a line of text.
  await lineMenu(page, 'Send the invoices', 'Copy link');
  await page.locator('.ProseMirror p', { hasText: 'Before Friday' }).click();
  await page.keyboard.press('End');
  await settleCaret(page);
  await page.keyboard.press('ControlOrMeta+v');
  await expect(page.locator('.ProseMirror .task-link')).toBeVisible();

  await lineMenu(page, 'Book venue for offsite', 'Cut');
  await taskRef(page, 'Send the invoices').getByRole('checkbox', { name: 'Complete task' }).click({ modifiers: ['ControlOrMeta'] });
  await taskRef(page, 'Call supplier about steel').getByRole('checkbox', { name: 'Select task' }).click({ modifiers: ['Shift'] });
  await expect(page.getByRole('toolbar', { name: 'Selected tasks' })).toContainText('2 tasks');
  await page.mouse.move(5, 500);
  await page.waitForTimeout(300);
  await page.screenshot({ path: 'docs/design/screens/task-p3-notes.png', ...SHOT });
  // The line's menu.
  await taskRef(page, 'Draft the budget').locator('.task-ref-inner').first().hover();
  await taskRef(page, 'Draft the budget').getByRole('button', { name: /More: cut, copy/ }).first().click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: 'docs/design/screens/task-p3-notes-menu.png', ...SHOT });
});
