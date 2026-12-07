// Settings → Workspaces on a phone: Settings list → Workspaces → one workspace → back, one screen at a time.
// SHOTS=1 also saves docs/design/screens/settings-workspaces-mobile*.png.
import { expect, test } from '@playwright/test';
import { api, createTeam, createUser, signInContext, SHOT } from './helpers.ts';

const SHOTS = !!process.env.SHOTS;

test('mobile: Settings → Workspaces → a workspace and back; New workspace; tabs fit the phone', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Pam Phone');
  const mel = await createUser(request, 'Mo Member');
  const ws = await createTeam(request, owner, [{ user: mel, role: 'member' }], 'Phone Club');
  await signInContext(context, owner);

  await page.goto(`/w/${owner.wsId}/settings?scope=personal`);
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Workspaces' }).click();
  await expect(page.getByRole('heading', { name: 'Workspaces', level: 1 })).toBeVisible();
  const row = page.locator(`.wsx-row[data-ws-id="${ws}"]`);
  await expect(row).toContainText('Phone Club');
  await expect(page.getByRole('radio', { name: 'Default workspace: Phone Club' })).toBeVisible();
  // Rows are comfortable tap targets and nothing scrolls sideways.
  expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  if (SHOTS) await page.screenshot({ path: 'docs/design/screens/settings-workspaces-mobile.png', ...SHOT });

  // Open it: People with the members, tabs reachable.
  await row.click();
  await expect(page.getByRole('heading', { name: 'Phone Club', level: 1 })).toBeVisible();
  await expect(page.locator('.member-row', { hasText: 'Mo Member' })).toBeVisible();
  for (const t of ['People', 'Teams', 'Tags', 'General']) await expect(page.getByRole('tab', { name: t })).toBeAttached();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  if (SHOTS) await page.screenshot({ path: 'docs/design/screens/settings-workspace-detail-mobile.png', ...SHOT });
  await page.getByRole('tab', { name: 'Teams' }).click();
  await expect(page.getByRole('button', { name: 'New team' })).toBeVisible();

  // Back: the list, then Settings.
  await page.getByRole('link', { name: 'Workspaces' }).click();
  await expect(row).toBeVisible();
  await page.locator('.settings-back').click();
  await expect(page.getByRole('navigation', { name: 'Settings sections' })).toBeVisible();

  // New workspace from the phone.
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Workspaces' }).click();
  await page.getByRole('button', { name: 'New workspace' }).click();
  await page.getByRole('dialog', { name: 'New workspace' }).getByLabel('Name').fill('Pocket');
  await page.getByRole('dialog', { name: 'New workspace' }).getByRole('button', { name: 'Create' }).click();
  await expect(page.getByRole('heading', { name: 'Pocket', level: 1 })).toBeVisible();
  expect((await api<{ name: string }[]>(request, 'GET', '/workspaces', owner.token)).map((w) => w.name)).toContain('Pocket');
});
