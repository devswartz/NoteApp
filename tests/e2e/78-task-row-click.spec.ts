// One click on a task line in a note, beside or under its title (not on the title itself), puts the caret in the title at
// that point, ready to type; the line isn't selected as a block (src/editor/TaskRef.tsx, the row's onMouseDown).
import { expect, test } from '@playwright/test';
import { addInlineTask, createPage, createUser, openPage, signInContext } from './helpers.ts';

test('one click beside or under a task title puts the caret in the title', async ({ page, context, request }) => {
  const user = await createUser(request, 'Rowan Row');
  const { pageId } = await createPage(request, user);
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  const id = await (await addInlineTask(page, 'Call the bank')).first().getAttribute('data-task-id');
  const task = page.locator(`.task-ref[data-task-id="${id}"]`); // by id: the title changes below
  const title = task.locator('.task-ref-title');
  const caret = () => title.evaluate((el) => (document.activeElement === el ? (el as HTMLTextAreaElement).selectionStart : -1));

  // The gap between the tick and the title: the caret at the start.
  const tb = (await title.boundingBox())!;
  await page.mouse.click(tb.x - 3, tb.y + tb.height / 2);
  await expect(title).toBeFocused();
  expect(await caret()).toBe(0);
  await expect(task).not.toHaveClass(/is-selected/);
  await page.keyboard.type('X');
  await expect(title).toHaveValue('XCall the bank');

  // The strip under the title, right of its text: the caret at the end.
  await page.keyboard.press('Escape');
  await expect(title).not.toBeFocused();
  const ib = (await task.locator('> .task-ref-inner').first().boundingBox())!;
  await page.mouse.click(tb.x + tb.width - 10, ib.y + ib.height - 2);
  await expect(title).toBeFocused();
  expect(await caret()).toBe('XCall the bank'.length);
  await expect(task).not.toHaveClass(/is-selected/);
});
