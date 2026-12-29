// Settings → Delete account: explains what happens, needs the password, signs out and returns to the login page.
import { expect, test } from '@playwright/test';
import { PASSWORD, api, createTeam, createUser, signInContext } from './helpers.ts';

test('delete account: wrong password is refused, the right one deletes, signs out and ends at login', async ({ page, context, request }) => {
  const admin = await createUser(request, 'Ada Admin');
  const owner = await createUser(request, 'Olga Owner');
  const helper = await createUser(request, 'Hal Helper');
  const handedOver = await createTeam(request, owner, [{ user: admin, role: 'admin' }], 'Handed Over Team');
  const plain = await createTeam(request, owner, [{ user: helper, role: 'member' }], 'Plain Members Team');
  // A private notebook the owner shared with one person, and one nobody else can open.
  const sharedNb = (await api<{ id: string }>(request, 'POST', `/workspaces/${plain}/notebooks`, owner.token, { name: 'Shared With Hal', visibility: 'private' })).id;
  await api(request, 'POST', `/notebooks/${sharedNb}/grants`, owner.token, { principalKind: 'user', principalId: helper.id, role: 'edit' });
  const ownNb = (await api<{ id: string }>(request, 'POST', `/workspaces/${plain}/notebooks`, owner.token, { name: 'Only Olga', visibility: 'private' })).id;

  await signInContext(context, owner);
  await page.goto(`/w/${owner.wsId}/settings`);
  const card = page.locator('section.danger-zone', { hasText: 'Delete account' });
  await expect(card.getByRole('heading', { name: 'Delete account' })).toBeVisible();
  // What is deleted, what stays, and which workspaces are affected.
  await expect(card).toContainText('Stays:');
  await expect(card.getByTestId('transfer-ws-list')).toContainText('Handed Over Team');
  await expect(card.getByTestId('transfer-ws-list')).toContainText('Ada Admin');
  await expect(card.getByTestId('transfer-ws-list')).toContainText('Plain Members Team');
  await expect(card.getByTestId('transfer-ws-list')).toContainText('Hal Helper');
  await expect(card).not.toContainText('for everyone'); // a workspace others are in is never deleted
  await expect(card.getByTestId('kept-notebooks')).toHaveText('Notebooks you shared: 1 private notebook that other people can open stays for them.');
  await expect(card.getByTestId('shared-pages-deleted')).toHaveCount(0);

  await card.getByRole('button', { name: 'Delete account…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete your account?' });
  const confirm = dialog.getByRole('button', { name: 'Delete my account' });
  await expect(confirm).toBeDisabled(); // no password yet

  await dialog.getByLabel('Password').fill('not-the-password');
  await confirm.click();
  await expect(dialog.getByText('Incorrect password')).toBeVisible();
  await expect(dialog).toBeVisible(); // still signed in, nothing deleted
  expect((await request.post('/api/auth/login', { data: { email: owner.email, password: PASSWORD } })).status()).toBe(200);

  await dialog.getByLabel('Password').fill(PASSWORD);
  await confirm.click();
  await expect(page).toHaveURL(/\/login/);
  // Said on the fresh page the sign-out loads (src/lib/freshPage.ts sayAfterReload).
  await expect(page.getByText(/^Your .+ account was deleted\.$/)).toBeVisible();

  // Gone for real: can't sign in; both workspaces outlived them, each with a new owner.
  expect((await request.post('/api/auth/login', { data: { email: owner.email, password: PASSWORD } })).status()).toBe(401);
  const members = await api<{ members: { id: string; role: string }[] }>(request, 'GET', `/workspaces/${handedOver}/members`, admin.token);
  expect(members.members.find((m) => m.id === admin.id)?.role).toBe('owner');
  const helperWorkspaces = await api<{ id: string }[]>(request, 'GET', '/workspaces', helper.token);
  expect(helperWorkspaces.some((w) => w.id === plain)).toBe(true);
  const plainMembers = await api<{ members: { id: string; role: string }[] }>(request, 'GET', `/workspaces/${plain}/members`, helper.token);
  expect(plainMembers.members.find((m) => m.id === helper.id)?.role).toBe('owner');
  // The notebook shared with Hal is still his to open, and he manages it now; the unshared one is gone.
  const grants = await api<{ grants: { principalId: string; role: string }[] }>(request, 'GET', `/notebooks/${sharedNb}/grants`, helper.token);
  expect(grants.grants.find((g) => g.principalId === helper.id)?.role).toBe('manage');
  expect((await request.get(`/api/notebooks/${ownNb}/grants`, { headers: { authorization: `Bearer ${helper.token}` } })).status()).toBe(404);
});
