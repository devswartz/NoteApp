// Request access (server/routes/accessRequests.ts, migration 033): a member who opens a link to a page in a notebook
// not shared with them asks for access; the owner gets a notification, opens the request, picks a role and approves;
// the requester can then open the notebook. Owners/admins can also ask from a notebook they see by name only.
import { expect, test } from '@playwright/test';
import { api, createPage, createTeam, createUser, openNotebookPicker, pageUrl, signInContext, workspaceGroup } from './helpers.ts';

type Tree = { workspaces: { id: string; notebooks: { id: string; myRole: string }[] }[] };
const roleOf = async (request: Parameters<typeof api>[0], token: string, nb: string) =>
  (await api<Tree>(request, 'GET', '/tree', token)).workspaces.flatMap((w) => w.notebooks).find((n) => n.id === nb)?.myRole ?? null;

test('ask from a page you cannot open; the owner approves with a role from the notification', async ({ browser, request }) => {
  const owner = await createUser(request, 'Oona Owner');
  const mia = await createUser(request, 'Mia Member');
  const ws = await createTeam(request, owner, [{ user: mia, role: 'member' }], 'Studio');
  const budget = await createPage(request, owner, { wsId: ws, notebook: 'Budget', page: 'Q1 numbers', visibility: 'private' });

  // Mia follows a link to the page: not found, with Request access.
  const miaCtx = await browser.newContext();
  await signInContext(miaCtx, mia);
  const miaPage = await miaCtx.newPage();
  await miaPage.goto(pageUrl(ws, budget.pageId));
  await expect(miaPage.getByRole('heading', { name: 'Page not found' })).toBeVisible();
  await miaPage.getByRole('button', { name: 'Request access' }).click();
  const dialog = miaPage.getByRole('dialog', { name: 'Request access' });
  await dialog.getByRole('radio', { name: 'View' }).or(dialog.getByRole('button', { name: 'View', exact: true })).first().click();
  await dialog.getByPlaceholder('Why you need it').fill('To check the totals');
  await dialog.getByRole('button', { name: 'Send request' }).click();
  await expect(miaPage.getByTestId('request-pending')).toContainText('Access requested');
  await expect(miaPage.getByRole('button', { name: 'Request access' })).toHaveCount(0);

  // The owner: a notification, which opens the request.
  const ownerCtx = await browser.newContext();
  await signInContext(ownerCtx, owner);
  const op = await ownerCtx.newPage();
  await op.goto(`/w/${ws}/tasks/today`);
  await op.getByRole('button', { name: /Notifications, 1 unread/ }).click();
  await op.locator('.inbox-row', { hasText: 'Mia Member asks to open “Budget” (View)' }).click();
  const card = op.getByTestId('access-request');
  await expect(card).toHaveAttribute('data-status', 'pending');
  await expect(card).toContainText('To check the totals');
  await expect(card).toContainText(mia.email);
  // Preselected: what she asked for. Give Edit instead.
  await card.getByRole('radio', { name: 'Edit' }).or(card.getByRole('button', { name: 'Edit', exact: true })).first().click();
  await card.getByRole('button', { name: 'Approve' }).click();
  await expect(card).toHaveAttribute('data-status', 'approved');
  await expect(card).toContainText('Approved by Oona Owner');
  expect(await roleOf(request, mia.token, budget.notebookId)).toBe('edit');

  // Mia is told, and the notebook is in her dropdown now.
  await expect(miaPage.locator('.toast', { hasText: 'approved your request' })).toBeVisible();
  await miaPage.goto(pageUrl(ws, budget.pageId));
  await expect(miaPage.getByRole('heading', { name: 'Page not found' })).toHaveCount(0);
  await expect(workspaceGroup(miaPage, 'Studio').getByRole('menuitem', { name: /Budget/ }).or(miaPage.locator('.nb-picker', { hasText: 'Budget' }))).toBeVisible();
  await miaCtx.close();
  await ownerCtx.close();
});

test('an admin asks from a notebook seen by name only; a decline is shown to them', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Ned Owner');
  const ada = await createUser(request, 'Ada Admin');
  const ws = await createTeam(request, owner, [{ user: ada, role: 'admin' }], 'Workshop');
  const secret = await createPage(request, owner, { wsId: ws, notebook: 'Payroll', page: 'Salaries', visibility: 'private' });
  const mine = await createPage(request, ada, { wsId: ws, notebook: 'Ada notes', page: 'Hello' });
  await signInContext(context, ada);
  await page.goto(pageUrl(ws, mine.pageId));

  await openNotebookPicker(page);
  await workspaceGroup(page, 'Workshop').locator('.nb-other').getByRole('menuitem', { name: /Payroll/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Payroll' });
  await dialog.getByRole('button', { name: 'Request access' }).click();
  await page.getByRole('dialog', { name: 'Request access' }).getByRole('button', { name: 'Send request' }).click();
  await expect(dialog.getByTestId('request-pending')).toBeVisible();
  // Asking again shows the same open request (one request, one notification for the owner).
  const reqs = await api<{ outgoing: { id: string; status: string }[] }>(request, 'GET', '/access-requests', ada.token);
  expect(reqs.outgoing.filter((r) => r.status === 'pending')).toHaveLength(1);

  // The owner declines (API); Ada's request page shows it.
  await api(request, 'POST', `/access-requests/${reqs.outgoing[0]!.id}/decline`, owner.token);
  await expect(page.locator('.toast', { hasText: 'declined your request' })).toBeVisible();
  await page.goto(`/w/${ws}/requests/${reqs.outgoing[0]!.id}`);
  await expect(page.getByTestId('access-request')).toHaveAttribute('data-status', 'declined');
  expect(await roleOf(request, ada.token, secret.notebookId)).toBeNull();
});
