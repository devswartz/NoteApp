// Phones: tapping a notebook (the Notes list or the drawer's dropdown) shows its sections, tapping a section shows
// its pages, and only tapping a page opens one. Restore, deep links, search and favourites still open pages.
import { expect, test } from '@playwright/test';
import { api, createPage, createUser, openNotebookPicker, pageUrl, signInContext } from './helpers.ts';

test('mobile: notebooks and sections never open a page; Continue does', async ({ page, context, request }) => {
  const user = await createUser(request, 'Noa Notebook');
  const nb = await createPage(request, user, { notebook: 'Trip', page: 'Packing' });
  const { id: second } = await api<{ id: string }>(request, 'POST', `/sections/${nb.sectionId}/pages`, user.token, { title: 'Itinerary' });
  await createPage(request, user, { notebook: 'Work', page: 'Standup' });
  await signInContext(context, user);
  const drawer = page.getByRole('navigation', { name: 'Sidebar' });
  const notebookUrl = new RegExp(`/notes\\?nb=${nb.notebookId}$`);
  const continueRow = page.getByRole('link', { name: /^Continue:/ });

  // Nothing open yet: no Continue row.
  await page.goto(`/w/${user.wsId}/notes?nb=${nb.notebookId}`);
  await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible();
  await expect(page.getByRole('link', { name: /General/ })).toBeVisible();
  await expect(continueRow).toHaveCount(0);

  // A deep link opens the page; after that the list still shows the sections, with a Continue row.
  await page.goto(pageUrl(user.wsId, second));
  await expect(page.locator('.canvas-box').first()).toBeVisible();
  await page.goto(`/w/${user.wsId}/notes`);
  await page.getByRole('link', { name: /Trip/ }).tap();
  await expect(page).toHaveURL(notebookUrl);
  await expect(continueRow).toContainText('Itinerary');
  await continueRow.tap();
  await expect(page).toHaveURL(new RegExp(`/p/${second}`));

  // The drawer's notebook dropdown: the sections screen, and the drawer closes.
  const pickTrip = async () => {
    const menu = await openNotebookPicker(page);
    await menu.getByText('Trip', { exact: true }).tap();
  };
  await page.goto(`/w/${user.wsId}/notes`); // an open page has Back where the menu button is
  await pickTrip();
  await expect(page).toHaveURL(notebookUrl);
  await expect(drawer).not.toBeInViewport();
  await expect(page.getByRole('heading', { name: 'Trip' })).toBeVisible();
  // Again while that screen is already showing: the drawer still closes.
  await pickTrip();
  await expect(drawer).not.toBeInViewport();

  // A section name in the drawer: that section's pages, not one of them.
  await page.getByRole('button', { name: 'Open menu' }).tap();
  await drawer.getByRole('treeitem', { name: /General/ }).locator('.sb-label').tap();
  await expect(page).toHaveURL(new RegExp(`/notes\\?sec=${nb.sectionId}$`));
  await expect(drawer).not.toBeInViewport();
  await expect(page.getByRole('heading', { name: 'General' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Packing/ })).toBeVisible();

  // A deleted page is not offered.
  await api(request, 'DELETE', `/pages/${second}`, user.token);
  await page.goto(`/w/${user.wsId}/notes?nb=${nb.notebookId}`);
  await expect(page.getByRole('link', { name: /General/ })).toBeVisible();
  await expect(continueRow).toHaveCount(0);
});

test('mobile: relaunch and the Notes tab reopen the last page; search and favourites open pages', async ({ page, context, request }) => {
  const user = await createUser(request, 'Remy Restore');
  const nb = await createPage(request, user, { notebook: 'Kept', page: 'Favourite page' });
  const { id: second } = await api<{ id: string }>(request, 'POST', `/sections/${nb.sectionId}/pages`, user.token, { title: 'Zebra facts' });
  await signInContext(context, user);
  const tabbar = page.getByRole('navigation', { name: 'Primary' });
  const onSecond = new RegExp(`/p/${second}`);

  await page.goto(pageUrl(user.wsId, second));
  await expect(page.locator('.canvas-box').first()).toBeVisible();
  await page.goto(`/w/${user.wsId}`); // relaunch
  await expect(page).toHaveURL(onSecond);
  await expect(page.locator('.canvas-box').first()).toBeVisible();
  await page.goto(`/w/${user.wsId}/tasks/today`);
  await page.waitForLoadState('networkidle'); // the tab's target needs the tree
  await tabbar.getByRole('link', { name: 'Notes' }).tap();
  await expect(page).toHaveURL(onSecond);

  // Search.
  await page.goto(`/w/${user.wsId}/tasks/today`);
  await tabbar.getByRole('button', { name: 'Search' }).tap();
  const palette = page.getByRole('dialog', { name: 'Search' });
  await palette.getByPlaceholder(/Search pages and tasks/).fill('Zebra');
  await palette.locator('.palette-label', { hasText: 'Zebra facts' }).first().tap();
  await expect(page).toHaveURL(onSecond);

  // Favourites: from the drawer, and the Notes list.
  await page.goto(`/w/${user.wsId}/notes`);
  await page.getByRole('button', { name: 'Open menu' }).tap();
  const drawer = page.getByRole('navigation', { name: 'Sidebar' });
  await drawer.getByRole('treeitem', { name: /General/ }).waitFor();
  const star = async () => {
    await drawer.locator(`[data-page-id="${nb.pageId}"]`).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Add to favourites' }).click();
  };
  await star();
  await drawer.locator('.page-row', { hasText: 'Favourite page' }).first().tap();
  await expect(page).toHaveURL(new RegExp(`/p/${nb.pageId}`));
  await page.goto(`/w/${user.wsId}/notes`);
  await page.getByRole('link', { name: /Favourite page/ }).tap();
  await expect(page).toHaveURL(new RegExp(`/p/${nb.pageId}`));
});

test('mobile: Settings has no Opening choice', async ({ page, context, request }) => {
  const user = await createUser(request, 'Sol Settings');
  await signInContext(context, user);
  await page.goto(`/w/${user.wsId}/settings`);
  await expect(page.getByRole('button', { name: 'Printing' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Opening' })).toHaveCount(0);
  await page.goto(`/w/${user.wsId}/settings?s=opening`);
  await expect(page.getByRole('button', { name: 'Printing' })).toBeVisible();
  await expect(page.getByTestId('notebook-open')).toHaveCount(0);
});

test.describe('a tablet-width window', () => {
  test.use({ viewport: { width: 820, height: 1180 } });
  test('still opens a page when a notebook is picked', async ({ page, context, request }) => {
    const user = await createUser(request, 'Tab Tablet');
    const nb = await createPage(request, user, { notebook: 'Wide', page: 'Wide page' });
    await createPage(request, user, { notebook: 'Elsewhere', page: 'Other' }).then(async (o) => {
      await signInContext(context, user);
      await page.goto(pageUrl(user.wsId, o.pageId));
    });
    await expect(page.locator('.canvas-box').first()).toBeVisible();
    const menu = await openNotebookPicker(page);
    await menu.getByText('Wide', { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/p/${nb.pageId}`));
  });
});
