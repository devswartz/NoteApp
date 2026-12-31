// Unified workspaces, chunk D: one task list across every workspace with workspace chips (remembered), new standalone
// tasks in the last-used workspace (changeable) for only their creator and assignee, page tasks in the page's
// workspace, search across workspaces with the same chips, and live updates from any workspace.
// With SCREENS=1 it also saves docs/design/screens/task-filter.png and search-filter.png.
import { expect, test, type Page } from '@playwright/test';
import { addInlineTask, api, createPage, createTask, createTeam, createUser, eventually, openPage, pickTaskWorkspace, ribbon, signInContext, taskRow, tasksUrl, wsChips, SHOT, openTaskRow } from './helpers.ts';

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
  await openTaskRow(page, 'Sign the lease');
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

test('across workspaces: tags match by name, a saved view keeps its workspaces and calendar, shared views stay listed', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Ida Across');
  const work = await createTeam(request, owner, [], 'Dock Co');
  const personal = owner.wsId;
  const mineTag = await api<{ id: string }>(request, 'POST', `/workspaces/${personal}/tags`, owner.token, { name: 'Urgent' });
  const workTag = await api<{ id: string }>(request, 'POST', `/workspaces/${work}/tags`, owner.token, { name: 'urgent' });
  await createTask(request, owner, personal, { title: 'Fix the gate', tagIds: [mineTag.id], audience: 'private' });
  await createTask(request, owner, work, { title: 'Load the ship', tagIds: [workTag.id], audience: 'workspace' });
  await createTask(request, owner, work, { title: 'Paint the hull', audience: 'workspace' });

  await signInContext(context, owner);
  await page.goto(tasksUrl(personal, 'all'));
  await expect(taskRow(page, 'Paint the hull')).toBeVisible();

  // One "Urgent" in the Tags picker; it matches the tag of that name in both workspaces.
  await page.locator('.tv-filterbar .add-filter').click();
  await page.getByRole('menuitem', { name: 'Tags', exact: true }).click();
  await expect(page.locator('.popover .fp-opt')).toHaveCount(1);
  await page.locator('.popover .fp-opt').first().click();
  await page.keyboard.press('Escape');
  await expect(taskRow(page, 'Fix the gate')).toBeVisible();
  await expect(taskRow(page, 'Load the ship')).toBeVisible();
  await expect(taskRow(page, 'Paint the hull')).toHaveCount(0);

  // Saved above workspaces (all of them), then shown as a calendar and saved again.
  await ribbon(page).getByRole('button', { name: 'Save view' }).click();
  await page.getByRole('menuitem', { name: 'Save as new view…' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Name').fill('Urgent everywhere');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page).toHaveURL(/[?&]view=/);
  type View = { id: string; name: string; workspaces: 'all' | string[]; presentation: string; sharedWorkspaceId: string | null };
  const find = async () => (await api<View[]>(request, 'GET', '/saved-views', owner.token)).find((v) => v.name === 'Urgent everywhere');
  await eventually(find, (v) => v?.workspaces === 'all' && v.presentation === 'list', 'the view is saved for all workspaces, as a list');
  await page.getByTestId('pres-toggle').getByRole('button', { name: 'Calendar' }).click();
  await expect(page.locator('.view-modified')).toBeVisible();
  await page.locator('.view-modified-actions').getByRole('button', { name: 'Save' }).click();
  await eventually(find, (v) => v?.presentation === 'calendar', 'list or calendar is saved with the view');
  const viewId = (await find())!.id;
  // Reopening it (from a plain link) shows the calendar again.
  await page.goto(tasksUrl(personal, 'all'));
  await page.goto(`${tasksUrl(personal, 'all')}?view=${viewId}`);
  await expect(page).toHaveURL(/show=calendar/);
  await expect(page.locator('.calendar')).toBeVisible();

  // A view shared in Dock Co is listed under "Shared in Dock Co" whether or not Dock Co is ticked.
  const shared = await api<View>(request, 'POST', '/saved-views', owner.token, { name: 'Dock board', query: { filters: {}, sort: 'due', group: 'none', base: 'all' }, workspaces: [work], presentation: 'list' });
  await api(request, 'PATCH', `/saved-views/${shared.id}`, owner.token, { sharedWorkspaceId: work });
  await page.goto(tasksUrl(personal, 'all'));
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar.locator(`[data-shared-in="${work}"]`)).toContainText('Dock board');
  await expect(sidebar.locator('.sb-section').filter({ hasText: 'Urgent everywhere' })).toBeVisible();
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', owner.token)).find((w) => w.id === personal)!.name;
  await wsChips(page).getByRole('button', { name: personalName }).click();
  await expect(sidebar.locator(`[data-shared-in="${work}"]`)).toContainText('Dock board');
  await expect(sidebar.getByRole('link', { name: /Urgent everywhere/ })).toBeVisible(); // My views stay
  // Opening the shared view shows its workspace.
  await wsChips(page).getByRole('button', { name: 'All workspaces' }).click();
  await sidebar.locator(`[data-shared-in="${work}"]`).getByRole('link', { name: /Dock board/ }).click();
  await expect(wsChips(page).getByRole('button', { name: 'Dock Co' })).toHaveAttribute('aria-pressed', 'true');
  await expect(taskRow(page, 'Paint the hull')).toBeVisible();
  await expect(taskRow(page, 'Fix the gate')).toHaveCount(0);
});

test('across workspaces: a shared view is listed for a member who has its workspace unticked, and leaving it restores their ticks', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Ida Shares');
  const mate = await createUser(request, 'Max Member');
  const work = await createTeam(request, owner, [{ user: mate, role: 'member' }], 'Pier Co');
  await createTask(request, owner, work, { title: 'Sweep the pier', audience: 'workspace' });
  await createTask(request, mate, mate.wsId, { title: 'Water the plants', audience: 'private' });
  type View = { id: string };
  const shared = await api<View>(request, 'POST', '/saved-views', owner.token, { name: 'Pier board', query: { filters: {}, sort: 'due', group: 'none', base: 'all' }, workspaces: [work], presentation: 'list' });
  await api(request, 'PATCH', `/saved-views/${shared.id}`, owner.token, { sharedWorkspaceId: work });

  await signInContext(context, mate);
  await page.goto(tasksUrl(mate.wsId, 'all'));
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', mate.token)).find((w) => w.id === mate.wsId)!.name;
  const personalChip = wsChips(page).getByRole('button', { name: personalName });
  const pierChip = wsChips(page).getByRole('button', { name: 'Pier Co' });
  await personalChip.click();
  await expect(personalChip).toHaveAttribute('aria-pressed', 'true');
  await expect(pierChip).toHaveAttribute('aria-pressed', 'false');
  await expect(taskRow(page, 'Sweep the pier')).toHaveCount(0);

  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  const link = sidebar.locator(`[data-shared-in="${work}"]`).getByRole('link', { name: /Pier board/ });
  await expect(link).toBeVisible();
  await ribbon(page).getByRole('button', { name: 'Saved views' }).click();
  await expect(page.getByRole('menuitem', { name: 'Pier board' })).toBeVisible();
  await page.keyboard.press('Escape');

  await link.click();
  await expect(pierChip).toHaveAttribute('aria-pressed', 'true');
  await expect(taskRow(page, 'Sweep the pier')).toBeVisible();
  await expect(taskRow(page, 'Water the plants')).toHaveCount(0);

  await sidebar.getByRole('link', { name: 'All tasks' }).click();
  await expect(personalChip).toHaveAttribute('aria-pressed', 'true');
  await expect(pierChip).toHaveAttribute('aria-pressed', 'false');
  await expect(taskRow(page, 'Water the plants')).toBeVisible();
  await expect(taskRow(page, 'Sweep the pier')).toHaveCount(0);
  await expect(link).toBeVisible();
});
