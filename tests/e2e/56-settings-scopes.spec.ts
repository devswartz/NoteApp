// One settings page (unified workspaces): the avatar menu opens Settings (Account, incl. Workspaces, and App sections).
// The old per-workspace settings page is gone; its links (?scope=workspace, ?s=members|teams|tags|workspace) open the
// matching tab of that workspace in Settings → Workspaces. Nothing here depends on the old workspace button.
import { expect, test, type Page } from '@playwright/test';
import { createUser, signInContext } from './helpers.ts';

const nav = (page: Page) => page.getByRole('navigation', { name: 'Settings sections' });
const SECTIONS = ['Profile', 'Workspaces', 'Appearance', 'Notifications', 'Keyboard shortcuts', 'About'];
const OLD_WORKSPACE_PAGE = ['General', 'Members', 'Teams', 'Tags'];

test('the avatar menu opens Settings with a Workspaces section; old workspace-settings links land in it', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sela Scope');
  await signInContext(context, user);
  await page.goto(`/w/${user.wsId}/notes`);

  await page.getByRole('button', { name: 'Account and settings' }).click();
  await expect(page.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Settings', exact: true }).click();
  await expect(page).toHaveURL(/scope=personal/);
  for (const s of SECTIONS) await expect(nav(page).getByRole('button', { name: s, exact: true })).toBeVisible();
  for (const s of OLD_WORKSPACE_PAGE) await expect(nav(page).getByRole('button', { name: s, exact: true })).toHaveCount(0);
  await expect(page.locator('.settings-side-title')).toHaveText('Settings');
  await expect(page.getByRole('heading', { name: 'Profile', level: 1 })).toBeVisible();

  // Settings → Workspaces lists the user's workspace.
  await nav(page).getByRole('button', { name: 'Workspaces', exact: true }).click();
  await expect(page).toHaveURL(/scope=workspaces/);
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  await expect(page.locator(`.wsx-row[data-ws-id="${user.wsId}"]`)).toBeVisible();
  await expect(page.getByRole('button', { name: 'New workspace' })).toBeVisible();

  // Old links: each opens the matching tab of the workspace in the URL.
  const oldLinks: [string, string][] = [
    ['scope=workspace', 'General'],
    ['s=workspace', 'General'],
    ['s=members', 'People'],
    ['s=teams', 'Teams'],
    ['s=tags', 'Tags'],
  ];
  for (const [q, tab] of oldLinks) {
    await page.goto(`/w/${user.wsId}/settings?${q}`);
    await expect(page).toHaveURL(new RegExp(`scope=workspaces&ws=${user.wsId}&tab=${tab === 'People' ? 'people' : tab.toLowerCase()}`));
    await expect(page.getByRole('tab', { name: tab, selected: true }), q).toBeVisible();
  }
  await page.goto(`/w/${user.wsId}/settings?s=appearance`);
  await expect(page.getByRole('heading', { name: 'Appearance', level: 1 })).toBeVisible();
});
