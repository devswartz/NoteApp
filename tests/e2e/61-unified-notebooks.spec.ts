// Unified workspaces (phase 3, chunk A): no workspace switching. The notebook dropdown lists every notebook the user
// can see, grouped by workspace; picking one in another workspace opens it there; favourites span workspaces; access
// changes in any workspace show up live. Plan: docs/design/unified-workspaces-web-plan.md §3 A.
import { expect, test } from '@playwright/test';
import { api, createPage, createTeam, createUser, expectWorkspaceInPicker, openNotebookPicker, openPage, signInContext, workspaceGroup, SHOT } from './helpers.ts';

test('the notebook dropdown groups every workspace; a notebook in another workspace opens there', async ({ page, context, request }) => {
  const user = await createUser(request, 'Wren Unified');
  const personal = await createPage(request, user, { notebook: 'Journal', page: 'Morning pages' });
  const teamId = await createTeam(request, user, [], 'Work Crew');
  const work = await createPage(request, user, { wsId: teamId, notebook: 'Roadmap', page: 'Q1 goals' });
  await signInContext(context, user);
  await openPage(page, user.wsId, personal.pageId);

  // No workspace button any more.
  await expect(page.locator('.ws-switch')).toHaveCount(0);

  const menu = await openNotebookPicker(page);
  const mine = workspaceGroup(page, "Wren's Space");
  const crew = workspaceGroup(page, 'Work Crew');
  await expect(menu.locator('.nb-ws-group')).toHaveCount(2);
  await expect(mine).toHaveAttribute('data-ws-id', user.wsId);
  await expect(crew).toHaveAttribute('data-ws-id', teamId);
  await expect(mine.getByRole('menuitem', { name: /Journal/ }).locator('.menu-check')).toBeVisible();
  await expect(crew.getByRole('menuitem', { name: /Roadmap/ })).toBeVisible();
  await expect(crew.getByRole('menuitem', { name: 'New notebook' })).toBeVisible();
  await page.screenshot({ path: 'docs/design/screens/unified-dropdown.png', ...SHOT });

  // A group folds away and stays folded (per device).
  await crew.getByRole('button', { name: 'Work Crew', exact: true }).click();
  await expect(crew.getByRole('menuitem', { name: /Roadmap/ })).toHaveCount(0);
  await crew.getByRole('button', { name: 'Work Crew', exact: true }).click();

  // Favourite the personal page, then open the other workspace's notebook from the dropdown: the route follows it.
  await page.keyboard.press('Escape');
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await sidebar.getByRole('tree', { name: 'Pages' }).getByText('Morning pages', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Add to favourites' }).click();
  await (await openNotebookPicker(page)).getByRole('menuitem', { name: /Roadmap/ }).click();
  await expect(page).toHaveURL(new RegExp(`/w/${teamId}/p/${work.pageId}$`));
  await expect(sidebar.locator('.nb-picker')).toContainText('Roadmap');

  // Favourites span workspaces: the personal page is still there, and opens in its own workspace.
  const favGroup = sidebar.locator('.sb-group').filter({ has: page.locator('.sb-heading-btn', { hasText: 'Favourites' }) });
  await favGroup.getByText('Morning pages').click();
  await expect(page).toHaveURL(new RegExp(`/w/${user.wsId}/p/${personal.pageId}$`));
});

test('a member without grants sees the workspace but none of its notebooks; sharing and new notebooks show up live', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Granter');
  const bob = await createUser(request, 'Bob Grantee');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }], 'Grant Lab');
  const secret = await createPage(request, alice, { wsId: teamId, notebook: 'Secret Plans', page: 'Plan A', visibility: 'private' });
  const own = await createPage(request, bob, { notebook: 'Bob Notes', page: 'Hello' });
  // A new workspace starts with a notebook for everyone in it: make that one Alice's alone too.
  const tree = await api<{ notebooks: { id: string; name: string }[] }>(request, 'GET', `/workspaces/${teamId}/tree`, alice.token);
  for (const n of tree.notebooks.filter((x) => x.id !== secret.notebookId))
    await api(request, 'PUT', `/notebooks/${n.id}/grants`, alice.token, { grants: [{ principalKind: 'user', principalId: alice.id, role: 'manage' }] });

  const bc = await browser.newContext();
  await signInContext(bc, bob);
  const b = await bc.newPage();
  await openPage(b, bob.wsId, own.pageId);
  const lab = await expectWorkspaceInPicker(b, 'Grant Lab');
  await expect(lab.getByRole('menuitem', { name: /Secret Plans/ })).toHaveCount(0);
  await expect(lab).toContainText('No notebooks you can open');
  await expect(b.locator('.nb-menu')).not.toContainText('Secret Plans');

  // Alice shares the notebook with Bob (view): it appears in his open dropdown without a reload, marked View.
  await api(request, 'POST', `/notebooks/${secret.notebookId}/grants`, alice.token, { principalKind: 'user', principalId: bob.id, role: 'view' });
  const shared = lab.getByRole('menuitem', { name: /Secret Plans/ });
  await expect(shared).toBeVisible({ timeout: 10_000 });
  await expect(shared).toContainText('View');

  // A notebook Alice creates for everyone in the workspace shows up live too.
  await createPage(request, alice, { wsId: teamId, notebook: 'Open Agenda', page: 'Monday' });
  await expect(lab.getByRole('menuitem', { name: /Open Agenda/ })).toBeVisible({ timeout: 10_000 });

  // Opening it goes to the team workspace; view-only hides editing (no New section).
  await shared.click();
  await expect(b).toHaveURL(new RegExp(`/w/${teamId}/p/${secret.pageId}$`));
  await expect(b.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'New section' })).toHaveCount(0);
  await bc.close();
});

test('owners see other people’s notebooks by name and owner only', async ({ browser, request }) => {
  const olga = await createUser(request, 'Olga Owner');
  const max = await createUser(request, 'Max Member');
  const teamId = await createTeam(request, olga, [{ user: max, role: 'member' }], 'Owned Co');
  await createPage(request, max, { wsId: teamId, notebook: 'Max Private', page: 'Diary', visibility: 'private' });
  const mine = await createPage(request, olga, { notebook: 'Olga Notes', page: 'Hi' });

  const oc = await browser.newContext();
  await signInContext(oc, olga);
  const o = await oc.newPage();
  await openPage(o, olga.wsId, mine.pageId);
  const co = await expectWorkspaceInPicker(o, 'Owned Co');
  await expect(co).toContainText('Other notebooks in Owned Co');
  const other = co.locator('.nb-other').getByRole('menuitem', { name: /Max Private/ });
  await expect(other).toContainText('Max Member');
  await other.click();
  // Not openable: the route stays where it was.
  await expect(o).toHaveURL(new RegExp(`/w/${olga.wsId}/p/${mine.pageId}$`));
  await oc.close();
});
