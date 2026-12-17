// Unified workspaces, notebook sharing (src/components/sharing/ShareDialog.tsx, GrantsEditor.tsx, NotebookAccess.tsx,
// src/components/shell/NewNotebookDialog.tsx): a new notebook is private to its creator and the Share step opens at
// once (decision 1); sharing goes to people, Teams or "Everyone in <workspace>" as View, Edit or Manage; admins see
// other people's notebooks as name + owner only (decision 3).
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  api,
  createPage,
  createTeam,
  createUser,
  createWsTeam,
  getGrants,
  openNotebookPicker,
  openNotebookShare,
  openPage,
  pageUrl,
  putGrants,
  signInContext,
  treeNotebookIds,
  type TestUser,
  SHOT,
} from './helpers.ts';

async function signedIn(browser: Browser, user: TestUser) {
  const context = await browser.newContext();
  await signInContext(context, user);
  return { context, page: await context.newPage() };
}

/** Opens "New notebook" from the Notes panel's notebook picker. */
async function newNotebook(page: Page, wsId: string) {
  await page.goto(`/w/${wsId}/notes`);
  const picker = await openNotebookPicker(page);
  await picker.getByRole('menuitem', { name: 'New notebook' }).first().click();
  return page.getByRole('dialog', { name: 'New notebook' });
}

test('a new notebook is private and opens the Share step; a Team gets it live, others never; View vs Edit; Everyone in <ws>', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Maker');
  const bob = await createUser(request, 'Bob Designer');
  const carol = await createUser(request, 'Carol Elsewhere');
  const ws = await createTeam(request, alice, [
    { user: bob, role: 'member' },
    { user: carol, role: 'member' },
  ], 'Studio');
  await createWsTeam(request, alice, ws, 'Design', [bob.id]);
  await createPage(request, alice, { wsId: ws, notebook: 'Studio Wiki', page: 'Welcome' }); // so Bob's Notes panel has something

  const b = await signedIn(browser, bob);
  await b.page.goto(`/w/${ws}/notes`);
  const bPicker = await openNotebookPicker(b.page);
  await expect(bPicker.getByText('Studio Wiki')).toBeVisible();

  // Alice creates "Design Review" in Studio.
  const a = await signedIn(browser, alice);
  const create = await newNotebook(a.page, ws);
  await create.getByLabel('Name').fill('Design Review');
  const wsSelect = create.getByLabel('Workspace');
  if (await wsSelect.count()) await wsSelect.selectOption(ws);
  await expect(create).toContainText('Only you can open it until you share it');
  await create.getByRole('button', { name: 'Create' }).click();

  // The Share step opens right away; until it is used, the notebook is Alice's alone.
  const share = a.page.getByRole('dialog', { name: 'Share “Design Review”' });
  await expect(share).toBeVisible();
  await expect(share).toContainText('New notebooks are private to you');
  await expect(share.getByRole('button', { name: 'Keep private' })).toBeVisible();
  await expect(share.getByLabel('Access for everyone in Studio')).toHaveValue('');
  const nbOf = async () => (await api<{ notebooks: { id: string; name: string }[] }>(request, 'GET', `/workspaces/${ws}/tree`, alice.token)).notebooks.find((n) => n.name === 'Design Review')?.id ?? '';
  await expect.poll(nbOf).not.toBe('');
  const nbId = await nbOf();
  expect((await getGrants(request, alice, nbId)).grants.map((g) => `${g.principalKind}:${g.role}`)).toEqual(['user:manage']);
  expect(await treeNotebookIds(request, bob)).not.toContain(nbId);

  // Share with the Design Team (type to search), as Edit.
  await share.getByRole('combobox', { name: 'Add people or Teams' }).fill('Desi');
  await share.getByRole('option', { name: /^Design Team/ }).click();
  await expect(share.locator('.grants-row[data-kind="team"]')).toContainText('Design');
  await expect(share.getByLabel('Access for Design')).toHaveValue('edit');
  await share.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(share).toHaveCount(0);
  await expect(a.page.getByText('Design Review is open to 1 Team')).toBeVisible();

  // Bob (in Design) sees it in his open notebook picker without reloading; Carol (not in the Team) never does.
  await expect(bPicker.getByText('Design Review')).toBeVisible({ timeout: 10_000 });
  expect(await treeNotebookIds(request, carol)).not.toContain(nbId);
  expect(JSON.stringify(await api(request, 'GET', `/workspaces/${ws}/tree`, carol.token))).not.toContain(nbId);

  // Edit: Bob can write; View: he can read only.
  const sectionId = (await api<{ sections: { id: string; notebookId: string }[] }>(request, 'GET', `/workspaces/${ws}/tree`, alice.token)).sections.find((s) => s.notebookId === nbId)!.id;
  const firstPage = (await api<{ pages: { id: string; sectionId: string }[] }>(request, 'GET', `/workspaces/${ws}/tree`, alice.token)).pages.find((p) => p.sectionId === sectionId)!.id;
  await api(request, 'PATCH', `/pages/${firstPage}`, bob.token, { title: 'Bob edited' });

  await a.page.goto(pageUrl(ws, firstPage));
  let dlg = await openNotebookShare(a.page);
  await dlg.getByLabel('Access for Design').selectOption('view');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(api(request, 'PATCH', `/pages/${firstPage}`, bob.token, { title: 'Bob again' })).rejects.toThrow(/403/);
  await b.page.goto(pageUrl(ws, firstPage));
  await expect(b.page.locator('.page-topbar')).toContainText('View only');
  // A non-manager never gets the grants (and the UI hides Share for him).
  await expect(api(request, 'GET', `/notebooks/${nbId}/grants`, bob.token)).rejects.toThrow(/403/);

  // Everyone in Studio, as View: Carol gets it too.
  dlg = await openNotebookShare(a.page);
  await dlg.getByLabel('Access for everyone in Studio').selectOption('view');
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toHaveCount(0);
  await expect.poll(() => treeNotebookIds(request, carol)).toContain(nbId);
  await expect(api(request, 'PATCH', `/pages/${firstPage}`, carol.token, { title: 'Carol' })).rejects.toThrow(/403/);

  // Taking yourself out as the last manager is refused, with the server's message in the dialog.
  dlg = await openNotebookShare(a.page);
  await dlg.locator('.grants-row[data-kind="user"]').filter({ hasText: '(you, owner)' }).getByRole('button', { name: /^Remove/ }).click();
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg.getByRole('alert')).toContainText('at least one person who can manage it');
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  await a.context.close();
  await b.context.close();
});

test('"Keep private" leaves a new notebook to its creator; the next one in that workspace suggests the last audience', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Again');
  const bob = await createUser(request, 'Bob Person');
  const ws = await createTeam(request, alice, [{ user: bob, role: 'member' }], 'Again Team');
  const a = await signedIn(browser, alice);

  let create = await newNotebook(a.page, ws);
  await create.getByLabel('Name').fill('First book');
  if (await create.getByLabel('Workspace').count()) await create.getByLabel('Workspace').selectOption(ws);
  await create.getByRole('button', { name: 'Create' }).click();
  let share = a.page.getByRole('dialog', { name: 'Share “First book”' });
  await share.getByRole('combobox', { name: 'Add people or Teams' }).fill('Bob');
  await share.getByRole('option', { name: /Bob Person/ }).click();
  await share.getByLabel('Access for people you add').selectOption('view');
  await expect(share.getByLabel('Access for Bob Person')).toHaveValue('edit'); // already added with Edit
  await share.getByLabel('Access for Bob Person').selectOption('view');
  await share.getByRole('button', { name: 'Share', exact: true }).click();
  await expect(share).toHaveCount(0);

  create = await newNotebook(a.page, ws);
  await create.getByLabel('Name').fill('Second book');
  if (await create.getByLabel('Workspace').count()) await create.getByLabel('Workspace').selectOption(ws);
  await create.getByRole('button', { name: 'Create' }).click();
  share = a.page.getByRole('dialog', { name: 'Share “Second book”' });
  await expect(share).toContainText('Suggested from the last notebook you shared in Again Team');
  await expect(share.getByLabel('Access for Bob Person')).toHaveValue('view');
  await share.getByRole('button', { name: 'Keep private' }).click();
  await expect(share).toHaveCount(0);
  const t = await api<{ notebooks: { id: string; name: string }[] }>(request, 'GET', `/workspaces/${ws}/tree`, alice.token);
  const second = t.notebooks.find((n) => n.name === 'Second book')!;
  expect((await getGrants(request, alice, second.id)).grants).toHaveLength(1);
  const bobSees = (await api<{ notebooks: { name: string }[] }>(request, 'GET', `/workspaces/${ws}/tree`, bob.token)).notebooks.map((n) => n.name);
  expect(bobSees).toContain('First book');
  expect(bobSees).not.toContain('Second book');
  await a.context.close();
});

test('admins see other people’s notebooks as name and owner only, and take over one nobody can manage', async ({ browser, request }) => {
  const owner = await createUser(request, 'Olive Owner');
  const mia = await createUser(request, 'Mia Member');
  const leo = await createUser(request, 'Leo Leaving');
  const ws = await createTeam(request, owner, [
    { user: mia, role: 'member' },
    { user: leo, role: 'member' },
  ], 'Admin Co');
  const secret = await createPage(request, mia, { wsId: ws, notebook: 'Mia Journal', page: 'Private thoughts', visibility: 'private' });
  const orphan = await createPage(request, leo, { wsId: ws, notebook: 'Leo Handover', page: 'Notes', visibility: 'private' });
  // Leo leaves: nobody can manage his notebook any more.
  await api(request, 'DELETE', `/workspaces/${ws}/members/${leo.id}`, owner.token);

  // The server: names and owners only, never content.
  const tree = await api<{ workspaces: { id: string; notebooks: { id: string }[]; otherNotebooks?: { id: string; name: string; createdByName: string | null }[] }[]; pages: { id: string }[] }>(
    request, 'GET', '/tree', owner.token,
  );
  const group = tree.workspaces.find((w) => w.id === ws)!;
  expect(group.notebooks.map((n) => n.id)).not.toContain(secret.notebookId);
  expect(group.otherNotebooks?.find((n) => n.id === secret.notebookId)).toMatchObject({ name: 'Mia Journal', createdByName: 'Mia Member' });
  expect(tree.pages.map((p) => p.id)).not.toContain(secret.pageId);
  await expect(api(request, 'GET', `/pages/${secret.pageId}/doc`, owner.token)).rejects.toThrow(/40[34]/);
  await expect(api(request, 'GET', `/notebooks/${secret.notebookId}/grants`, owner.token)).rejects.toThrow(/404/);
  await expect(api(request, 'POST', `/notebooks/${secret.notebookId}/take-over`, owner.token)).rejects.toThrow(/409/);

  // The UI: "Other notebooks" in the notebook dropdown open the access dialog.
  const o = await signedIn(browser, owner);
  await o.page.goto(`/w/${ws}/notes`);
  const picker = await openNotebookPicker(o.page);
  const wsGroup = picker.locator(`.nb-ws-group[data-ws-id="${ws}"]`);
  await wsGroup.getByText('Mia Journal').click();
  const dlg = o.page.getByRole('dialog', { name: 'Mia Journal' });
  await expect(dlg).toContainText('Mia Member');
  await expect(dlg).toContainText('Ask Mia Member to share it with you');
  await expect(dlg.getByRole('button', { name: 'Take over' })).toHaveCount(0);
  await expect(dlg).not.toContainText('Private thoughts');
  await dlg.getByRole('button', { name: 'OK' }).click();

  await (await openNotebookPicker(o.page)).locator(`.nb-ws-group[data-ws-id="${ws}"]`).getByText('Leo Handover').click();
  const dlg2 = o.page.getByRole('dialog', { name: 'Leo Handover' });
  await dlg2.getByRole('button', { name: 'Take over' }).click();
  await expect(dlg2).toHaveCount(0);
  await expect.poll(() => treeNotebookIds(request, owner)).toContain(orphan.notebookId);
  await o.context.close();
});

test('the page share dialog lists who also has access through the notebook (managers only)', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Pages');
  const bob = await createUser(request, 'Bob Reader');
  const ws = await createTeam(request, alice, [{ user: bob, role: 'member' }], 'Pages Co');
  const team = await createWsTeam(request, alice, ws, 'Readers', [bob.id]);
  const { notebookId, pageId } = await createPage(request, alice, { wsId: ws, notebook: 'Handbook', page: 'Policies', visibility: 'private' });
  await putGrants(request, alice, notebookId, [
    { principalKind: 'user', principalId: alice.id, role: 'manage' },
    { principalKind: 'team', principalId: team.id, role: 'view' },
  ]);
  const a = await signedIn(browser, alice);
  await openPage(a.page, ws, pageId);
  await a.page.locator('.page-share-btn').click();
  const dlg = a.page.getByRole('dialog', { name: /Share Policies/ });
  await expect(dlg.getByTestId('page-share-notebook')).toContainText('Also has access through the notebook: Readers (Team) · View');

  // Bob (View through his Team) has no Share button on the page.
  const b = await signedIn(browser, bob);
  await b.page.goto(pageUrl(ws, pageId));
  await expect(b.page.locator('.page-topbar')).toContainText('View only');
  await expect(b.page.locator('.page-share-btn')).toHaveCount(0);
  await a.context.close();
  await b.context.close();
});

// SHOTS=1: docs/design/screens/share-dialog.png and notebook-access-admin.png from the integrated app.
test('screenshots: Share dialog and an admin’s view of someone else’s notebook', async ({ browser, request }) => {
  test.skip(!process.env.SHOTS, 'SHOTS=1 only');
  const alice = await createUser(request, 'Alice Morgan');
  const bob = await createUser(request, 'Bob Lindqvist');
  const carol = await createUser(request, 'Carol Diaz');
  const ws = await createTeam(request, alice, [
    { user: bob, role: 'member' },
    { user: carol, role: 'member' },
  ], 'Acme Studio');
  const team = await createWsTeam(request, alice, ws, 'Design', [bob.id, carol.id]);
  const { notebookId, pageId } = await createPage(request, alice, { wsId: ws, notebook: 'Product Roadmap', page: 'Q1 plan', visibility: 'private' });
  await putGrants(request, alice, notebookId, [
    { principalKind: 'user', principalId: alice.id, role: 'manage' },
    { principalKind: 'user', principalId: bob.id, role: 'edit' },
    { principalKind: 'team', principalId: team.id, role: 'edit' },
    { principalKind: 'workspace', principalId: ws, role: 'view' },
  ]);
  await createPage(request, bob, { wsId: ws, notebook: 'Bob’s 1:1 notes', page: 'Week 1', visibility: 'private' });

  const a = await signedIn(browser, alice);
  await openPage(a.page, ws, pageId);
  const dlg = await openNotebookShare(a.page);
  await expect(dlg.getByLabel('Access for Design')).toHaveValue('edit');
  await a.page.mouse.move(0, 0);
  await a.page.screenshot({ path: 'docs/design/screens/share-dialog.png', ...SHOT });
  await dlg.getByRole('button', { name: 'Cancel' }).click();

  await (await openNotebookPicker(a.page)).locator(`.nb-ws-group[data-ws-id="${ws}"]`).getByText('Bob’s 1:1 notes').click();
  const acc = a.page.getByRole('dialog', { name: 'Bob’s 1:1 notes' });
  await expect(acc).toContainText('Ask Bob Lindqvist to share it with you');
  await a.page.locator('body').press('Tab'); // focus off the Close button so its tooltip doesn't cover the dialog
  await a.page.mouse.move(0, 0);
  await a.page.screenshot({ path: 'docs/design/screens/notebook-access-admin.png', ...SHOT });
  await a.context.close();
});

test('the people/Team suggestion list survives a quick blur and refocus (no stale close timer) and still selects', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Maker');
  const bob = await createUser(request, 'Bob Designer');
  const carol = await createUser(request, 'Carol Elsewhere');
  const ws = await createTeam(request, alice, [{ user: bob, role: 'member' }, { user: carol, role: 'member' }], 'Studio');
  await createPage(request, alice, { wsId: ws, notebook: 'Race Book', page: 'First' });
  const a = await signedIn(browser, alice);
  await a.page.goto(`/w/${ws}/notes`);
  const dlg = await openNotebookShare(a.page);
  const box = dlg.getByRole('combobox', { name: 'Add people or Teams' });
  await box.fill('Bob');
  const option = dlg.getByRole('option', { name: /Bob Designer/ });
  await expect(option).toBeVisible();
  // Focus bounces away and straight back (what a slow machine's focus handling can do); the old 150 ms close timer then shut the list.
  await box.evaluate((el: HTMLInputElement) => { el.blur(); el.focus(); });
  await a.page.waitForTimeout(400);
  await expect(option).toBeVisible();
  await option.click();
  await expect(dlg.locator('.grants-row[data-kind="user"]').filter({ hasText: 'Bob Designer' })).toHaveCount(1);
  // Keyboard selection still works.
  await box.fill('Carol');
  await expect(dlg.getByRole('option', { name: /Carol Elsewhere/ })).toBeVisible();
  await box.press('Enter');
  await expect(dlg.locator('.grants-row[data-kind="user"]').filter({ hasText: 'Carol Elsewhere' })).toHaveCount(1);
  await a.context.close();
});
