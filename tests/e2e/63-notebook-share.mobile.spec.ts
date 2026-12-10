// Notebook Share dialog on a phone (390×844): reachable from the drawer's notebook menu, fits the screen, and shares
// with a Team and "Everyone in <workspace>".
import { expect, test } from '@playwright/test';
import { createPage, createTeam, createUser, createWsTeam, getGrants, openNotebookShare, signInContext, treeNotebookIds, SHOT } from './helpers.ts';

test('share a notebook with a Team and everyone from a phone', async ({ page, context, request }) => {
  const alice = await createUser(request, 'Alice Phone');
  const bob = await createUser(request, 'Bob Pocket');
  const ws = await createTeam(request, alice, [{ user: bob, role: 'member' }], 'Phone Co');
  const team = await createWsTeam(request, alice, ws, 'Field', [bob.id]);
  const { notebookId, pageId } = await createPage(request, alice, { wsId: ws, notebook: 'Site visits', page: 'Monday', visibility: 'private' });
  await signInContext(context, alice);

  await page.goto(`/w/${ws}/p/${pageId}`);
  await expect(page.locator('.ProseMirror').first()).toBeVisible();
  await page.goto(`/w/${ws}/notes`);
  await page.getByRole('button', { name: 'Open menu' }).click();
  const dlg = await openNotebookShare(page);

  // The sheet fits the screen: nothing sticks out to the right.
  const vw = page.viewportSize()!.width;
  for (const el of [dlg, dlg.getByLabel('Access for everyone in Phone Co'), dlg.getByRole('button', { name: /^Remove Alice Phone/ })]) {
    const box = (await el.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(vw + 1);
  }

  await dlg.getByRole('combobox', { name: 'Add people or Teams' }).fill('Fie');
  await dlg.getByRole('option', { name: /^Field Team/ }).click();
  await dlg.getByLabel('Access for Field').selectOption('view');
  await dlg.getByLabel('Access for everyone in Phone Co').selectOption('edit');
  if (process.env.SHOTS) await dlg.getByRole('heading').first().click(); // close the people suggestions
  if (process.env.SHOTS) await page.screenshot({ path: 'docs/design/screens/share-dialog-mobile.png', ...SHOT });
  await dlg.getByRole('button', { name: 'Save' }).click();
  await expect(dlg).toHaveCount(0);

  const g = (await getGrants(request, alice, notebookId)).grants.map((x) => `${x.principalKind}:${x.principalId}:${x.role}`).sort();
  expect(g).toEqual([`team:${team.id}:view`, `user:${alice.id}:manage`, `workspace:${ws}:edit`].sort());
  expect(await treeNotebookIds(request, bob)).toContain(notebookId);
});
