// Mention catch-up (missed push): on app open, unread @mentions newer than this device last saw show a small
// toast that opens the mention; the bell keeps its unread badge until it is read.
import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { api, createPage, createTeam, createUser, signInContext, tasksUrl } from './helpers.ts';

test('a mention made while you were away shows a catch-up notice that opens the comment', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Away');
  const bob = await createUser(request, 'Bob Returning');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  const { pageId } = await createPage(request, alice, {
    wsId: teamId,
    page: 'Launch plan',
  });
  const threadId = randomUUID();
  await api(request, 'POST', `/pages/${pageId}/comments`, alice.token, {
    threadId,
    body: `Can you confirm the date @[${bob.name}](${bob.id})?`,
  });

  const bc = await browser.newContext();
  await signInContext(bc, bob);
  const b = await bc.newPage();
  await b.goto(tasksUrl(teamId, 'today'));

  const notice = b.locator('.toast', {
    hasText: 'You were mentioned in “Launch plan”',
  });
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await expect(b.getByRole('button', { name: 'Notifications, 1 unread' }).first()).toBeAttached();

  await notice.getByRole('button', { name: 'Open' }).click();
  await expect(b).toHaveURL(new RegExp(`/w/${teamId}/p/${pageId}`));
  await expect(
    b.locator('.comment-thread.is-active .comment-body', {
      hasText: 'Can you confirm the date',
    }),
  ).toBeVisible({ timeout: 10_000 });
  // Opening it marks it read (synced through the server): no badge, and no notice again on the next launch.
  await expect(b.getByRole('button', { name: 'Notifications', exact: true }).first()).toBeAttached();
  const inbox = await api<{ unread: number }>(request, 'GET', '/notifications', bob.token);
  expect(inbox.unread).toBe(0);
  await b.reload();
  await expect(b.locator('.toast', { hasText: 'mentioned' })).toHaveCount(0);
  await bc.close();
});

test('the notice is shown once per device; the badge stays until read', async ({ browser, request }) => {
  const alice = await createUser(request, 'Alice Twice');
  const bob = await createUser(request, 'Bob Busy');
  const teamId = await createTeam(request, alice, [{ user: bob, role: 'member' }]);
  for (const page of ['Budget', 'Hiring']) {
    const { pageId } = await createPage(request, alice, { wsId: teamId, page });
    await api(request, 'POST', `/pages/${pageId}/comments`, alice.token, {
      threadId: randomUUID(),
      body: `ping @[${bob.name}](${bob.id})`,
    });
  }
  const bc = await browser.newContext();
  await signInContext(bc, bob);
  const b = await bc.newPage();
  await b.goto(tasksUrl(teamId, 'today'));
  const notice = b.locator('.toast', {
    hasText: '2 new mentions · newest in “Hiring”',
  });
  await expect(notice).toBeVisible({ timeout: 10_000 });
  await notice.getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice).toHaveCount(0);
  await b.reload();
  await expect(b.getByRole('button', { name: 'Notifications, 2 unread' }).first()).toBeAttached({ timeout: 10_000 });
  await b.waitForTimeout(1500);
  await expect(b.locator('.toast', { hasText: 'mentions' })).toHaveCount(0);
  await bc.close();
});
