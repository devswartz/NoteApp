// Phones: a saved view with only its workspaces changed shows as modified, and "Reset view" in the top bar's menu
// is offered for it, like the Reset by the title.
import { expect, test } from '@playwright/test';
import { api, createTask, createTeam, createUser, signInContext, taskRow, tasksUrl, wsChips } from './helpers.ts';

test('phone: Reset view is offered when only a saved view’s workspaces were changed', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Tess Ticks');
  const work = await createTeam(request, owner, [], 'Slip Yard');
  const personalName = (await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', owner.token)).find((w) => w.id === owner.wsId)!.name;
  await createTask(request, owner, owner.wsId, { title: 'Buy twine', audience: 'private' });
  await createTask(request, owner, work, { title: 'Tar the slip', audience: 'workspace' });
  const view = await api<{ id: string }>(request, 'POST', '/saved-views', owner.token, { name: 'Yard jobs', query: { filters: {}, sort: 'due', group: 'none', base: 'all' }, workspaces: [work], presentation: 'list' });
  await signInContext(context, owner);
  await page.goto(`${tasksUrl(owner.wsId, 'all')}?view=${view.id}`);
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
  await expect(taskRow(page, 'Buy twine')).toHaveCount(0);
  const resetItem = page.getByRole('menuitem', { name: 'Reset view' });
  await page.getByRole('button', { name: 'View options' }).click();
  await expect(resetItem).toBeDisabled();
  await page.keyboard.press('Escape');

  await wsChips(page).getByRole('button', { name: personalName }).click();
  await expect(taskRow(page, 'Buy twine')).toBeVisible();
  await page.getByRole('button', { name: 'View options' }).click();
  await expect(resetItem).toBeEnabled();
  await resetItem.click();
  await expect(taskRow(page, 'Buy twine')).toHaveCount(0);
  await expect(taskRow(page, 'Tar the slip')).toBeVisible();
});
