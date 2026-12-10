// Sample tasks for the Tasks page specs (69-tasks-page-ab*): close to the design mockup's.
import type { APIRequestContext } from '@playwright/test';
import { api, createPage, createTask, isoDay, listTasks, type TestUser } from './helpers.ts';

/** Mine: 7 open (5 due this week, 2 undated), 1 done today; one open task of someone else's. */
export async function seedTasks(request: APIRequestContext, user: TestUser) {
  // A new account's welcome tasks would change the numbers.
  for (const t of await listTasks(request, user)) await api(request, 'DELETE', `/tasks/${t.id}`, user.token);
  const tag = (name: string) => api<{ id: string }>(request, 'POST', `/workspaces/${user.wsId}/tags`, user.token, { name });
  const urgent = await tag('Urgent');
  const waiting = await tag('Waiting');
  const billing = await createPage(request, user, { notebook: 'Office', page: 'Billing' });
  const mk = (title: string, f: Record<string, unknown> = {}) => createTask(request, user, user.wsId, { title, ...f });
  await mk('Send Q4 invoices', { dueDate: isoDay(-7), priority: 1, tagIds: [urgent.id], pageId: billing.pageId });
  await mk('Call supplier about steel lead times', { dueDate: isoDay(-3), tagIds: [waiting.id] });
  await mk('Draft the quarterly plan', { dueDate: isoDay(0), priority: 2, tagIds: [urgent.id] });
  await mk('Book venue for offsite', { dueDate: isoDay(0) });
  await mk('Review drawings for the new press brake', { dueDate: isoDay(3), priority: 3, tagIds: [urgent.id] });
  await mk('Renew domain certificates', { tagIds: [waiting.id] });
  await mk('Sort the photo archive');
  const done = await mk('Sent the contracts', { dueDate: isoDay(0) });
  await api(request, 'PATCH', `/tasks/${done.id}`, user.token, { status: 'done' });
  return { urgent, waiting };
}

