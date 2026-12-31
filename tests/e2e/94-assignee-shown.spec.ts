// Who a task on a page is assigned to shows the same for everyone who may see the task: on its line in the page and in
// the task panel, whether the assignee is the person looking, a teammate, or someone the page is shared with. (Someone
// the page is shared with from outside the workspace has the line only: the task panel is for the workspace's members.)
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { api, createPage, createTeam, createUser, focusEnd, listTasks, openPage, signInContext, taskRef, type TestUser } from './helpers.ts';

async function userPage(browser: Browser, user: TestUser) {
  const context = await browser.newContext();
  await signInContext(context, user);
  return { context, page: await context.newPage() };
}

/** The assignee shown on a task's line in the page. */
const lineAssignee = (page: Page, title: string) => taskRef(page, title).locator('.task-ref-meta .avatar');

/** Opens the task panel from the task's line and returns its Assignee field. */
async function panelAssignee(page: Page, title: string) {
  await taskRef(page, title).getByRole('button', { name: 'Open task details' }).click();
  const panel = page.getByRole('dialog', { name: 'Task details' });
  await expect(panel.locator('#task-title')).toHaveValue(title);
  return panel.locator('.prop', { hasText: 'Assignee' }).locator('.prop-btn');
}

const closePanel = async (page: Page) => {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Task details' })).toHaveCount(0);
};

/** The task's line names `name` as its assignee. */
const expectLine = (page: Page, title: string, name: string) =>
  expect.soft(lineAssignee(page, title)).toHaveAttribute('title', new RegExp(`assigned to ${name}$`));

/** Line and panel both name `name` as the assignee of the task `title`. */
async function expectAssignee(page: Page, title: string, name: string) {
  await expectLine(page, title, name);
  await expect.soft(await panelAssignee(page, title)).toContainText(name);
  await closePanel(page);
}

/** The page's owner writes task lines on the open page; each is then assigned (or left to nobody) through the API. */
async function writeTasks(page: Page, request: APIRequestContext, owner: TestUser, wsId: string, tasks: { title: string; assigneeId: string | null }[]) {
  await focusEnd(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('/task');
  await expect(page.locator('.slash-menu .slash-title').first()).toHaveText('Task');
  await page.keyboard.press('Enter');
  for (const t of tasks) {
    const input = page.locator('.task-ref-title:focus');
    await expect(input).toHaveValue('');
    await input.fill(t.title);
    await input.press('Enter'); // commit + new empty task
  }
  await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
  await page.keyboard.press('Enter'); // empty task + Enter = leave task mode
  await expect(page.getByRole('status', { name: /All changes saved/ })).toBeVisible();
  const made = await listTasks(request, owner, wsId);
  for (const t of tasks) {
    const id = made.find((m) => m.title === t.title)!.id;
    await api(request, 'PATCH', `/tasks/${id}`, owner.token, { assigneeId: t.assigneeId });
  }
}

test('a member sees a teammate as the assignee, on the line and in the task panel', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Host');
  const bob = await createUser(request, 'Bob Mate');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }], 'Assignee Team');
  const { pageId } = await createPage(request, alice, { wsId: teamId, page: 'Plan' });

  const a = await userPage(browser, alice);
  await openPage(a.page, teamId, pageId);
  await writeTasks(a.page, request, alice, teamId, [
    { title: 'For Bob', assigneeId: bob.id },
    { title: 'For Alice', assigneeId: alice.id },
  ]);
  await expectAssignee(a.page, 'For Bob', 'Bob Mate');
  await expectAssignee(a.page, 'For Alice', 'Alice Host');

  // The same from the assignee's side, and opened from the member's personal workspace first (another workspace's
  // people were loaded before this one's).
  const b = await userPage(browser, bob);
  await b.page.goto(`/w/${bob.wsId}/tasks/my`);
  await expect(b.page.locator('.task-row', { hasText: 'For Bob' })).toBeVisible({ timeout: 15_000 });
  await openPage(b.page, teamId, pageId);
  await expectAssignee(b.page, 'For Alice', 'Alice Host');
  await expectAssignee(b.page, 'For Bob', 'Bob Mate');
  await b.context.close();
  await a.context.close();
});

test('someone the page is shared with from outside the workspace sees who its tasks are assigned to', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Host');
  const vera = await createUser(request, 'Vera Reader');
  const eddie = await createUser(request, 'Eddie Outside');
  const teamId = await createTeam(request, alice, [{ user: vera, role: 'member' }], 'Host Team');
  const { pageId, notebookId } = await createPage(request, alice, { wsId: teamId, notebook: 'Host notebook', page: 'Joint draft', visibility: 'private' });
  // Vera can read the notebook but not edit it; Eddie has the one page, to edit.
  await api(request, 'POST', `/notebooks/${notebookId}/grants`, alice.token, { principalKind: 'user', principalId: vera.id, role: 'view' });
  await api(request, 'POST', `/pages/${pageId}/shares`, alice.token, { email: eddie.email, canEdit: true });

  const a = await userPage(browser, alice);
  await openPage(a.page, teamId, pageId);
  await writeTasks(a.page, request, alice, teamId, [
    { title: 'For Alice', assigneeId: alice.id },
    { title: 'For Vera', assigneeId: vera.id },
    { title: 'For Eddie', assigneeId: eddie.id },
  ]);

  const e = await userPage(browser, eddie);
  await e.page.goto(`/shared/${pageId}`);
  await expect(taskRef(e.page, 'For Eddie')).toBeVisible({ timeout: 15_000 });
  await expectLine(e.page, 'For Eddie', 'Eddie Outside');
  await expectLine(e.page, 'For Alice', 'Alice Host');
  await expectLine(e.page, 'For Vera', 'Vera Reader');
  await e.context.close();

  // The host sees the outside assignee the same way, in the task panel too.
  await expectAssignee(a.page, 'For Eddie', 'Eddie Outside');
  await expectAssignee(a.page, 'For Vera', 'Vera Reader');
  await a.context.close();
});

test('someone with a view-only share of the page sees who its tasks are assigned to', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Host');
  const olga = await createUser(request, 'Olga Viewer');
  const vera = await createUser(request, 'Vera Reader');
  const teamId = await createTeam(request, alice, [{ user: vera, role: 'member' }], 'Host Team');
  const { pageId, notebookId } = await createPage(request, alice, { wsId: teamId, notebook: 'Host notebook', page: 'Read me', visibility: 'private' });
  await api(request, 'POST', `/notebooks/${notebookId}/grants`, alice.token, { principalKind: 'user', principalId: vera.id, role: 'view' });
  await api(request, 'POST', `/pages/${pageId}/shares`, alice.token, { email: olga.email, canEdit: false });

  const a = await userPage(browser, alice);
  await openPage(a.page, teamId, pageId);
  await writeTasks(a.page, request, alice, teamId, [
    { title: 'For Alice', assigneeId: alice.id },
    { title: 'For Vera', assigneeId: vera.id },
  ]);

  const o = await userPage(browser, olga);
  await o.page.goto(`/shared/${pageId}`);
  await expect(taskRef(o.page, 'For Alice')).toBeVisible({ timeout: 15_000 });
  await expectLine(o.page, 'For Alice', 'Alice Host');
  await expectLine(o.page, 'For Vera', 'Vera Reader');
  await o.context.close();
  await a.context.close();
});

test('an assignee whose name the viewer is not given shows as someone else, not as unassigned', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Host');
  const nora = await createUser(request, 'Nora Elsewhere');
  const gary = await createUser(request, 'Gary Gone');
  const eddie = await createUser(request, 'Eddie Outside');
  // Nora is in the workspace but cannot open the private notebook; Gary leaves after his task is completed.
  const teamId = await createTeam(request, alice, [{ user: nora, role: 'member' }, { user: gary, role: 'member' }], 'Host Team');
  const { pageId } = await createPage(request, alice, { wsId: teamId, notebook: 'Host notebook', page: 'Joint draft', visibility: 'private' });
  await api(request, 'POST', `/pages/${pageId}/shares`, alice.token, { email: eddie.email, canEdit: true });

  const a = await userPage(browser, alice);
  await openPage(a.page, teamId, pageId);
  await writeTasks(a.page, request, alice, teamId, [
    { title: 'For Nora', assigneeId: nora.id },
    { title: 'For Gary', assigneeId: gary.id },
  ]);
  const idOf = async (title: string) => (await listTasks(request, alice, teamId)).find((t) => t.title === title)!;
  await api(request, 'PATCH', `/tasks/${(await idOf('For Gary')).id}`, alice.token, { status: 'done' });
  await api(request, 'DELETE', `/workspaces/${teamId}/members/${gary.id}`, alice.token);

  const someoneElse = (page: Page, title: string) => expect.soft(lineAssignee(page, title)).toHaveAttribute('title', 'Assigned to someone else');
  /** Opening the assignee picker and closing it again leaves the task with the same assignee. */
  const pickerLeavesIt = async (page: Page, title: string, assigneeId: string) => {
    await taskRef(page, title).locator('.avatar-btn').click();
    const menu = page.locator('.menu', { hasText: 'Unassigned' });
    await expect(menu).toBeVisible();
    await expect(menu.locator('.menu-check')).toHaveCount(0); // nobody is ticked, Unassigned neither
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await someoneElse(page, title);
    expect((await idOf(title)).assigneeId).toBe(assigneeId);
  };

  // The person the page is shared with: both tasks are assigned, to nobody they are told the name of.
  const e = await userPage(browser, eddie);
  await e.page.goto(`/shared/${pageId}`);
  await expect(taskRef(e.page, 'For Nora')).toBeVisible({ timeout: 15_000 });
  await someoneElse(e.page, 'For Nora');
  await someoneElse(e.page, 'For Gary');
  await pickerLeavesIt(e.page, 'For Nora', nora.id);
  await expect(e.page.getByText(/Nora Elsewhere|Gary Gone/)).toHaveCount(0);
  await e.context.close();

  // The owner knows the teammate by name; the one who left is someone else, on the line and in the task panel.
  await a.page.reload();
  await expect(taskRef(a.page, 'For Nora')).toBeVisible({ timeout: 15_000 });
  await expectAssignee(a.page, 'For Nora', 'Nora Elsewhere');
  await someoneElse(a.page, 'For Gary');
  await expect.soft(await panelAssignee(a.page, 'For Gary')).toHaveText('Someone else');
  await closePanel(a.page);
  await pickerLeavesIt(a.page, 'For Gary', gary.id);
  await a.context.close();
});
