// The tag editor in Settings → Workspaces → Tags (docs/design/tag-editor.md): counts, New tag, inline rename with a
// duplicate check, recolour, delete with the count in the confirm; viewers only look.
import { expect, test } from '@playwright/test';
import { api, createTask, createTeam, createUser, signInContext } from './helpers.ts';

const tagsUrl = (ws: string) => `/w/${ws}/settings?scope=workspaces&ws=${ws}&tab=tags`;

test('an admin adds, renames, recolours and deletes tags; the list counts tasks', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Tess Tagger');
  const ws = await createTeam(request, owner, [], 'Tag WS');
  const waiting = await api<{ id: string }>(request, 'POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Waiting', color: '#f59e0b' });
  const home = await api<{ id: string }>(request, 'POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Home', color: '#10b981' });
  await createTask(request, owner, ws, { title: 'Call plumber', tagIds: [waiting.id, home.id], audience: 'workspace' });
  await createTask(request, owner, ws, { title: 'Wait for parts', tagIds: [waiting.id], audience: 'workspace' });
  const done = await createTask(request, owner, ws, { title: 'Done already', tagIds: [waiting.id], audience: 'workspace' });
  await api(request, 'PATCH', `/tasks/${done.id}`, owner.token, { status: 'done' });

  await signInContext(context, owner);
  await page.goto(tagsUrl(ws));
  const row = (name: string) => page.locator(`.tag-row[data-tag="${name}"]`);
  await expect(row('Waiting').locator('.tag-usage')).toHaveText('3 tasks');
  await expect(row('Home').locator('.tag-usage')).toHaveText('1 task');

  // New tag, no task needed; a name in use (any case) is refused.
  await page.getByRole('button', { name: 'New tag' }).click();
  const field = page.getByRole('textbox', { name: 'Tag name' });
  await field.fill('waiting');
  await expect(page.getByRole('alert')).toContainText('already exists');
  await field.press('Enter');
  await expect(row('Waiting')).toHaveCount(1);
  await field.fill('Errands');
  await page.getByRole('button', { name: 'Colour #ec4899' }).click();
  await field.press('Enter');
  await expect(row('Errands').locator('.tag-usage')).toHaveText('No tasks');
  await expect(row('Errands').locator('.label-dot')).toHaveCSS('background-color', 'rgb(236, 72, 153)');

  // Rename inline: a duplicate is refused, a free name saves.
  await page.getByRole('button', { name: 'Rename Errands' }).click();
  const rename = page.getByRole('textbox', { name: 'Rename tag Errands' });
  await rename.fill('HOME');
  await expect(page.getByRole('alert')).toContainText('already exists');
  await rename.fill('Shopping');
  await rename.press('Enter');
  await expect(row('Shopping')).toBeVisible();
  await expect(row('Errands')).toHaveCount(0);

  // Recolour.
  await page.getByRole('button', { name: 'Colour of Shopping' }).click();
  await page.getByRole('button', { name: 'Colour #0ea5e9' }).click();
  await expect(row('Shopping').locator('.label-dot')).toHaveCSS('background-color', 'rgb(14, 165, 233)');

  if (process.env.CASA_SHOT) await page.locator('.wsx-panel').screenshot({ path: process.env.CASA_SHOT });

  // Delete: the confirm says how many tasks lose it, and it comes off them.
  await page.getByRole('button', { name: 'Delete Waiting' }).click();
  await expect(page.getByRole('dialog')).toContainText('3 tasks lose this tag');
  await page.getByRole('dialog').getByRole('button', { name: 'Delete tag' }).click();
  await expect(row('Waiting')).toHaveCount(0);
  const tasks = await api<{ title: string; tagIds?: string[] }[]>(request, 'GET', '/tasks', owner.token);
  expect(tasks.find((t) => t.title === 'Call plumber')?.tagIds).toEqual([home.id]);
  expect(tasks.find((t) => t.title === 'Wait for parts')?.tagIds ?? []).toEqual([]);
});

test('a member can add a tag but not rename or delete; a viewer only looks', async ({ page, context, request }) => {
  const owner = await createUser(request, 'Olive Owner');
  const member = await createUser(request, 'Mia Member');
  const viewer = await createUser(request, 'Vic Viewer');
  const ws = await createTeam(request, owner, [{ user: member, role: 'member' }, { user: viewer, role: 'viewer' }], 'Roles WS');
  await api(request, 'POST', `/workspaces/${ws}/tags`, owner.token, { name: 'Shared' });

  await signInContext(context, viewer);
  await page.goto(tagsUrl(ws));
  await expect(page.locator('.tag-row[data-tag="Shared"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'New tag' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Rename Shared' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete Shared' })).toHaveCount(0);

  const other = await context.browser()!.newContext();
  const memberPage = await other.newPage();
  await signInContext(other, member);
  await memberPage.goto(tagsUrl(ws));
  await expect(memberPage.getByRole('button', { name: 'New tag' })).toBeVisible();
  await expect(memberPage.getByRole('button', { name: 'Rename Shared' })).toHaveCount(0);
  await expect(memberPage.getByRole('button', { name: 'Delete Shared' })).toHaveCount(0);
  await other.close();
});
