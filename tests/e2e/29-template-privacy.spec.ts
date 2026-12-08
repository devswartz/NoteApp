// User templates × privacy: a template that would carry a task not everyone in the workspace can see is saved
// private to its creator (server/templates.ts → createTemplate), and other members never see it.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { api, createPage, createTeam, createUser, createWsTeam, eventually, listTasks, openPage, putGrants, signInContext, type TestUser } from './helpers.ts';

type Tpl = { id: string; name: string; visibility: 'workspace' | 'private'; taskCount: number };

async function addPageTask(page: Page, request: APIRequestContext, user: TestUser, wsId: string, pageId: string, title: string) {
  await page.getByRole('button', { name: 'Add a task to this page' }).click();
  await expect(page.locator('.task-ref-title:focus')).toBeVisible();
  await page.keyboard.type(title);
  await page.keyboard.press('Escape');
  await eventually(() => listTasks(request, user, wsId), (ts) => ts.some((t) => t.title === title && t.pageId === pageId), 'task on the page');
}

async function saveAsTemplate(page: Page, name: string) {
  await page.getByRole('button', { name: 'Page options' }).click();
  await page.getByRole('menuitem', { name: 'Save as template…' }).click();
  const dialog = page.getByRole('dialog');
  const message = (await dialog.textContent()) ?? '';
  await dialog.getByRole('textbox').fill(name);
  await dialog.getByRole('button', { name: 'Save template' }).click();
  await expect(dialog).toHaveCount(0);
  return message;
}

// (Moving a whole page into a shared notebook shares its tasks on purpose; tasks only stay private when they
// leave a private-notebook page on their own, see keepPrivateWhenDetaching in server/tasks.ts.)
test('a page in a private notebook is saved as a private template; other members never see it', async ({ page, context, request }) => {
  const alice = await createUser(request, 'Alice Templater');
  const bob = await createUser(request, 'Bob Bystander');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  const { pageId } = await createPage(request, alice, { wsId: teamId, notebook: 'Alice only', page: 'Secret checklist', visibility: 'private' });
  await signInContext(context, alice);
  await openPage(page, teamId, pageId);
  await addPageTask(page, request, alice, teamId, pageId, 'Private step');

  const message = await saveAsTemplate(page, 'My secret kit');
  expect(message).toContain('only you will see the template');
  let saved: Tpl | undefined;
  await eventually(async () => (saved = (await api<Tpl[]>(request, 'GET', `/workspaces/${teamId}/templates`, alice.token)).find((t) => t.name === 'My secret kit')), (t) => !!t, 'template saved');
  expect(saved!.visibility).toBe('private');
  expect(saved!.taskCount).toBe(1);
  expect((await api<Tpl[]>(request, 'GET', `/workspaces/${teamId}/templates`, bob.token)).map((t) => t.name)).not.toContain('My secret kit');
});

test('a page in a shared notebook is saved as a workspace template that other members can use', async ({ page, context, request }) => {
  const alice = await createUser(request, 'Alice Sharer');
  const bob = await createUser(request, 'Bob User');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  const { pageId } = await createPage(request, alice, { wsId: teamId, notebook: 'Team space', page: 'Onboarding' });
  await signInContext(context, alice);
  await openPage(page, teamId, pageId);
  await addPageTask(page, request, alice, teamId, pageId, 'Set up laptop');
  const message = await saveAsTemplate(page, 'Onboarding kit');
  expect(message).toContain('Everyone in this workspace will be able to see and use this template');
  await eventually(
    () => api<Tpl[]>(request, 'GET', `/workspaces/${teamId}/templates`, bob.token),
    (ts) => ts.find((t) => t.name === 'Onboarding kit')?.visibility === 'workspace',
    'Bob sees the workspace template',
  );
});

// Unified workspaces: a notebook shared only with a Team (not "Everyone in <workspace>") still counts as private for
// templates, so a template from it stays with its creator; Everyone in the workspace makes it a workspace template.
test('a notebook shared with a Team only gives a private template; Everyone in the workspace gives a workspace one', async ({ page, context, request }) => {
  const alice = await createUser(request, 'Alice Teams');
  const bob = await createUser(request, 'Bob Teammate');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  const crew = await createWsTeam(request, alice, teamId, 'Crew', [bob.id]);
  const { notebookId, pageId } = await createPage(request, alice, { wsId: teamId, notebook: 'Crew book', page: 'Crew list', visibility: 'private' });
  const me = { principalKind: 'user' as const, principalId: alice.id, role: 'manage' as const };
  await putGrants(request, alice, notebookId, [me, { principalKind: 'team', principalId: crew.id, role: 'edit' }]);
  await signInContext(context, alice);
  await openPage(page, teamId, pageId);
  await addPageTask(page, request, alice, teamId, pageId, 'Crew step');
  expect(await saveAsTemplate(page, 'Crew kit')).toContain('only you will see the template');

  await putGrants(request, alice, notebookId, [me, { principalKind: 'workspace', principalId: teamId, role: 'edit' }]);
  await page.reload();
  await expect(page.locator('.sync-live')).toBeAttached({ timeout: 15_000 });
  expect(await saveAsTemplate(page, 'Everyone kit')).toContain('Everyone in this workspace will be able to see and use this template');
  await eventually(
    () => api<Tpl[]>(request, 'GET', `/workspaces/${teamId}/templates`, bob.token),
    (ts) => ts.some((t) => t.name === 'Everyone kit') && !ts.some((t) => t.name === 'Crew kit'),
    'Bob sees only the workspace template',
  );
});
