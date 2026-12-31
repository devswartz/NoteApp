// A saved view shows its own workspaces while it is open; the person's ticks stay theirs: a reload inside the view,
// another tab, or the view being deleted meanwhile never turns the view's workspaces into their choice.
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { api, createTask, createTeam, createUser, signInContext, taskRow, tasksUrl, wsChips } from './helpers.ts';

type View = { id: string };

/** A person with two workspaces, only the personal one ticked, and a saved view of the other one. */
async function setUp(context: BrowserContext, page: Page, request: APIRequestContext) {
  const owner = await createUser(request, 'Tess Ticks');
  const work = await createTeam(request, owner, [], 'Slip Yard');
  // Someone else's workspace she is a member of, and can be removed from.
  const otto = await createUser(request, 'Otto Owner');
  const loft = await createTeam(request, otto, [{ user: owner, role: 'member' }], 'Net Loft');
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
  return { owner, otto, work, loft, personal, personalName, view };
}

const KEY = 'noteapp.taskWsFilter';
/** The ticks this device remembers. */
const storedTicks = (page: Page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '[]') as string[], KEY);

/** Net Loft ticked as well: the personal workspace and Net Loft are her own ticks. */
async function tickLoft(page: Page, s: { personal: string; loft: string }) {
  await wsChips(page).getByRole('button', { name: 'Net Loft' }).click();
  await expect(wsChips(page).getByRole('button', { name: 'Net Loft' })).toHaveAttribute('aria-pressed', 'true');
  expect([...(await storedTicks(page))].sort()).toEqual([s.personal, s.loft].sort());
}

const removeFromLoft = (request: APIRequestContext, s: { owner: { id: string }; otto: { token: string }; loft: string }) =>
  api(request, 'DELETE', `/workspaces/${s.loft}/members/${s.owner.id}`, s.otto.token);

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

// A workspace the person is no longer in is dropped from their ticks. While a view shows its own workspaces the ticks
// are theirs all the same: the stored ones are cleaned too, not only those held for leaving the view.
test('removed from a ticked workspace while a view is open: it leaves the stored ticks too', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await tickLoft(page, s);
  await openView(page);
  await removeFromLoft(request, s);
  await expect.poll(() => storedTicks(page)).toEqual([s.personal]);
  await leaveView(page);
  await expectOwnTicks(page, s.personalName);
  await expect(wsChips(page).getByRole('button', { name: 'Net Loft' })).toHaveCount(0);
});

test('removed from a ticked workspace while away: opening a view before the notebooks arrive still cleans the stored ticks', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await tickLoft(page, s);
  await page.goto('about:blank');
  await removeFromLoft(request, s);
  // The notebooks and workspaces (/tree) are held back until the view is open.
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/api/tree', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${tasksUrl(s.personal, 'all')}?view=${s.view.id}`);
  await expect(page.getByRole('heading', { name: 'Yard jobs', level: 1 })).toBeVisible();
  expect([...(await storedTicks(page))].sort()).toEqual([s.personal, s.loft].sort());
  release();
  await expect.poll(() => storedTicks(page)).toEqual([s.personal]);
});

test('ticks chosen in another tab meanwhile are not replaced by the cleaned ones', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await tickLoft(page, s);
  await openView(page);
  const second = await context.newPage();
  await second.goto(tasksUrl(s.personal, 'all'));
  await wsChips(second).getByRole('button', { name: 'All workspaces' }).click();
  await expect(taskRow(second, 'Tar the slip')).toBeVisible();
  expect(await storedTicks(second)).toEqual([]);
  // Both tabs learn that Net Loft is gone; the first one cleans the ticks it holds, not what the other tab stored.
  const treeAgain = page.waitForResponse((r) => r.url().endsWith('/api/tree') && r.ok());
  await removeFromLoft(request, s);
  await treeAgain;
  await expect(wsChips(page).getByRole('button', { name: 'Net Loft' })).toHaveCount(0);
  expect(await storedTicks(page)).toEqual([]);
  await leaveView(page);
  await expectOwnTicks(page, s.personalName);
  expect(await storedTicks(page)).toEqual([]);
});

test('a copy of the notebooks read without a connection never removes a tick', async ({ page, context, request }) => {
  const s = await setUp(context, page, request);
  await openView(page);
  // From here the notebooks can't be fetched: the app falls back to the copy it kept, which doesn't know a
  // workspace she was added to since. Her ticks name it; the old copy must not drop it.
  await page.route('**/api/tree', (route) => route.abort());
  const added = await createTeam(request, s.otto, [{ user: s.owner, role: 'member' }], 'Sail Shed');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, JSON.stringify([s.personal, added])] as const);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Yard jobs', level: 1 })).toBeVisible();
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  // The kept copy is in use (its workspaces are on show) and the ticks are untouched.
  await expect(wsChips(page).getByRole('button', { name: 'Slip Yard' })).toBeVisible();
  await expect(wsChips(page).getByRole('button', { name: 'Sail Shed' })).toHaveCount(0);
  expect([...(await storedTicks(page))].sort()).toEqual([s.personal, added].sort());
});
