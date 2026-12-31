// The task list gets out of "Loading tasks…" by itself when the remembered workspace ticks name a workspace the
// person is no longer in (the server refuses that request), and a saved view's Reset is offered wherever the view
// shows as modified, also when only its workspaces were changed.
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { api, createTask, createTeam, createUser, ribbon, signInContext, taskRow, tasksUrl, wsChips } from './helpers.ts';

type View = { id: string };
const KEY = 'noteapp.taskWsFilter';
const TASKS_ASKED = /\/api\/tasks(\?|$)/;

/**
 * A person with a personal workspace, their own Slip Yard (with a saved view of it) and membership of someone
 * else's Net Loft. The personal workspace and Net Loft are ticked.
 */
async function setUp(context: BrowserContext, page: Page, request: APIRequestContext) {
  const owner = await createUser(request, 'Tess Ticks');
  const otto = await createUser(request, 'Otto Owner');
  const work = await createTeam(request, owner, [], 'Slip Yard');
  const loft = await createTeam(request, otto, [{ user: owner, role: 'member' }], 'Net Loft');
  const personal = owner.wsId;
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', owner.token)).find((w) => w.id === personal)!.name;
  await createTask(request, owner, personal, { title: 'Buy twine', audience: 'private' });
  await createTask(request, owner, work, { title: 'Tar the slip', audience: 'workspace' });
  const view = await api<View>(request, 'POST', '/saved-views', owner.token, { name: 'Yard jobs', query: { filters: {}, sort: 'due', group: 'none', base: 'all' }, workspaces: [work], presentation: 'list' });
  await signInContext(context, owner);
  await page.goto(tasksUrl(personal, 'all'));
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  const chips = wsChips(page);
  await chips.getByRole('button', { name: personalName }).click();
  await chips.getByRole('button', { name: 'Net Loft' }).click();
  await expect(chips.getByRole('button', { name: 'Net Loft' })).toHaveAttribute('aria-pressed', 'true');
  await expect(taskRow(page, 'Tar the slip')).toHaveCount(0);
  return { owner, otto, work, loft, personal, personalName, view };
}

/** The app is closed while the person is removed from Net Loft: the ticks on this device still name it. */
async function removedWhileAway(page: Page, request: APIRequestContext, s: Awaited<ReturnType<typeof setUp>>) {
  await page.goto('about:blank');
  await api(request, 'DELETE', `/workspaces/${s.loft}/members/${s.owner.id}`, s.otto.token);
}

/** The list shows the person's remaining ticks, without a reload. */
async function expectListOfOwnTicks(page: Page, s: Awaited<ReturnType<typeof setUp>>) {
  await expect(taskRow(page, 'Buy twine')).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toHaveCount(0);
  await expect(page.getByText('Loading tasks…')).toHaveCount(0);
  await expect(wsChips(page).getByRole('button', { name: s.personalName })).toHaveAttribute('aria-pressed', 'true');
  expect(await storedTicks(page)).toEqual([s.personal]);
}

const storedTicks = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]') as string[], KEY);

test('ticks naming a workspace the person left: the list loads once the notebooks arrive after the refused request', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await removedWhileAway(page, request, s);
  // The workspaces (/tree) answer only after the task request for the old ticks was refused.
  const refused = page.waitForResponse((r) => TASKS_ASKED.test(r.url()) && r.status() === 404);
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/api/tree', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(tasksUrl(s.personal, 'all'));
  await refused;
  // Nothing is dropped while the workspaces haven't arrived: the refusal alone doesn't say which id is gone.
  expect((await storedTicks(page)).sort()).toEqual([s.personal, s.loft].sort());
  release();
  await expectListOfOwnTicks(page, s);
});

test('ticks naming only a workspace the person left: the list loads with all their workspaces', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await wsChips(page).getByRole('button', { name: s.personalName }).click(); // only Net Loft stays ticked
  await expect(taskRow(page, 'Buy twine')).toHaveCount(0);
  expect(await storedTicks(page)).toEqual([s.loft]);
  await removedWhileAway(page, request, s);
  await page.goto(tasksUrl(s.personal, 'all'));
  await expect(taskRow(page, 'Buy twine')).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await expect(page.getByText('Loading tasks…')).toHaveCount(0);
  await expect(wsChips(page).getByRole('button', { name: 'All workspaces' })).toHaveAttribute('aria-pressed', 'true');
  expect(await storedTicks(page)).toEqual([]);
});

test('a built-in view with only the ticks changed: Reset stays disabled and the ticks are kept', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  // setUp ends on All tasks with other ticks than it started with, and nothing else changed.
  await expect(page.getByRole('heading', { name: 'All tasks', level: 1 })).toBeVisible();
  const ticks = await storedTicks(page);
  expect(ticks.sort()).toEqual([s.personal, s.loft].sort());
  await expect(ribbon(page).getByRole('button', { name: 'Reset', exact: true })).toBeDisabled();
  expect((await storedTicks(page)).sort()).toEqual(ticks);
});

test('ticks naming a workspace the person left: the list loads when the refusal comes after the notebooks', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await removedWhileAway(page, request, s);
  // The task request for the old ticks is held until the workspaces have arrived and the ticks were cleaned.
  const tree = page.waitForResponse((r) => r.url().endsWith('/api/tree') && r.ok());
  await page.route(TASKS_ASKED, async (route) => {
    await (await tree).finished();
    await route.continue();
  });
  await page.goto(tasksUrl(s.personal, 'all'));
  await expectListOfOwnTicks(page, s);
});

test('ticks naming a workspace the person left: a saved view opened first shows its tasks, and the list after it', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await removedWhileAway(page, request, s);
  await page.goto(`${tasksUrl(s.personal, 'all')}?view=${s.view.id}`);
  await expect(page.getByRole('heading', { name: 'Yard jobs', level: 1 })).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await expect(page.getByRole('heading', { name: 'All tasks', level: 1 })).toBeVisible();
  await expectListOfOwnTicks(page, s);
});

test('a server error on the task list is not shown as an empty list and is not asked again in a loop', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await page.goto('about:blank');
  let asked = 0;
  await page.route(TASKS_ASKED, (route) => {
    asked++;
    return route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Server error' }) });
  });
  const tree = page.waitForResponse((r) => r.url().endsWith('/api/tree') && r.ok());
  await page.goto(tasksUrl(s.personal, 'all'));
  await (await tree).finished();
  await expect(wsChips(page).getByRole('button', { name: s.personalName })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Loading tasks…')).toBeVisible();
  await expect(taskRow(page, 'Buy twine')).toHaveCount(0);
  expect(asked).toBe(1);
  // Changing the ticks asks again, as any change of the ticks does; the list loads when the server answers.
  await page.unroute(TASKS_ASKED);
  await wsChips(page).getByRole('button', { name: 'All workspaces' }).click();
  await expect(taskRow(page, 'Buy twine')).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
});

test('a saved view with only its workspaces changed: the ribbon’s Reset works like the one by the title', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await page.getByRole('link', { name: 'Yard jobs' }).click();
  await expect(page.getByRole('heading', { name: 'Yard jobs', level: 1 })).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  const reset = ribbon(page).getByRole('button', { name: 'Reset', exact: true });
  await expect(reset).toBeDisabled();
  // Tick the personal workspace as well: the view is modified, by its workspaces only.
  await wsChips(page).getByRole('button', { name: s.personalName }).click();
  await expect(taskRow(page, 'Buy twine')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('modified');
  await expect(page.locator('.view-modified-actions').getByRole('button', { name: 'Reset' })).toBeVisible();
  await expect(reset).toBeEnabled();
  await reset.click();
  await expect(taskRow(page, 'Buy twine')).toHaveCount(0);
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).not.toContainText('modified');
  await expect(reset).toBeDisabled();
});
