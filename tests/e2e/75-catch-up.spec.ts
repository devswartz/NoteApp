// Catch up (the bell's second tab, docs/design/catch-up-api.md): others' changes in shared notebooks, grouped by
// notebook then page; never in the bell badge; hidden entirely when Catch up is off.
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { api, createPage, createTeam, createUser, signInContext, tasksUrl } from './helpers.ts';

const bell = (p: Page) => p.locator('.bell-btn:visible').first();

test('Catch up lists others’ changes quietly; mark all read empties it', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Writer');
  const bob = await createUser(request, 'Bob Reader');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  const { pageId } = await createPage(request, alice, { wsId: teamId, notebook: 'Projects', page: 'Roadmap' });
  await api(request, 'POST', `/pages/${pageId}/comments`, alice.token, { threadId: randomUUID(), quote: 'q', body: 'Budget moved to Q2' });
  const task = await api<{ id: string }>(request, 'POST', `/workspaces/${teamId}/tasks`, alice.token, { title: 'Ship it' });
  await api(request, 'POST', '/tasks/move', alice.token, { ids: [task.id], to: { pageId } });

  const bc = await browser.newContext();
  await signInContext(bc, bob);
  const b = await bc.newPage();
  await b.goto(tasksUrl(teamId, 'today'));
  // Not in the badge: the bell has no unread count.
  await expect(bell(b)).toHaveAttribute('aria-label', 'Notifications');
  await bell(b).click();
  const tab = b.getByRole('tab', { name: /Catch up/ });
  await expect(tab).toContainText('1');
  await tab.click();
  const row = b.locator('.catchup-row', { hasText: 'Roadmap' });
  await expect(row).toContainText('1 comment · 1 task added');
  await expect(row).toContainText('Alice Writer');
  await expect(b.locator('.catchup-nb-name')).toHaveText('Projects');
  await b.locator('.inbox-pop').getByRole('button', { name: 'Mark all read' }).click();
  await expect(b.locator('.inbox-pop')).toContainText('You’re all caught up.');
  const count = await api<{ pages: number }>(request, 'GET', '/catchup/count', bob.token);
  expect(count.pages).toBe(0);
  await bc.close();
});

test('with Catch up off there is no tab', async ({ browser, request }) => {
  const bob = await createUser(request, 'Bob Off');
  await api(request, 'PATCH', '/notifications/settings', bob.token, { catchUp: false });
  const bc = await browser.newContext();
  await signInContext(bc, bob);
  const b = await bc.newPage();
  await b.goto(tasksUrl(bob.wsId, 'today'));
  await bell(b).click();
  await expect(b.locator('.inbox-pop')).toBeVisible();
  await expect(b.locator('.inbox-pop [role="tablist"]')).toHaveCount(0);
  await bc.close();
});
