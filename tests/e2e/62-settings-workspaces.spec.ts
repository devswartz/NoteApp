// Settings → Workspaces (unified workspaces, chunk B): everything the old bottom-left workspace button offered —
// New workspace, rename, members and roles, invites (with Teams), Teams, leaving, the default workspace, and each
// workspace's Activity and Trash — without the workspace button (.ws-switch).
// SHOTS=1 also saves docs/design/screens/settings-workspaces*.png.
import { expect, test, type Page } from '@playwright/test';
import { api, createPage, createTeam, createUser, signInContext, uniqueEmail, SHOT } from './helpers.ts';

const SHOTS = !!process.env.SHOTS;
const listUrl = (ws: string) => `/w/${ws}/settings?scope=workspaces`;
const wsUrl = (ws: string, tab = 'people') => `/w/${ws}/settings?scope=workspaces&ws=${ws}&tab=${tab}`;
const row = (page: Page, ws: string) => page.locator(`.wsx-row[data-ws-id="${ws}"]`);

test('New workspace from Settings → Workspaces, then rename it', async ({ page, context, request }) => {
  const user = await createUser(request, 'Nina New');
  await signInContext(context, user);
  await page.goto(listUrl(user.wsId));
  await page.getByRole('button', { name: 'New workspace' }).click();
  const dialog = page.getByRole('dialog', { name: 'New workspace' });
  await dialog.getByLabel('Name').fill('Garden Club');
  await dialog.getByRole('button', { name: 'Create' }).click();

  // It opens on the new workspace's People tab.
  await expect(page.getByRole('heading', { name: 'Garden Club', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'People', selected: true })).toBeVisible();
  const list = await api<{ id: string; name: string; role: string }[]>(request, 'GET', '/workspaces', user.token);
  const created = list.find((w) => w.name === 'Garden Club')!;
  expect(created.role).toBe('owner');
  await expect(page).toHaveURL(new RegExp(`/w/${created.id}/settings\\?scope=workspaces&ws=${created.id}&tab=people`));

  // Rename on General.
  await page.getByRole('tab', { name: 'General' }).click();
  await page.getByLabel('Workspace name').fill('Garden Society');
  await page.getByRole('button', { name: 'Rename' }).click();
  await expect(page.getByRole('heading', { name: 'Garden Society', level: 1 })).toBeVisible();
  await expect.poll(async () => (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', user.token)).find((w) => w.id === created.id)?.name).toBe('Garden Society');

  // Back to the list: both workspaces are there.
  await page.getByRole('link', { name: 'Workspaces' }).click();
  await expect(row(page, created.id)).toContainText('Garden Society');
  await expect(row(page, user.wsId)).toBeVisible();
});

test('People: invite with a role and a Team, change a role; Teams tab lists the team', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Olive Owner');
  const mel = await createUser(request, 'Mel Member');
  const ws = await createTeam(request, owner, [{ user: mel, role: 'member' }], 'Choir');
  const team = await api<{ id: string }>(request, 'POST', `/workspaces/${ws}/teams`, owner.token, { name: 'Altos' });
  const newcomer = await createUser(request, 'Nico Newcomer');
  await signInContext(context, owner);

  await page.goto(wsUrl(ws));
  await expect(page.locator('.member-row', { hasText: 'Mel Member' })).toBeVisible();

  // Invite an existing account as Viewer, into Altos.
  await page.getByPlaceholder('teammate@company.com').fill(newcomer.email);
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('viewer');
  await page.getByRole('button', { name: 'Add to Teams' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Altos' }).or(page.getByRole('menuitem', { name: 'Altos' })).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.invite-give', { hasText: 'Altos' })).toBeVisible();
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.locator('.toast')).toContainText(newcomer.email);
  await expect(page.locator('.member-row', { hasText: 'Nico Newcomer' })).toBeVisible();
  const { members } = await api<{ members: { id: string; role: string }[] }>(request, 'GET', `/workspaces/${ws}/members`, owner.token);
  expect(members.find((m) => m.id === newcomer.id)?.role).toBe('viewer');
  await expect
    .poll(async () => (await api<{ id: string; memberIds: string[] }[]>(request, 'GET', `/workspaces/${ws}/teams`, owner.token)).find((t) => t.id === team.id)?.memberIds)
    .toContain(newcomer.id);

  // Change Mel's role to Admin.
  await page.getByRole('combobox', { name: 'Role for Mel Member' }).selectOption('admin');
  await expect
    .poll(async () => (await api<{ members: { id: string; role: string }[] }>(request, 'GET', `/workspaces/${ws}/members`, owner.token)).members.find((m) => m.id === mel.id)?.role)
    .toBe('admin');
  await expect(page.getByRole('combobox', { name: 'Role for Mel Member' })).toHaveValue('admin');

  if (SHOTS) {
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    await page.mouse.move(0, 0);
    await page.screenshot({ path: 'docs/design/screens/settings-workspace-detail.png', ...SHOT });
  }

  // Teams tab: the team, with its new member; a new team can be created.
  await page.getByRole('tab', { name: 'Teams' }).click();
  await expect(page).toHaveURL(/tab=teams/);
  await expect(page.locator('.team-row[data-team="Altos"]')).toContainText('1 member');
  await page.getByRole('button', { name: 'New team' }).click();
  await page.getByRole('dialog', { name: 'New team' }).getByLabel('Name').fill('Sopranos');
  await page.getByRole('dialog', { name: 'New team' }).getByRole('button', { name: 'Create' }).click();
  await expect(page.locator('.team-row[data-team="Sopranos"]')).toBeVisible();

  // Tags tab is there too.
  await page.getByRole('tab', { name: 'Tags' }).click();
  await expect(page.getByText('No tags yet')).toBeVisible();
});

test('default workspace, Activity and Trash links, and leaving a workspace', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Lou Leader');
  const me = await createUser(request, 'Lea Leaver');
  const ws = await createTeam(request, owner, [{ user: me, role: 'member' }], 'Book Club');
  await createPage(request, owner, { wsId: ws, notebook: 'Reading list', page: 'November' });
  await signInContext(context, me);

  await page.goto(listUrl(me.wsId));
  await expect(row(page, ws)).toContainText('Book Club');
  await expect(row(page, ws)).toContainText('Member');
  // The personal workspace is the default; make Book Club the default.
  await expect(page.getByRole('radio', { name: `Default workspace: ${await row(page, me.wsId).locator('.wsx-row-name').innerText()}` })).toBeChecked();
  await page.getByRole('radio', { name: 'Default workspace: Book Club' }).check();
  await expect.poll(async () => (await api<{ id: string; isDefault?: boolean }[]>(request, 'GET', '/workspaces', me.token)).find((w) => w.isDefault)?.id).toBe(ws);
  await expect(page.getByRole('radio', { name: 'Default workspace: Book Club' })).toBeChecked();

  if (SHOTS) {
    await page.locator('.toast').first().waitFor({ state: 'detached', timeout: 10_000 }).catch(() => {});
    await page.mouse.move(0, 0);
    await page.screenshot({ path: 'docs/design/screens/settings-workspaces.png', ...SHOT });
  }

  // Open it: Activity and Trash are that workspace's.
  await row(page, ws).getByRole('button', { name: 'Book Club', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Book Club', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Activity' }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${ws}/activity`));
  await expect(page.locator('.wsx-context')).toContainText('Book Club');
  await page.goBack();
  await page.getByRole('link', { name: 'Trash' }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${ws}/trash`));
  await expect(page.getByRole('heading', { name: 'Trash' })).toBeVisible();
  // The workspace name on Trash leads back to its settings.
  await page.locator('.wsx-context').getByRole('link', { name: 'Book Club' }).click();
  await expect(page.getByRole('tab', { name: 'General', selected: true })).toBeVisible();

  // Leave from the list's menu.
  await page.getByRole('link', { name: 'Workspaces' }).click();
  await page.getByRole('button', { name: 'Options for Book Club' }).click();
  await page.getByRole('menuitem', { name: 'Leave workspace' }).click();
  await page.getByRole('dialog', { name: 'Leave Book Club?' }).getByRole('button', { name: 'Leave' }).click();
  await expect(row(page, ws)).toHaveCount(0);
  await expect(row(page, me.wsId)).toBeVisible();
  const mine = await api<{ id: string }[]>(request, 'GET', '/workspaces', me.token);
  expect(mine.map((w) => w.id)).not.toContain(ws);
});

test('admins see every notebook’s name and owner on the Notebooks tab; members don’t get the tab', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Ada Admin');
  const writer = await createUser(request, 'Wes Writer');
  const ws = await createTeam(request, owner, [{ user: writer, role: 'member' }], 'Studio');
  await createPage(request, writer, { wsId: ws, notebook: 'Wes private', page: 'Secret', visibility: 'private' });
  await signInContext(context, owner);
  await page.goto(wsUrl(ws, 'notebooks'));
  const nb = page.locator('.wsx-nb-row[data-notebook="Wes private"]');
  await expect(nb).toContainText('Owner: Wes Writer');
  await expect(nb).toContainText('Only the owner');
  await expect(nb.getByRole('link', { name: 'Open' })).toHaveCount(0);

  // A member: no Notebooks tab, and invites are for admins.
  const ctx2 = await page.context().browser()!.newContext();
  await signInContext(ctx2, writer);
  const p2 = await ctx2.newPage();
  await p2.goto(wsUrl(ws, 'notebooks'));
  await expect(p2.getByRole('tab', { name: 'People', selected: true })).toBeVisible();
  await expect(p2.getByRole('tab', { name: 'Notebooks' })).toHaveCount(0);
  await expect(p2.getByPlaceholder('teammate@company.com')).toHaveCount(0);
  await ctx2.close();
});

test('an invite by email shows a pending row with the role', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Ivy Inviter');
  const ws = await createTeam(request, owner, [], 'Pending Co');
  await signInContext(context, owner);
  await page.goto(wsUrl(ws));
  const email = uniqueEmail('later');
  await page.getByPlaceholder('teammate@company.com').fill(email);
  await page.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(page.locator('.invite-link code')).toContainText('/invite/');
  await expect(page.locator('.member-row', { hasText: email })).toContainText('Invited');
});

test('the palette’s "Go to Workspace settings" opens this workspace in Settings → Workspaces', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Pia Palette');
  const ws = await createTeam(request, owner, [], 'Palette Club');
  const { pageId } = await createPage(request, owner, { wsId: ws, notebook: 'Club notes', page: 'Agenda' });
  await signInContext(context, owner);
  await page.goto(`/w/${ws}/p/${pageId}`);
  await expect(page.locator('.page-title')).toHaveValue('Agenda');
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Search' });
  await palette.getByPlaceholder(/Search pages and tasks/).fill('workspace settings');
  // Click it: search hits (the welcome task "Invite a teammate from Settings → Workspaces → People") may rank first.
  await palette.locator('.palette-label', { hasText: 'Go to Workspace settings' }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${ws}/settings\\?scope=workspaces&ws=${ws}`));
  await expect(page.getByRole('heading', { name: 'Palette Club', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'People', selected: true })).toBeVisible();
});
