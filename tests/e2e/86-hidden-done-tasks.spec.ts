// "Show completed tasks" off on a page: Tab, Shift+Tab and moving lines act on the lines on screen, never on a hidden
// completed task, and an open task is never hidden because the task it is under is completed.
import { expect, test, type Page } from '@playwright/test';
import { addInlineTask, createPage, createUser, eventually, listTasks, openPage, ribbon, signInContext } from './helpers.ts';

async function addTasks(page: Page, titles: string[]) {
  await addInlineTask(page, titles[0]);
  await title(page, titles[0]).click();
  await page.keyboard.press('End');
  for (const t of titles.slice(1)) {
    await page.locator('.task-ref-title:focus').press('Enter');
    await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
    await page.locator('.task-ref-title:focus').fill(t);
  }
  await page.locator('.task-ref-title:focus').press('ArrowDown');
}
/** A line's own title and tick (not those of the lines under it). */
const title = (page: Page, t: string) => page.locator(`.task-ref-title[data-value="${t}"]`);
const line = (page: Page, t: string) => page.locator('.task-ref-inner').filter({ has: title(page, t) });
const complete = (page: Page, t: string) => line(page, t).getByRole('checkbox', { name: 'Complete task' }).click();

async function toggleCompleted(page: Page) {
  await ribbon(page).getByRole('button', { name: 'Task menu' }).click();
  await page.locator('.rb-task-menu').getByRole('menuitemcheckbox', { name: 'Show completed tasks' }).click();
}
/** The page's task lines in order, each with the line it is under. */
const outline = (page: Page) =>
  page.locator('.ProseMirror .task-ref').evaluateAll((els) =>
    els.map((el) => {
      const name = (x: Element | null | undefined) => x?.querySelector<HTMLTextAreaElement>('.task-ref-title')?.value ?? '';
      const up = name(el.parentElement?.closest('.task-ref'));
      return up ? `${up} > ${name(el)}` : name(el);
    }),
  );

test.describe('notes: completed tasks hidden', () => {
  test('Tab goes under the task on screen above, not a hidden one; nothing above: it stays', async ({ page, context, request }) => {
    const user = await createUser(request, 'Tabi Tab');
    const { pageId } = await createPage(request, user, { page: 'Plan' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Old', 'Shown', 'Finished', 'Mine']);
    await complete(page, 'Old');
    await complete(page, 'Finished');
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.status === 'done').length === 2, 'two completed');
    await toggleCompleted(page);
    await expect(title(page, 'Finished')).toBeHidden();

    await title(page, 'Mine').click();
    await page.keyboard.press('Tab');
    await expect.poll(() => outline(page)).toEqual(['Old', 'Shown', 'Shown > Mine', 'Finished']);
    await expect(title(page, 'Mine')).toBeVisible();
    await expect(title(page, 'Mine')).toBeFocused();
    await eventually(
      () => listTasks(request, user),
      (ts) => ts.find((t) => t.title === 'Mine')?.parentId === ts.find((t) => t.title === 'Shown')?.id,
      'a subtask of the task on screen',
    );
    await page.keyboard.press('Shift+Tab');
    await expect.poll(() => outline(page)).toEqual(['Old', 'Shown', 'Mine', 'Finished']);

    // Only a hidden task above: Tab does nothing.
    await title(page, 'Shown').click();
    await page.keyboard.press('Tab');
    await expect(title(page, 'Shown')).toBeFocused();
    expect(await outline(page)).toEqual(['Old', 'Shown', 'Mine', 'Finished']);
  });

  test('Backspace on an empty line under a hidden completed task leaves that task alone', async ({ page, context, request }) => {
    const user = await createUser(request, 'Bea Back');
    const { pageId } = await createPage(request, user, { page: 'Plan' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Keep', 'Finished']);
    await complete(page, 'Finished');
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.status === 'done').length === 1, 'one completed');
    await toggleCompleted(page);
    await expect(title(page, 'Finished')).toBeHidden();

    // The empty line under the hidden task: Backspace clears lines, it never reaches the task nobody can see.
    await title(page, 'Keep').click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    // The empty line is gone and the task on screen is the one selected, as it is when nothing is hidden.
    await expect(page.locator('.ProseMirror-selectednode .task-ref-title').first()).toHaveValue('Keep');
    await page.keyboard.press('ArrowDown');
    await toggleCompleted(page);
    await expect.poll(() => outline(page)).toEqual(['Keep', 'Finished']);
    expect((await listTasks(request, user)).map((t) => t.title)).toEqual(expect.arrayContaining(['Finished', 'Keep']));
  });

  test('Tab into a folded task unfolds it, so the line stays in sight', async ({ page, context, request }) => {
    const user = await createUser(request, 'Fola Fold');
    const { pageId } = await createPage(request, user, { page: 'Folds' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Parent', 'First', 'Second']);
    await title(page, 'First').click();
    await page.keyboard.press('Tab');
    await expect.poll(() => outline(page)).toEqual(['Parent', 'Parent > First', 'Second']);
    await line(page, 'Parent').getByRole('button', { name: 'Hide the notes under this task' }).click();
    await expect(title(page, 'First')).toBeHidden();
    await title(page, 'Second').click();
    await page.keyboard.press('Tab');
    await expect.poll(() => outline(page)).toEqual(['Parent', 'Parent > First', 'Parent > Second']);
    await expect(title(page, 'Second')).toBeVisible();
  });

  test('moving a line up passes hidden tasks in one step', async ({ page, context, request }) => {
    const user = await createUser(request, 'Mova Move');
    const { pageId } = await createPage(request, user, { page: 'Moves' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Top', 'Finished']);
    await page.keyboard.type('A plain line');
    await complete(page, 'Finished');
    await toggleCompleted(page);
    await expect(title(page, 'Finished')).toBeHidden();
    await page.getByText('A plain line').click();
    await page.keyboard.press('Alt+Shift+ArrowUp');
    const lines = () =>
      page.locator('.ProseMirror').first().evaluate((pm) =>
        [...pm.querySelectorAll<HTMLElement>('.task-ref-title, p')].map((el) => (el instanceof HTMLTextAreaElement ? el.value : (el.textContent ?? ''))).filter(Boolean),
      );
    await expect.poll(lines).toEqual(['A plain line', 'Top', 'Finished']);
  });

  test('a completed task with an open task under it stays on the page until that is completed too', async ({ page, context, request }) => {
    const user = await createUser(request, 'Opal Open');
    const { pageId } = await createPage(request, user, { page: 'Nested' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);
    await addTasks(page, ['Parent', 'Child', 'Other']);
    await title(page, 'Child').click();
    await page.keyboard.press('Tab');
    await expect.poll(() => outline(page)).toEqual(['Parent', 'Parent > Child', 'Other']);
    await complete(page, 'Parent');
    await eventually(() => listTasks(request, user), (ts) => ts.find((t) => t.title === 'Parent')?.status === 'done', 'parent completed');
    const childOpen = (await listTasks(request, user)).find((t) => t.title === 'Child')?.status === 'open';
    expect(childOpen).toBe(true);
    await toggleCompleted(page);
    await expect(title(page, 'Child')).toBeVisible();
    await expect(title(page, 'Parent')).toBeVisible();
    await complete(page, 'Child');
    await expect(title(page, 'Child')).toBeHidden();
    await expect(title(page, 'Parent')).toBeHidden();
    await expect(title(page, 'Other')).toBeVisible();
  });
});
