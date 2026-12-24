// Unified workspaces (chunk A) on a phone: the drawer has no workspace switcher; its notebook dropdown and the
// Notes screen list every workspace's notebooks, grouped; the top bar names what is open, not a workspace.
import { expect, test } from '@playwright/test';
import { createPage, createTeam, createUser, openNotebookPicker, openPage, signInContext, workspaceGroup, SHOT } from './helpers.ts';

test('phone: grouped notebook dropdown in the drawer and grouped Notes screen', async ({ page, context, request }) => {
  const user = await createUser(request, 'Pia Phone');
  const personal = await createPage(request, user, { notebook: 'Pocket Notes', page: 'Groceries' });
  const teamId = await createTeam(request, user, [], 'Field Team');
  const work = await createPage(request, user, { wsId: teamId, notebook: 'Site Visits', page: 'Visit 1' });
  await signInContext(context, user);
  await openPage(page, user.wsId, personal.pageId);

  // The Notes screen lists both workspaces' notebooks under their names.
  await page.goto(`/w/${user.wsId}/notes`);
  await expect(page.locator(`.drill-ws-group[data-ws-id="${user.wsId}"]`)).toContainText('Pocket Notes');
  await expect(page.locator(`.drill-ws-group[data-ws-id="${teamId}"]`)).toContainText('Site Visits');

  // The drawer: no workspace switcher; the dropdown groups by workspace.
  const menu = await openNotebookPicker(page);
  await expect(page.locator('.ws-switch')).toHaveCount(0);
  await expect(menu.locator('.nb-ws-group')).toHaveCount(2);
  await expect(workspaceGroup(page, 'Field Team').getByRole('menuitem', { name: /Site Visits/ })).toBeVisible();
  await page.screenshot({ path: 'docs/design/screens/unified-dropdown-mobile.png', ...SHOT });

  await workspaceGroup(page, 'Field Team').getByRole('menuitem', { name: /Site Visits/ }).click();
  // A notebook opens its sections, never a page (#498).
  await expect(page).toHaveURL(new RegExp(`/w/${teamId}/notes\\?nb=${work.notebookId}$`));
  // The top bar shows the notebook, never the workspace name.
  await expect(page.locator('.mobile-top')).not.toContainText('Field Team');
});
