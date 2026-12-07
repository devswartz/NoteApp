// Unified workspaces, chunk D: one task list across every workspace with workspace chips (remembered), new standalone
// tasks in the last-used workspace (changeable) for only their creator and assignee, page tasks in the page's
// workspace, search across workspaces with the same chips, and live updates from any workspace.
// With SCREENS=1 it also saves docs/design/screens/task-filter.png and search-filter.png.
import { expect, test, type Page } from '@playwright/test';
import { addInlineTask, api, createPage, createTask, createTeam, createUser, eventually, openPage, pickTaskWorkspace, signInContext, taskRow, tasksUrl, wsChips, SHOT } from './helpers.ts';

const shot = async (page: Page, name: string) => {
  if (process.env.SCREENS) await page.screenshot({ path: `docs/design/screens/${name}.png`, ...SHOT });
};

type ApiTask = { id: string; title: string; workspaceId: string; audience?: string; pageId: string | null };

test('tasks from every workspace in one list; the workspace chips narrow it and are remembered', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Wren Owner');
  const mate = await createUser(request, 'Milo Mate');
  const work = await createTeam(request, owner, [{ user: mate, role: 'member' }], 'Harbour Works');
  const personal = owner.wsId;
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', owner.token)).find((w) => w.id === personal)!.name;
  await createTask(request, owner, personal, { title: 'Buy birthday card', audience: 'private' });
  await createTask(request, owner, work, { title: 'Check the crane rota', audience: 'workspace' });
  await createTask(request, mate, work, { title: 'Order rope', assigneeId: owner.id, audience: 'private' });

  await signInContext(context, owner);
  await page.goto(tasksUrl(personal, 'all'));
  // One list: tasks from both workspaces, each row naming its workspace.
  await expect(taskRow(page, 'Buy birthday card')).toBeVisible();
  await expect(taskRow(page, 'Check the crane rota')).toBeVisible();
  await expect(taskRow(page, 'Order rope')).toBeVisible();
  await expect(taskRow(page, 'Check the crane rota').getByTestId('task-ws-label')).toHaveText('Harbour Works');
  await expect(taskRow(page, 'Buy birthday card').getByTestId('task-ws-label')).toHaveText(personalName);
  const chips = wsChips(page);
  await expect(chips.getByRole('button', { name: 'All workspaces' })).toHaveAttribute('aria-pressed', 'true');
  await shot(page, 'task-filter');

  // Narrow to Harbour Works: the personal task goes, the labels go (only one workspace is shown).
  await chips.getByRole('button', { name: 'Harbour Works' }).click();
  await expect(taskRow(page, 'Buy birthday card')).toHaveCount(0);
  await expect(taskRow(page, 'Check the crane rota')).toBeVisible();
  await expect(taskRow(page, 'Check the crane rota').getByTestId('task-ws-label')).toHaveCount(0);

  // Remembered across a reload (and in another view).
  await page.reload();
  await expect(taskRow(page, 'Check the crane rota')).toBeVisible();
  await expect(chips.getByRole('button', { name: 'Harbour Works' })).toHaveAttribute('aria-pressed', 'true');
  await expect(taskRow(page, 'Buy birthday card')).toHaveCount(0);
  await page.goto(tasksUrl(personal, 'my'));
  await expect(taskRow(page, 'Order rope')).toBeVisible();
  await expect(taskRow(page, 'Buy birthday card')).toHaveCount(0);

  // Back to all workspaces.
  await chips.getByRole('button', { name: 'All workspaces' }).click();
  await expect(taskRow(page, 'Buy birthday card')).toBeVisible();
});

test('a new standalone task goes to the last-used workspace (changeable), only for its creator and assignee', async ({ page, context, browser, request }) => {
  const owner = await createUser(request, 'Nell Owner');
  const mate = await createUser(request, 'Theo Mate');
  const work = await createTeam(request, owner, [{ user: mate, role: 'member' }], 'Quay Office');
  const personal = owner.wsId;
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', owner.token)).find((w) => w.id === personal)!.name;

  await signInContext(context, owner);
  await page.goto(tasksUrl(work, 'all'));
  await expect(page.getByRole('heading', { name: 'All tasks', level: 1 })).toBeVisible();
  await expect(wsChips(page)).toBeVisible();

  // Nothing used yet: the default (personal) workspace, seen by "Only us". Change it to Quay Office.
  await page.keyboard.press('q');
  const qa = page.getByRole('dialog', { name: 'Quick add task' });
  await expect(qa.getByTestId('qa-ws-name')).toHaveText(personalName);
  await expect(qa.getByTestId('qa-audience')).toHaveText('Only us');
  await pickTaskWorkspace(page, 'Quay Office');
  await expect(qa.getByTestId('qa-ws-name')).toHaveText('Quay Office');
  await page.getByPlaceholder(/e\.g\./).fill('Sign the lease');
  await qa.getByRole('button', { name: 'Add task' }).click();
  await expect(taskRow(page, 'Sign the lease')).toBeVisible();
  let tasks = await api<ApiTask[]>(request, 'GET', `/workspaces/${work}/tasks`, owner.token);
  const lease = tasks.find((t) => t.title === 'Sign the lease')!;
  expect(lease.audience).toBe('private'); // the new UI always says who sees it

  // Next time: Quay Office again (the last used), and the choice can be widened to the workspace.
  await page.keyboard.press('q');
  await expect(qa.getByTestId('qa-ws-name')).toHaveText('Quay Office');
  await qa.locator('.qa-audience').click();
  await page.getByRole('menuitem', { name: 'Everyone in Quay Office' }).click();
  await page.getByPlaceholder(/e\.g\./).fill('Water the plants');
  await qa.getByRole('button', { name: 'Add task' }).click();
  await eventually(
    () => api<ApiTask[]>(request, 'GET', `/workspaces/${work}/tasks`, owner.token),
    (ts) => ts.some((t) => t.title === 'Water the plants' && t.audience === 'workspace'),
    'the widened task is in Quay Office for everyone',
  );

  // The task details say who sees it.
  await taskRow(page, 'Sign the lease').locator('.task-title').click();
  await expect(page.getByRole('dialog', { name: 'Task details' }).getByTestId('task-audience')).toHaveText('Only you and the assignee');
  await page.keyboard.press('Escape');

  // Theo is in Quay Office but neither created nor is assigned "Sign the lease": he doesn't see it, but sees the widened one.
  tasks = await api<ApiTask[]>(request, 'GET', `/workspaces/${work}/tasks`, mate.token);
  expect(tasks.map((t) => t.title)).not.toContain('Sign the lease');
  const theo = await browser.newContext({ baseURL: test.info().project.use.baseURL, timezoneId: 'UTC', locale: 'en-US' });
  await signInContext(theo, mate);
  const tp = await theo.newPage();
  await tp.goto(tasksUrl(work, 'all'));
  await expect(taskRow(tp, 'Water the plants')).toBeVisible();
  await expect(taskRow(tp, 'Sign the lease')).toHaveCount(0);
  await theo.close();
});

test('a task added on a page lands in that notebook’s workspace', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Pia Pages');
  const work = await createTeam(request, owner, [], 'Pier Team');
  const { pageId } = await createPage(request, owner, { wsId: work, notebook: 'Pier notes', page: 'Pier plan' });
  await signInContext(context, owner);
  await openPage(page, work, pageId);
  await addInlineTask(page, 'Paint the bollards');
  await eventually(
    () => api<ApiTask[]>(request, 'GET', `/workspaces/${work}/tasks`, owner.token),
    (ts) => ts.some((t) => t.title === 'Paint the bollards' && t.pageId === pageId),
    'the page task is in the page’s workspace',
  );
  // It shows in the one list, with its page.
  await page.goto(tasksUrl(owner.wsId, 'all'));
  await expect(taskRow(page, 'Paint the bollards').locator('.chip-link')).toContainText('Pier plan');
});

test('search finds pages in every workspace; the chips narrow it', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Saul Search');
  const work = await createTeam(request, owner, [], 'Lighthouse Co');
  const mine = await createPage(request, owner, { notebook: 'Home', page: 'Marigold recipes' });
  const theirs = await createPage(request, owner, { wsId: work, notebook: 'Ops', page: 'Marigold lamp log' });
  const hits = await api<{ pages: { id: string; workspaceId?: string }[] }>(request, 'GET', '/search?q=Marigold', owner.token);
  expect(hits.pages.map((p) => p.id).sort()).toEqual([mine.pageId, theirs.pageId].sort());

  await signInContext(context, owner);
  await page.goto(tasksUrl(owner.wsId, 'today'));
  await expect(page.getByRole('heading', { name: 'Today', level: 1 })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Search' });
  await palette.getByPlaceholder(/Search pages and tasks/).fill('Marigold');
  await expect(palette.locator('.palette-label', { hasText: 'Marigold recipes' })).toBeVisible();
  await expect(palette.locator('.palette-label', { hasText: 'Marigold lamp log' })).toBeVisible();
  await shot(page, 'search-filter');

  // Only Lighthouse Co.
  await palette.getByTestId('ws-chips').getByRole('button', { name: 'Lighthouse Co' }).click();
  await expect(palette.locator('.palette-label', { hasText: 'Marigold recipes' })).toHaveCount(0);
  await expect(palette.locator('.palette-label', { hasText: 'Marigold lamp log' })).toBeVisible();
  // A hit opens in its own workspace.
  await palette.locator('.palette-item', { hasText: 'Marigold lamp log' }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${work}/p/${theirs.pageId}`));
});

test('a task another person creates in another workspace appears without a reload', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Lena Live');
  const mate = await createUser(request, 'Ravi Remote');
  const work = await createTeam(request, owner, [{ user: mate, role: 'member' }], 'Dockside');
  await createTask(request, owner, owner.wsId, { title: 'Personal errand', audience: 'private' });
  await signInContext(context, owner);
  // Looking at the list from the personal workspace's URL.
  await page.goto(tasksUrl(owner.wsId, 'all'));
  await expect(taskRow(page, 'Personal errand')).toBeVisible();
  await createTask(request, mate, work, { title: 'Unload the barge', assigneeId: owner.id, audience: 'private' });
  await expect(taskRow(page, 'Unload the barge')).toBeVisible({ timeout: 10_000 });
  await expect(taskRow(page, 'Unload the barge').getByTestId('task-ws-label')).toHaveText('Dockside');
  // Completed elsewhere: it updates in place too.
  const t = (await api<ApiTask[]>(request, 'GET', `/workspaces/${work}/tasks`, mate.token)).find((x) => x.title === 'Unload the barge')!;
  await api(request, 'PATCH', `/tasks/${t.id}`, mate.token, { status: 'done' });
  await expect(taskRow(page, 'Unload the barge')).toHaveCount(0, { timeout: 10_000 });
});
