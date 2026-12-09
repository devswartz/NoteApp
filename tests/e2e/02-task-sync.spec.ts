// Priority 2 — the core promise: a task written in a note is a real task, in sync with the dashboard both ways.
import { expect, test } from '@playwright/test';
import { addInlineTask, createPage, createUser, eventually, listTasks, openPage, pageUrl, railTo, setStatus, signInContext, taskRef, taskRow, tasksUrl, openTaskRow } from './helpers.ts';

test.describe('inline tasks ↔ dashboard', () => {
  test('an inline task shows up in Today and My Tasks, linked to its note', async ({ page, context, request }) => {
    const user = await createUser(request, 'Nora Notes');
    const { pageId } = await createPage(request, user, { page: 'Sprint planning' });
    await signInContext(context, user);

    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Email the venue today');
    // Quick-add tokens typed into an inline task are parsed: "today" becomes the due date.
    const ref = taskRef(page, 'Email the venue');
    await expect(ref).toBeVisible();

    // Server has the task linked to this page (set by the reconcile on save).
    await eventually(
      () => listTasks(request, user),
      (ts) => ts.some((t) => t.title === 'Email the venue' && t.pageId === pageId),
      'task linked to its source page',
    );

    await railTo(page, 'Tasks');
    await expect(page).toHaveURL(new RegExp(tasksUrl(user.wsId, 'today')));
    const row = taskRow(page, 'Email the venue');
    await expect(row).toBeVisible();
    await expect(row.getByTitle('Open page')).toContainText('Sprint planning');

    await page.getByRole('link', { name: 'My Tasks' }).click();
    await expect(taskRow(page, 'Email the venue')).toBeVisible();

    // The source chip goes back to the note.
    await taskRow(page, 'Email the venue').getByTitle('Open page').click();
    // The app opens /p/<id>?task=<id>, highlights the task, then drops the query, so accept either form.
    await expect(page).toHaveURL(new RegExp(`${pageUrl(user.wsId, pageId)}(\\?task=[^&]+)?$`));
    await expect(taskRef(page, 'Email the venue')).toBeVisible();
  });

  test('complete on the dashboard → completed in the note, and vice versa', async ({ page, context, request }) => {
    const user = await createUser(request, 'Dana Done');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);

    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Book flights today');
    await addInlineTask(page, 'Pack bags today');
    await eventually(
      () => listTasks(request, user),
      (ts) => ts.filter((t) => t.pageId === pageId).length === 2,
      'both tasks linked to the page',
    );

    // Dashboard → note
    await page.goto(tasksUrl(user.wsId, 'today'));
    await taskRow(page, 'Book flights').getByRole('checkbox', { name: 'Complete task' }).click();
    await eventually(() => listTasks(request, user), (ts) => ts.find((t) => t.title === 'Book flights')?.status === 'done', 'completed on server');
    await page.goto(pageUrl(user.wsId, pageId));
    await expect(taskRef(page, 'Book flights')).toHaveClass(/is-done/);
    await expect(taskRef(page, 'Pack bags')).not.toHaveClass(/is-done/);

    // Note → dashboard
    await taskRef(page, 'Pack bags').getByRole('checkbox', { name: 'Complete task' }).click();
    await expect(taskRef(page, 'Pack bags')).toHaveClass(/is-done/);
    await railTo(page, 'Tasks');
    await page.getByRole('link', { name: 'All tasks' }).click();
    await setStatus(page, 'Completed');
    await expect(taskRow(page, 'Pack bags')).toBeVisible();
    await expect(taskRow(page, 'Book flights')).toBeVisible();

    // Un-complete from the Completed view → open again in the note.
    await taskRow(page, 'Pack bags').getByRole('checkbox', { name: 'Mark as not done' }).click();
    await page.goto(pageUrl(user.wsId, pageId));
    await expect(taskRef(page, 'Pack bags')).not.toHaveClass(/is-done/);
  });

  test('note and dashboard update live in the same session (no reload)', async ({ context, request }) => {
    const user = await createUser(request, 'Liam Live');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);
    const note = await context.newPage();
    const dash = await context.newPage();

    await openPage(note, user.wsId, pageId);
    await dash.goto(tasksUrl(user.wsId, 'today'));
    await expect(dash.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();

    await addInlineTask(note, 'Live task today');
    await expect(taskRow(dash, 'Live task')).toBeVisible();

    await taskRow(dash, 'Live task').getByRole('checkbox', { name: 'Complete task' }).click();
    await expect(taskRef(note, 'Live task')).toHaveClass(/is-done/);
  });

  test('edit the title in the note → dashboard; edit in the dashboard → note', async ({ page, context, request }) => {
    const user = await createUser(request, 'Ella Edit');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);

    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Draft budget today');
    await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Draft budget'), 'task created');
    const id = (await listTasks(request, user)).find((t) => t.title === 'Draft budget')!.id;

    // In the note: change the title and leave the field to commit.
    const input = page.locator(`.task-ref[data-task-id="${id}"] .task-ref-title`);
    // Real keystrokes, not fill(): the editor must leave keys typed in the title alone
    // (typing once replaced the whole task).
    await input.click();
    await input.press('ControlOrMeta+a');
    await input.pressSequentially('Draft Q4 budget');
    await expect(page.locator(`.task-ref[data-task-id="${id}"]`)).toHaveCount(1);
    await input.press('Escape');
    await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Draft Q4 budget'), 'title saved from the note');
    await page.goto(tasksUrl(user.wsId, 'today'));
    await expect(taskRow(page, 'Draft Q4 budget')).toBeVisible();

    // In the dashboard: open details, edit the title.
    await openTaskRow(page, 'Draft Q4 budget');
    const detail = page.getByRole('dialog', { name: 'Task details' });
    await detail.locator('#task-title').fill('Final Q4 budget');
    await detail.locator('#task-title').press('Enter');
    await detail.getByRole('button', { name: 'Close (Esc)', exact: true }).click();
    await expect(taskRow(page, 'Final Q4 budget')).toBeVisible();

    await page.goto(pageUrl(user.wsId, pageId));
    await expect(taskRef(page, 'Final Q4 budget')).toBeVisible();
  });

  test('deleting task lines from the note deletes the tasks; Ctrl+Z brings them back', async ({ page, context, request }) => {
    const user = await createUser(request, 'Della Delete');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);

    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'First to go');
    await addInlineTask(page, 'Second to go');
    await eventually(() => listTasks(request, user), (ts) => ['First to go', 'Second to go'].every((n) => ts.some((t) => t.title === n && t.pageId === pageId)), 'linked');

    // Past the undo grouping window (CAPTURE_MS, 500 ms), so the delete is an undo step of its own and Ctrl+Z
    // undoes just that, not the typing of the tasks too.
    await page.waitForTimeout(800);
    // Select everything in the editor and Backspace, as you would a run of bullets.
    await page.locator('.ProseMirror').first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await expect(page.locator('.task-ref')).toHaveCount(0);
    await eventually(() => listTasks(request, user), (ts) => !ts.some((t) => t.title === 'First to go' || t.title === 'Second to go'), 'tasks deleted');

    // Undo puts the lines back, and the tasks with them (same ids, still on the page).
    await page.keyboard.press('ControlOrMeta+z');
    await expect(taskRef(page, 'First to go')).toBeVisible();
    await expect(taskRef(page, 'Second to go')).toBeVisible();
    await eventually(() => listTasks(request, user), (ts) => ['First to go', 'Second to go'].every((n) => ts.some((t) => t.title === n && t.pageId === pageId)), 'tasks back');
  });

  test('cutting a task line keeps the task: it waits on the page, faded, to be pasted (task-model phase 3)', async ({ page, context, request }) => {
    const user = await createUser(request, 'Kit Cutter');
    const { pageId } = await createPage(request, user);
    await signInContext(context, user);

    await openPage(page, user.wsId, pageId);
    await addInlineTask(page, 'Moving soon');
    await eventually(() => listTasks(request, user), (ts) => ts.some((t) => t.title === 'Moving soon' && t.pageId === pageId), 'linked');

    await page.locator('.ProseMirror').first().click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('ControlOrMeta+x');
    // Excel-style: the line stays, faded, until it is pasted somewhere (tests/e2e/70-task-clipboard.spec.ts).
    await expect(taskRef(page, 'Moving soon')).toHaveClass(/is-cut/);
    await page.waitForTimeout(800);
    expect((await listTasks(request, user)).find((t) => t.title === 'Moving soon')?.pageId).toBe(pageId);
  });

  test('Backspace in a new empty task leaves a normal line under the task', async ({ page, context, request }) => {
    const user = await createUser(request, 'Bea Backspace');
    const { pageId } = await createPage(request, user, { page: 'Mixed notes' });
    await signInContext(context, user);
    await openPage(page, user.wsId, pageId);

    await page.keyboard.press('Enter');
    await page.keyboard.type('/task');
    await page.keyboard.press('Enter');
    const first = page.locator('.task-ref-title:focus');
    await first.pressSequentially('Call the printer');
    await first.press('Enter'); // a second, empty task
    await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
    await page.keyboard.press('Backspace'); // not a task any more: an ordinary line in its place
    await page.keyboard.type('Then some notes');

    await expect(page.locator('.task-ref')).toHaveCount(1);
    const line = page.locator('.ProseMirror p', { hasText: 'Then some notes' });
    await expect(line).toBeVisible();
    // Right under the task, in the same editor.
    expect(await line.evaluate((p) => !!p.previousElementSibling?.querySelector('.task-ref-title'))).toBe(true);
    await eventually(() => listTasks(request, user), (ts) => ts.filter((t) => t.title === 'Call the printer').length === 1 && !ts.some((t) => t.pageId === pageId && !t.title.trim()), 'the printer task, and no empty task left behind');
  });
});
