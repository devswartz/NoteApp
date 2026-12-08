// Workspace icons (docs/design/workspace-icons.md): an icon picked in Settings → Workspaces → General is kept and
// shows in the notebook dropdown's workspace header; notebooks show the binder glyph, never a workspace icon.
// The screenshot (docs/design/screens/workspace-icons.png) only with SHOTS=1:
//   SHOTS=1 E2E_BASE_URL=http://127.0.0.1:<port> npx playwright test tests/e2e/72-workspace-icons --project=chromium
import { expect, test } from '@playwright/test';
import { api, createPage, createTeam, createUser, openNotebookPicker, openPage, signInContext } from './helpers.ts';

test('picking a workspace icon persists and shows in the notebook dropdown', async ({ page, context, request }) => {
  const user = await createUser(request, 'Iris Icon');
  const p = await createPage(request, user, { notebook: 'Home', page: 'Hello' });
  const church = await createTeam(request, user, [], 'Church');
  await signInContext(context, user);

  // A new workspace starts with the neutral folder.
  await page.goto(`/w/${church}/settings?scope=workspaces&ws=${church}&tab=general`);
  const picker = page.getByTestId('ws-icon-picker');
  await expect(picker.getByRole('radio', { name: 'Folder' })).toHaveAttribute('aria-checked', 'true');
  await picker.getByRole('radio', { name: 'Church' }).click();
  await picker.getByRole('radio', { name: 'Colour #10b981' }).click();
  await expect(picker.getByRole('radio', { name: 'Colour #10b981' })).toHaveAttribute('aria-checked', 'true');

  // Kept: after a reload, and in the API.
  await page.reload();
  await expect(page.getByTestId('ws-icon-picker').getByRole('radio', { name: 'Church' })).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.wsx-head .ws-icon')).toHaveAttribute('data-icon', 'church');
  const list = await api<{ id: string; icon: string | null; iconColor: string | null }[]>(request, 'GET', '/workspaces', user.token);
  expect(list.find((w) => w.id === church)).toMatchObject({ icon: 'church', iconColor: '#10b981' });

  // The dropdown: the workspace header has its icon; notebooks have the notebook glyph.
  await openPage(page, user.wsId, p.pageId);
  const menu = await openNotebookPicker(page);
  await expect(menu.locator(`.nb-ws-group[data-ws-id="${church}"] .nb-ws-head .ws-icon`)).toHaveAttribute('data-icon', 'church');
  await expect(menu.locator(`.nb-ws-group[data-ws-id="${user.wsId}"] .nb-ws-head .ws-icon`)).toHaveAttribute('data-icon', 'folder');
  await expect(menu.locator('.nb-ws-head .nb-glyph')).toHaveCount(0);
  await expect(menu.getByRole('menuitem', { name: /Home/ }).locator('.nb-glyph')).toBeVisible();
});

test('screenshot: the dropdown with Personal, Work and Church', async ({ page, context, request }) => {
  test.skip(!process.env.SHOTS, 'screenshots only on request (SHOTS=1)');
  const user = await createUser(request, 'Dana Demo');
  await api(request, 'PATCH', `/workspaces/${user.wsId}`, user.token, { name: 'Personal', icon: 'home', iconColor: '#6366f1' });
  const p = await createPage(request, user, { notebook: 'Journal', page: 'Today' });
  await createPage(request, user, { wsId: user.wsId, notebook: 'Recipes', page: 'Soup' });
  const work = await createTeam(request, user, [], 'Work');
  await api(request, 'PATCH', `/workspaces/${work}`, user.token, { icon: 'briefcase', iconColor: '#0ea5e9' });
  await createPage(request, user, { wsId: work, notebook: 'Projects', page: 'Plan' });
  await createPage(request, user, { wsId: work, notebook: 'Meetings', page: 'Monday' });
  const church = await createTeam(request, user, [], 'Church');
  await api(request, 'PATCH', `/workspaces/${church}`, user.token, { icon: 'church', iconColor: '#10b981' });
  await createPage(request, user, { wsId: church, notebook: 'Sermons', page: 'Advent' });
  // Notebook colours, so the glyph's tint shows.
  const tree = await api<{ workspaces: { notebooks: { id: string; name: string }[] }[] }>(request, 'GET', '/tree', user.token);
  const colours: Record<string, string> = { Journal: '#f59e0b', Recipes: '#ef4444', Projects: '#6366f1', Meetings: '#14b8a6', Sermons: '#8b5cf6' };
  for (const nb of tree.workspaces.flatMap((w) => w.notebooks)) if (colours[nb.name]) await api(request, 'PATCH', `/notebooks/${nb.id}`, user.token, { color: colours[nb.name] });
  await signInContext(context, user);
  await openPage(page, user.wsId, p.pageId);
  const menu = await openNotebookPicker(page);
  await expect(menu.locator('.nb-ws-group')).toHaveCount(3);
  await expect(menu.locator('.nb-ws-head .ws-icon[data-icon="church"]')).toBeVisible();
  await page.waitForTimeout(300);
  const box = (await menu.boundingBox())!;
  await page.screenshot({ path: 'docs/design/screens/workspace-icons.png', clip: { x: Math.max(0, box.x - 260), y: Math.max(0, box.y - 60), width: box.width + 280, height: box.height + 80 } });
});
