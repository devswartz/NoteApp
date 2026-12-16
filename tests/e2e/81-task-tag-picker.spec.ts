// The task tag picker (docs/design/task-tag-picker.md): chips with ✕ and "Add tag" in task details, "Tags…" on a page
// task line and on a Tasks view row; creating a tag from the search box; viewers can't change tags.
import { expect, test } from '@playwright/test';
import { addInlineTask, api, createPage, createTask, createTeam, createUser, eventually, listTasks, openPage, openTaskRow, signInContext, taskRef, taskRow, tasksUrl } from './helpers.ts';

type Tagged = { id: string; title: string; tagIds: string[] }[];
const tasksOf = (request: Parameters<typeof listTasks>[0], user: Parameters<typeof listTasks>[1], ws?: string) => listTasks(request, user, ws) as unknown as Promise<Tagged>;

test('task details: add a tag from the list, create one by typing, remove one with its ✕', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tess Tagger');
  const urgent = await api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/tags`, user.token, { name: 'Urgent' });
  await createTask(request, user, user.wsId, { title: 'Pick tags here' });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  await openTaskRow(page, 'Pick tags here');
  const sheet = page.getByRole('dialog', { name: 'Task details' });
  const tags = sheet.getByRole('group', { name: 'Tags' });
  await expect(tags.getByRole('button', { name: 'Add tag' })).toBeVisible();

  // Pick an existing tag with the keyboard: type, ArrowDown to the list, Enter.
  await tags.getByRole('button', { name: 'Add tag' }).click();
  const input = page.getByRole('textbox', { name: 'Find or create a tag…' });
  await expect(input).toBeFocused();
  await input.fill('urg');
  await expect(page.getByRole('menuitem', { name: /Create tag/ })).toBeVisible(); // "urg" is not a whole name
  await input.fill('Urgent');
  await input.press('Enter'); // a whole name ticks that tag
  await expect(tags.locator('.tag-chip', { hasText: 'Urgent' })).toBeVisible();

  // A new name offers "Create tag" and Enter creates it in the workspace and assigns it.
  await input.fill('Waiting on Sam');
  await expect(page.getByRole('menuitem', { name: 'Create tag “Waiting on Sam”' })).toBeVisible();
  await input.press('Enter');
  await expect(tags.locator('.tag-chip', { hasText: 'Waiting on Sam' })).toBeVisible();
  await page.keyboard.press('Escape');
  await eventually(
    () => tasksOf(request, user),
    (ts) => ts.some((t) => t.title === 'Pick tags here' && t.tagIds.length === 2 && t.tagIds.includes(urgent.id)),
    'both tags saved on the task',
  );
  const all = await api<{ id: string; name: string }[]>(request, 'GET', `/workspaces/${user.wsId}/tags`, user.token);
  expect(all.map((t) => t.name).sort()).toEqual(['Urgent', 'Waiting on Sam']);

  // ✕ removes only that tag.
  await tags.getByRole('button', { name: 'Remove tag Urgent' }).click();
  await expect(tags.locator('.tag-chip', { hasText: 'Urgent' })).toHaveCount(0);
  await eventually(
    () => tasksOf(request, user),
    (ts) => ts.some((t) => t.title === 'Pick tags here' && t.tagIds.length === 1 && !t.tagIds.includes(urgent.id)),
    'the tag was removed',
  );
  await page.screenshot({ path: test.info().outputPath('task-details-tags.png') });
});

test('notes view: "Tags…" in a task line’s More menu opens the picker, and the line shows the chip', async ({ page, context, request }) => {
  const user = await createUser(request, 'Nora Noter');
  await api(request, 'POST', `/workspaces/${user.wsId}/tags`, user.token, { name: 'Home' });
  const { pageId } = await createPage(request, user, { page: 'Chores' });
  await signInContext(context, user);
  await openPage(page, user.wsId, pageId);
  await addInlineTask(page, 'Mow the lawn');
  const line = taskRef(page, 'Mow the lawn');
  await line.hover();
  await line.getByRole('button', { name: /^More/ }).click();
  await page.getByRole('menuitem', { name: 'Tags…' }).click();
  const input = page.getByRole('textbox', { name: 'Find or create a tag…' });
  await expect(input).toBeFocused();
  await input.fill('Garden');
  await input.press('Enter'); // creates and assigns
  await expect(line.locator('.tag-chip', { hasText: 'Garden' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Home' }).click();
  await expect(line.locator('.tag-chip', { hasText: 'Home' })).toBeVisible();
  await page.keyboard.press('Escape');
  await eventually(
    () => tasksOf(request, user),
    (ts) => ts.some((t) => t.title === 'Mow the lawn' && t.tagIds.length === 2),
    'tags saved on the page task',
  );
  await page.screenshot({ path: test.info().outputPath('page-line-tags.png') });
});

test('Tasks view: right-click a row → Tags…; the change shows live in another tab', async ({ page, context, request }) => {
  const user = await createUser(request, 'Rae Rower');
  await createTask(request, user, user.wsId, { title: 'Row tagging' });
  await signInContext(context, user);
  await page.goto(tasksUrl(user.wsId, 'all'));
  const other = await context.newPage();
  await other.goto(tasksUrl(user.wsId, 'all'));
  await expect(taskRow(other, 'Row tagging')).toBeVisible();

  await taskRow(page, 'Row tagging').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Tags…' }).click();
  const input = page.getByRole('textbox', { name: 'Find or create a tag…' });
  await input.fill('Errands');
  await input.press('Enter');
  await expect(taskRow(page, 'Row tagging').locator('.tag-chip', { hasText: 'Errands' })).toBeVisible();
  await expect(taskRow(other, 'Row tagging').locator('.tag-chip', { hasText: 'Errands' })).toBeVisible();
});

test('a viewer sees tags but has no way to change them', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Olly Owner');
  const viewer = await createUser(request, 'Vi Viewer');
  const ws = await createTeam(request, owner, [{ user: viewer, role: 'viewer' }]);
  const tag = await api<{ id: string }>(request, 'POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Locked' });
  await createTask(request, owner, ws, { title: 'Viewer sees', assigneeId: viewer.id, tagIds: [tag.id] });
  await signInContext(context, viewer);
  await page.goto(tasksUrl(ws, 'my'));
  await taskRow(page, 'Viewer sees').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Tags…' })).toHaveCount(0);
  await openTaskRow(page, 'Viewer sees');
  const tags = page.getByRole('dialog', { name: 'Task details' }).getByRole('group', { name: 'Tags' });
  await expect(tags.locator('.tag-chip', { hasText: 'Locked' })).toBeVisible();
  await expect(tags.getByRole('button')).toHaveCount(0);
});
