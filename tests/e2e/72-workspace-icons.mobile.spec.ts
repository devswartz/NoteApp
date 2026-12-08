// Workspace icons on a phone: pick one in Settings → Workspaces → General (tap targets, nothing sideways); it is
// kept and names the workspace's group on the Notes screen.
import { expect, test } from '@playwright/test';
import { createPage, createTeam, createUser, signInContext } from './helpers.ts';

test('phone: pick an emoji workspace icon; it persists and shows on the Notes screen', async ({ page, context, request }) => {
  const user = await createUser(request, 'Milo Mobile');
  await createPage(request, user, { notebook: 'Home', page: 'Hello' });
  const band = await createTeam(request, user, [], 'Band');
  await createPage(request, user, { wsId: band, notebook: 'Setlists', page: 'Gig' });
  await signInContext(context, user);

  await page.goto(`/w/${band}/settings?scope=workspaces&ws=${band}&tab=general`);
  const picker = page.getByTestId('ws-icon-picker');
  const star = picker.getByRole('radio', { name: 'Star' });
  expect((await star.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await picker.getByRole('radio', { name: 'Emoji…' }).click();
  await picker.getByRole('textbox', { name: 'Emoji' }).fill('🎸');
  await expect(picker.getByRole('radio', { name: 'Emoji…' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.wsx-head .ws-icon')).toHaveAttribute('data-icon', 'emoji');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  if (process.env.SHOTS) await page.screenshot({ path: 'docs/design/screens/workspace-icons-settings-mobile.png' });

  await page.reload();
  await expect(page.locator('.wsx-head .ws-icon')).toContainText('🎸');

  await page.goto(`/w/${user.wsId}/notes`);
  const group = page.locator(`.drill-ws-group[data-ws-id="${band}"]`);
  await expect(group.locator('.group-title .ws-icon')).toContainText('🎸');
  await expect(group.locator('.drill-row', { hasText: 'Setlists' }).locator('.nb-glyph')).toBeVisible();
  await expect(group.locator('.group-title .nb-glyph')).toHaveCount(0);
  if (process.env.SHOTS) await page.screenshot({ path: 'docs/design/screens/workspace-icons-notes-mobile.png' });
});
