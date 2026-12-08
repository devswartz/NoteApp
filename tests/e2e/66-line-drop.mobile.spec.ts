// Touch dragging (src/editor/lineDrop.ts, docs/design/drag-drop-rules.md): on a phone a task's grip is in the page margin and a finger
// drags it with the same rules as a mouse: into the middle of a bullet list, under the bullet above, the list intact.
import { expect, test } from '@playwright/test';
import { createPage, createUser, firstEditor, openPage, signInContext, taskRef, addInlineTask, focusEnd, settleCaret } from './helpers.ts';

test('a finger drags a task by its grip into the middle of a bullet list', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tess Touch');
  const { pageId } = await createPage(request, user);
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await focusEnd(page);
  await page.keyboard.type('- Alpha');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Bravo');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await settleCaret(page);
  await addInlineTask(page, 'Touch me');
  const editor = firstEditor(page);
  const grip = (await taskRef(page, 'Touch me').locator('> .task-ref-inner > .drag-handle').boundingBox())!;
  const alpha = (await editor.locator('li > p', { hasText: /^Alpha$/ }).boundingBox())!;
  const cdp = await context.newCDPSession(page);
  const pt = (x: number, y: number) => [{ x, y, id: 1 }];
  const gx = grip.x + grip.width / 2, gy = grip.y + grip.height / 2;
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(gx, gy) });
  const tx = 10, // over the left margin
    ty = alpha.y + alpha.height - 3;
  for (let i = 1; i <= 10; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(gx + ((tx - gx) * i) / 10, gy + ((ty - gy) * i) / 10) });
  await expect(page.getByTestId('line-drop-indicator')).toContainText('Under “Alpha”');
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/line-drop-touch.png` });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect(editor.locator('ul')).toHaveCount(1);
  await expect(editor.locator('ul > li').first().locator('.task-ref-title')).toHaveValue('Touch me');
});
