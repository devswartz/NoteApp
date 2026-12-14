// Phones drill down instead of showing two panels: a section's screen lists its subsections once (rows that open
// them) and then only its own pages; a subsection's pages are on the subsection's own screen, not repeated here.
import { expect, test } from '@playwright/test';
import { api, createUser, signInContext } from './helpers.ts';

test('phone section screen: subsections as rows, only its own pages', async ({ page, context, request }) => {
  const user = await createUser(request, 'Pia Phone');
  const nb = await api<{ id: string; sectionId: string }>(request, 'POST', `/workspaces/${user.wsId}/notebooks`, user.token, { name: 'Projects', visibility: 'shared' });
  const appDev = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'App Development' })).id;
  const notivelo = (await api<{ id: string }>(request, 'POST', `/notebooks/${nb.id}/sections`, user.token, { name: 'Notivelo', parentId: appDev })).id;
  await api(request, 'POST', `/sections/${appDev}/pages`, user.token, { title: 'Overview' });
  await api(request, 'POST', `/sections/${notivelo}/pages`, user.token, { title: 'Roadmap' });
  await signInContext(context, user);

  await page.goto(`/w/${user.wsId}/notes?nb=${nb.id}&sec=${appDev}`);
  const subs = page.getByRole('region', { name: 'Subsections' });
  const pages = page.getByRole('region', { name: 'Pages' });
  await expect(subs.getByRole('link', { name: /Notivelo/ })).toBeVisible();
  await expect(pages.getByRole('link', { name: /Overview/ })).toBeVisible();
  await expect(pages.getByRole('link')).toHaveCount(1);
  // Nothing on the section screen repeats the subsection's page. (The closed sidebar drawer, slid off-screen, still
  // holds the tree with its pages, so the check is scoped to the main area.)
  await expect(page.getByRole('main').getByText('Roadmap')).toHaveCount(0);

  // The subsection's row opens its screen, with its pages.
  await subs.getByRole('link', { name: /Notivelo/ }).tap();
  await expect(page).toHaveURL(new RegExp(`sec=${notivelo}`));
  await expect(page.getByRole('region', { name: 'Pages' }).getByRole('link', { name: /Roadmap/ })).toBeVisible();
});
