// Dragging a task line inside a box (src/editor/lineDrop.ts, rules in docs/design/drag-drop-rules.md): the pointer's height picks
// the gap, anywhere across the box (here: over the left gutter), and its x only snaps the indent. Dropped in the middle of a bullet
// list, the task goes under the bullet above and the list stays one list; dropped to the right under another task, it becomes that
// task's subtask, and the server's parent link follows. Set E2E_SHOTS=<dir> to save a screenshot of the drop indicator.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addInlineTask, createPage, createUser, eventually, firstEditor, focusEnd, listTasks, openPage, settleCaret, signInContext, taskRef } from './helpers.ts';

/** Press a task's own grip and move to (x, y) with the button down; returns a function that drops. */
async function startDrag(page: Page, task: Locator) {
  const inner = task.locator('> .task-ref-inner').first();
  const ib = (await inner.boundingBox())!;
  await page.mouse.move(ib.x + 60, ib.y + ib.height / 2, { steps: 4 });
  const grip = (await inner.locator('> .drag-handle').boundingBox())!;
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2, { steps: 3 });
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 4, grip.y + grip.height / 2 + 6, { steps: 3 });
}

test('a task dragged over the left gutter into the middle of a bullet list goes under the bullet; dragged right under a task it becomes a subtask', async ({ page, context, request }) => {
  const user = await createUser(request, 'Dora Drop');
  const { pageId } = await createPage(request, user);
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await focusEnd(page);
  await page.keyboard.type('- Alpha');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Bravo');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Charlie');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await settleCaret(page);
  const parent = await addInlineTask(page, 'Parent task');
  await addInlineTask(page, 'Drag me');
  const editor = firstEditor(page);
  const moved = taskRef(page, 'Drag me');

  // 1. Into the list, between Alpha and Bravo, with the pointer over the gutter left of the box.
  await startDrag(page, moved);
  const alpha = (await editor.locator('li > p', { hasText: /^Alpha$/ }).boundingBox())!;
  const box = (await editor.boundingBox())!;
  await page.mouse.move(box.x - 20, alpha.y + alpha.height - 3, { steps: 12 });
  await page.mouse.move(box.x - 19, alpha.y + alpha.height - 3); // (the browser's drag events trail the pointer by one move)
  const indicator = page.getByTestId('line-drop-indicator');
  await expect(indicator).toBeVisible();
  await expect(indicator).toContainText('Under “Alpha”');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/line-drop-indicator.png` });
  await page.mouse.up();
  await expect(indicator).toHaveCount(0);
  await expect(editor.locator('ul')).toHaveCount(1); // the list is intact: one list
  await expect(editor.locator('ul > li > p')).toHaveText(['Alpha', 'Bravo', 'Charlie']);
  await expect(editor.locator('ul > li').first().locator('.task-ref-title')).toHaveValue('Drag me');

  // 2. Under "Parent task", with the pointer to the right: its subtask, on the server too.
  await startDrag(page, moved);
  const pb = (await parent.locator('> .task-ref-inner').boundingBox())!;
  await page.mouse.move(pb.x + 120, pb.y + pb.height - 4, { steps: 12 });
  await page.mouse.move(pb.x + 121, pb.y + pb.height - 4);
  await expect(indicator).toContainText('Subtask of “Parent task”');
  await page.mouse.up();
  await expect(parent.locator('.task-ref-children .task-ref-title')).toHaveValue('Drag me');
  await expect(editor.locator('ul > li .task-ref')).toHaveCount(0);
  type T = { id: string; title: string; parentId?: string | null };
  const tasks = async () => (await listTasks(request, user)) as T[];
  const parentId = (await tasks()).find((t) => t.title === 'Parent task')!.id;
  await eventually(tasks, (ts) => ts.find((t) => t.title === 'Drag me')?.parentId === parentId, 'Drag me is a subtask of Parent task');
});
