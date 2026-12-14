// Subsections show once: in the section tree (panel 1), as in OneNote. The pages column (panel 2) lists only the
// selected section's own pages, never its subsections or their pages (v1.5.27 listed them there too, which Devon
// found redundant). A section with only subsections says it has no pages; its subsections open from the tree.
import { expect, test } from '@playwright/test';
import { api, createUser, signInContext } from './helpers.ts';

test('pages column lists only the section’s own pages; subsections are in the section tree', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sid Subsections');
  const nb = await api<{ id: string; sectionId: string }>(request, 'POST', `/workspaces/${user.wsId}/notebooks`, user.token, { name: 'Projects', visibility: 'shared' });
  const appDev = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'App Development' })).id;
  const notivelo = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'Notivelo', parentId: appDev })).id;
  await api(request, 'POST', `/sections/${appDev}/pages`, user.token, { title: 'Overview' });
  for (const title of ['Roadmap', 'Bugs']) await api(request, 'POST', `/sections/${notivelo}/pages`, user.token, { title });
  await signInContext(context, user);

  await page.goto(`/w/${user.wsId}/notes?sec=${appDev}`);
  const col = page.locator('.pages-panel');
  await expect(col.getByRole('heading', { name: 'App Development' })).toBeVisible();
  // Only its own page; no subsection header, no subsection pages.
  await expect(col.getByRole('treeitem')).toHaveCount(1);
  await expect(col.getByRole('treeitem', { name: /Overview/ })).toBeVisible();
  await expect(col.getByText('Notivelo', { exact: true })).toHaveCount(0);
  await expect(col.getByText('Roadmap')).toHaveCount(0);
  await expect(col.locator('[data-subsection]')).toHaveCount(0);

  // The subsection is in the section tree, and opening it there shows its pages in the pages column.
  const sections = page.getByRole('tree', { name: 'Sections' });
  await sections.getByRole('treeitem', { name: /Notivelo/ }).click();
  await expect(col.getByRole('heading', { name: 'Notivelo' })).toBeVisible();
  await expect(col.getByRole('treeitem')).toHaveCount(2);
  await expect(col.getByRole('treeitem', { name: /Roadmap/ })).toBeVisible();

  // A section whose pages are all in subsections: the column says it has none of its own.
  const parentOnly = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'Archive' })).id;
  const old = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: '2025', parentId: parentOnly })).id;
  await api(request, 'POST', `/sections/${old}/pages`, user.token, { title: 'Old notes' });
  await page.goto(`/w/${user.wsId}/notes?sec=${parentOnly}`);
  await expect(col.getByRole('heading', { name: 'Archive' })).toBeVisible();
  await expect(col.getByText('No pages in this section yet.')).toBeVisible();
  await expect(col.getByText('Old notes')).toHaveCount(0);
});
