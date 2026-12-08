// A section with no pages of its own but subsections with pages: the pages column lists each subsection's pages under
// a header (nested levels too), collapsible and remembered; the name opens the subsection; "No pages in this section
// yet" only when there are none anywhere under it. Saves docs/design/screens/section-subsection-pages.png.
import { expect, test } from '@playwright/test';
import { api, createUser, signInContext, SHOT } from './helpers.ts';

test('pages column: subsection pages under headers, collapsible, name opens the subsection', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sid Subsections');
  const nb = await api<{ id: string; sectionId: string }>(request, 'POST', `/workspaces/${user.wsId}/notebooks`, user.token, { name: 'Projects', visibility: 'shared' });
  const appDev = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'App Development' })).id;
  const notivelo = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'Notivelo', parentId: appDev })).id;
  const releases = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'Releases', parentId: notivelo })).id;
  const empty = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'Empty one' })).id;
  for (const title of ['Roadmap', 'Bugs', 'Design notes', 'Ideas']) await api(request, 'POST', `/sections/${notivelo}/pages`, user.token, { title });
  await api(request, 'POST', `/sections/${releases}/pages`, user.token, { title: 'v1.5.26 checklist' });
  await signInContext(context, user);

  await page.goto(`/w/${user.wsId}/notes?sec=${appDev}`);
  const col = page.locator('.pages-panel');
  await expect(col.getByRole('heading', { name: 'App Development' })).toBeVisible();
  await expect(col.getByText('No pages in this section yet.')).toHaveCount(0);
  const group = col.locator(`[data-subsection="${notivelo}"]`);
  await expect(group.getByRole('button', { name: 'Notivelo', exact: true })).toBeVisible();
  await expect(group.getByRole('tree', { name: 'Pages in Notivelo' }).getByRole('treeitem')).toHaveCount(4);
  await expect(group.locator(`[data-subsection="${releases}"]`).getByRole('treeitem', { name: /v1\.5\.26 checklist/ })).toBeVisible();
  await page.screenshot({ path: 'docs/design/screens/section-subsection-pages.png', ...SHOT });

  // Collapses, and stays collapsed after a reload.
  await group.getByRole('button', { name: 'Hide Notivelo' }).click();
  await expect(group.getByRole('treeitem')).toHaveCount(0);
  await page.reload();
  await expect(col.locator(`[data-subsection="${notivelo}"]`).getByRole('button', { name: 'Show Notivelo' })).toBeVisible();
  await expect(col.locator(`[data-subsection="${notivelo}"]`).getByRole('treeitem')).toHaveCount(0);

  // The name opens the subsection.
  await col.locator(`[data-subsection="${notivelo}"]`).getByRole('button', { name: 'Notivelo', exact: true }).click();
  await expect(col.getByRole('heading', { name: 'Notivelo' })).toBeVisible();

  // A section with nothing anywhere under it still says so.
  await page.goto(`/w/${user.wsId}/notes?sec=${empty}`);
  await expect(col.getByText('No pages in this section yet.')).toBeVisible();
});
