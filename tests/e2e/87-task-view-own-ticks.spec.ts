// A saved view shows its own workspaces while it is open; the person's ticks stay theirs: a reload inside the view,
// another tab, or the view being deleted meanwhile never turns the view's workspaces into their choice.
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { api, createTask, createTeam, createUser, signInContext, taskRow, tasksUrl, wsChips } from './helpers.ts';

type View = { id: string };

/** A person with two workspaces, only the personal one ticked, and a saved view of the other one. */
async function setUp(context: BrowserContext, page: Page, request: APIRequestContext) {
  const owner = await createUser(request, 'Tess Ticks');
  const work = await createTeam(request, owner, [], 'Slip Yard');
  const personal = owner.wsId;
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', owner.token)).find((w) => w.id === personal)!.name;
  await createTask(request, owner, personal, { title: 'Buy twine', audience: 'private' });
  await createTask(request, owner, work, { title: 'Tar the slip', audience: 'workspace' });
  const view = await api<View>(request, 'POST', '/saved-views', owner.token, { name: 'Yard jobs', query: { filters: {}, sort: 'due', group: 'none', base: 'all' }, workspaces: [work], presentation: 'list' });
  await signInContext(context, owner);
  await page.goto(tasksUrl(personal, 'all'));
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await wsChips(page).getByRole('button', { name: personalName }).click();
  await expect(taskRow(page, 'Tar the slip')).toHaveCount(0);
  return { owner, work, personal, personalName, view };
}

const openView = async (page: Page) => {
  await page.getByRole('link', { name: 'Yard jobs' }).click();
  await expect(page.getByRole('heading', { name: 'Yard jobs', level: 1 })).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
};

const leaveView = async (page: Page) => {
  await page.getByRole('link', { name: /^All tasks/ }).click();
  await expect(page.getByRole('heading', { name: 'All tasks', level: 1 })).toBeVisible();
};

/** Only the personal workspace is ticked. */
const expectOwnTicks = async (page: Page, personalName: string) => {
  const chips = wsChips(page);
  await expect(chips.getByRole('button', { name: personalName })).toHaveAttribute('aria-pressed', 'true');
  await expect(chips.getByRole('button', { name: 'Slip Yard' })).toHaveAttribute('aria-pressed', 'false');
  await expect(taskRow(page, 'Buy twine')).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toHaveCount(0);
};

test('a reload inside a saved view keeps the person’s own workspace ticks', async ({ page, context, request }) => {
  const { personalName } = await setUp(context, page, request);
  await openView(page);
  await page.reload();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await expect(taskRow(page, 'Buy twine')).toHaveCount(0);
  await leaveView(page);
  await expectOwnTicks(page, personalName);
  // And they are what the next visit starts with.
  await page.reload();
  await expectOwnTicks(page, personalName);
});

test('a second tab opened while a view is open starts with the person’s own ticks', async ({ page, context, request }) => {
  const { personal, personalName } = await setUp(context, page, request);
  await openView(page);
  const second = await context.newPage();
  await second.goto(tasksUrl(personal, 'all'));
  await expectOwnTicks(second, personalName);
  // The first tab still shows the view, and gets the same ticks back when it leaves it, after a reload too.
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await page.reload();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await leaveView(page);
  await expectOwnTicks(page, personalName);
});

test('a view deleted while it was open leaves the person’s own ticks', async ({ page, context, request }) => {
  const { owner, personalName, view } = await setUp(context, page, request);
  await openView(page);
  await api(request, 'DELETE', `/saved-views/${view.id}`, owner.token);
  await page.reload();
  await expectOwnTicks(page, personalName);
});

test('leaving a view does not overwrite ticks chosen in another tab meanwhile', async ({ page, context, request }) => {
  const { personal, personalName } = await setUp(context, page, request);
  await openView(page);
  const second = await context.newPage();
  await second.goto(tasksUrl(personal, 'all'));
  await wsChips(second).getByRole('button', { name: 'All workspaces' }).click();
  await expect(taskRow(second, 'Tar the slip')).toBeVisible();
  // This tab goes back to what it showed before the view; what is stored stays the later choice.
  await leaveView(page);
  await expectOwnTicks(page, personalName);
  await second.reload();
  await expect(wsChips(second).getByRole('button', { name: 'All workspaces' })).toHaveAttribute('aria-pressed', 'true');
});
