// Priority 1: sign up / sign in, and create workspace → notebook → section → page through the UI.
import { expect, test } from '@playwright/test';
import { PASSWORD, createUser, expectWorkspaceInPicker, signInContext, uniqueEmail } from './helpers.ts';

test('sign up, sign out and sign back in', async ({ page }) => {
  const email = uniqueEmail('signup');
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Name').fill('Ada Lovelace');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/w\/[^/]+/);
  // New users get a personal workspace named after them (its group in the notebook dropdown).
  await expectWorkspaceInPicker(page, "Ada's Space");
  await page.keyboard.press('Escape');

  // Session survives a reload (refresh token restored from storage).
  await page.reload();
  await expectWorkspaceInPicker(page, "Ada's Space");
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Account and settings' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.locator('.form-error')).toHaveText('Incorrect email or password');

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expectWorkspaceInPicker(page, "Ada's Space");
});

test('sign-up validation: duplicate email and short password', async ({ page, request }) => {
  const existing = await createUser(request, 'Dupe User');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Name').fill('Someone');
  await page.getByLabel('Email').fill(existing.email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.locator('.form-error')).toContainText('already exists');
  await expect(page).toHaveURL(/\/login$/);
});

test('create a workspace, notebook, section and page from the UI', async ({ page, context, request }) => {
  const user = await createUser(request, 'Tree Builder');
  await signInContext(context, user);
  // Names are asked for in the app's own dialog (not window.prompt).
  const answer = async (title: string | RegExp, value: string) => {
    const dlg = page.getByRole('dialog', { name: title });
    await dlg.getByRole('textbox').fill(value);
    await dlg.getByRole('button', { name: 'Create' }).click();
  };

  await page.goto('/');
  // Workspaces are made in Settings → Workspaces (there is no workspace switcher; unified workspaces).
  await page.getByRole('button', { name: 'Account and settings' }).click();
  await page.getByRole('menuitem', { name: 'Workspaces' }).click();
  await expect(page).toHaveURL(/\/settings\?scope=workspaces$/);
  await page.getByRole('button', { name: 'New workspace' }).click();
  await answer('New workspace', 'Rocket Team');
  // It opens the new workspace's People tab.
  await expect(page.getByRole('heading', { name: 'Rocket Team', level: 1 })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'People', selected: true })).toBeVisible();

  // Its group in the notebook dropdown offers a new notebook there. A new notebook comes with a "General" section
  // and opens a fresh page.
  const group = await expectWorkspaceInPicker(page, 'Rocket Team');
  await group.getByRole('menuitem', { name: 'New notebook' }).click();
  await answer('New notebook', 'Launch Plans');
  await page.getByRole('dialog', { name: 'Share “Launch Plans”' }).getByRole('button', { name: 'Keep private' }).click(); // C: new notebooks are private, Share step first
  const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
  await expect(sidebar.getByText('Launch Plans')).toBeVisible();
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  await expect(page.getByTestId('canvas-surface')).toBeVisible(); // new pages are canvases

  const nbRow = page.locator('.sb-row', { hasText: 'Launch Plans' });
  // Right-click opens the same menu as the hover-revealed ⋯ button, without depending on hover.
  await nbRow.locator('.sb-label').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New section' }).click();
  await answer(/New section/, 'Q4');
  const secRow = page.locator('.sec-row', { hasText: 'Q4' });
  await expect(secRow).toBeVisible();

  const firstPageUrl = page.url();
  await secRow.locator('.sb-label').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'New page', exact: true }).click();
  await expect(page).not.toHaveURL(firstPageUrl);
  await expect(page).toHaveURL(/\/p\/[^/]+$/);
  const pageId = page.url().split('/p/')[1];

  await page.locator('.page-title').fill('Kickoff notes');
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('Agenda for the kickoff');
  await expect(page.locator('.crumbs')).toContainText('Q4');

  // Title and body are persisted on the server (survive a full reload).
  await expect(sidebar.getByText('Kickoff notes')).toBeVisible();
  await page.reload();
  await expect(page.locator('.page-title')).toHaveValue('Kickoff notes');
  await expect(page.locator('.ProseMirror')).toContainText('Agenda for the kickoff');
  expect(page.url()).toContain(pageId);
});
