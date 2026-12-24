// Shared helpers for the E2E suite (owner: QA).
// Setup that isn't under test goes through the REST API (fast, not flaky); the behaviour under test goes through the UI.
import { expect, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';

export const PASSWORD = 'e2e-password-123';
const REFRESH_KEY = 'noteapp.refreshToken';

export interface TestUser {
  id: string;
  name: string;
  email: string;
  token: string;
  refreshToken: string;
  /** The user's personal workspace. */
  wsId: string;
}

export function uniqueEmail(prefix = 'user') {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}@e2e.test`.toLowerCase();
}

/** Thin JSON client for /api with a bearer token. Throws on non-2xx with the server's message. */
export async function api<T = unknown>(request: APIRequestContext, method: string, path: string, token?: string, body?: unknown): Promise<T> {
  const send = () =>
    request.fetch(`/api${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
      data: body === undefined ? undefined : JSON.stringify(body),
    });
  let res;
  try {
    res = await send();
  } catch (e) {
    // A reused keep-alive connection can be closed by the server just as we send ("socket hang up").
    // Safe to retry reads once; writes are not retried.
    if (method !== 'GET' || !/socket hang up|ECONNRESET/.test(String(e))) throw e;
    res = await send();
  }
  const text = await res.text();
  if (!res.ok()) throw new Error(`${method} ${path} → ${res.status()} ${text}`);
  return (text ? JSON.parse(text) : undefined) as T;
}

/** Registers a user through the API (pending invites for the email are applied by the server). */
export async function createUser(request: APIRequestContext, name = 'Test User', email = uniqueEmail(name.split(' ')[0])): Promise<TestUser> {
  const s = await api<{ accessToken: string; refreshToken: string; user: { id: string; email: string; name: string } }>(
    request, 'POST', '/auth/register', undefined, { name, email, password: PASSWORD },
  );
  const workspaces = await api<{ id: string; name: string }[]>(request, 'GET', '/workspaces', s.accessToken);
  return { id: s.user.id, name, email, token: s.accessToken, refreshToken: s.refreshToken, wsId: workspaces[0]!.id };
}

/**
 * Signs the browser context in as `user` by seeding the refresh token, the way the app restores a session.
 * Only seeds an empty slot: the app rotates the token on startup, and replaying a retired one would revoke the sign-in.
 */
export async function signInContext(context: BrowserContext, user: TestUser) {
  await context.addInitScript(
    ([key, token]) => {
      try {
        if (!localStorage.getItem(key)) localStorage.setItem(key, token);
      } catch {
        /* storage unavailable */
      }
    },
    [REFRESH_KEY, user.refreshToken] as const,
  );
}

export interface Tree {
  notebookId: string;
  sectionId: string;
  pageId: string;
}

/** Creates notebook → (default "General") section → page through the API. */
export async function createPage(
  request: APIRequestContext,
  user: TestUser,
  opts: { wsId?: string; notebook?: string; page?: string; visibility?: 'shared' | 'private' } = {},
): Promise<Tree> {
  const wsId = opts.wsId ?? user.wsId;
  const nb = await api<{ id: string; sectionId: string }>(request, 'POST', `/workspaces/${wsId}/notebooks`, user.token, {
    name: opts.notebook ?? 'E2E Notebook',
    visibility: opts.visibility ?? 'shared',
  });
  const pg = await api<{ id: string }>(request, 'POST', `/sections/${nb.sectionId}/pages`, user.token, { title: opts.page ?? 'E2E Page' });
  return { notebookId: nb.id, sectionId: nb.sectionId, pageId: pg.id };
}

export async function createTask(request: APIRequestContext, user: TestUser, wsId: string, fields: Record<string, unknown>) {
  return api<{ id: string; title: string; status: string }>(request, 'POST', `/workspaces/${wsId}/tasks`, user.token, {
    assigneeId: user.id,
    ...fields,
  });
}

export async function listTasks(request: APIRequestContext, user: TestUser, wsId = user.wsId) {
  return api<{ id: string; title: string; status: string; parentId?: string | null; pageId: string | null; assigneeId: string | null; dueDate: string | null }[]>(
    request, 'GET', `/workspaces/${wsId}/tasks`, user.token,
  );
}

/** A team workspace owned by `owner` with `member` added directly (member must already have an account). */
export async function createTeam(request: APIRequestContext, owner: TestUser, members: { user: TestUser; role: 'admin' | 'member' | 'viewer' }[], name = 'E2E Team') {
  const { id } = await api<{ id: string }>(request, 'POST', '/workspaces', owner.token, { name });
  for (const m of members) await api(request, 'POST', `/workspaces/${id}/members`, owner.token, { email: m.user.email, role: m.role });
  return id;
}

export const pageUrl = (wsId: string, pageId: string) => `/w/${wsId}/p/${pageId}`;
export const tasksUrl = (wsId: string, view: string) => `/w/${wsId}/tasks/${view}`;

/**
 * The editor of a page's first text box. Every page is a canvas; a blank one offers its first
 * box ready for typing (stored once something is typed), and a converted document is one box.
 */
export const firstEditor = (page: Page) => page.locator('.canvas-box .ProseMirror').first();

/** Opens a page and waits until the editor (its first text box) is connected and editable. */
export async function openPage(page: Page, wsId: string, pageId: string) {
  await page.goto(pageUrl(wsId, pageId));
  const editor = firstEditor(page);
  await expect(editor).toBeVisible();
  await expect(page.locator('.sync-live')).toBeAttached({ timeout: 15_000 });
  return editor;
}

/**
 * Lets the editor take in a caret move. The browser reports a selection change a frame after it happens,
 * and ProseMirror only learns of it then: a key pressed in that gap acts on the old selection (Enter after
 * a click and Ctrl+End deleted the text that had been selected before). Two animation frames cover it.
 */
export async function settleCaret(page: Page) {
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
}

/** Puts the caret at the end of the first text box. */
export async function focusEnd(page: Page) {
  const editor = firstEditor(page);
  // Wait for the caret, not for time: the editor has focus and the selection is at the very end of its text
  // (on a slow machine a click can land before the editor takes it, and Ctrl+End then goes nowhere).
  await expect(async () => {
    await editor.click();
    await expect(editor).toBeFocused({ timeout: 1_000 });
    await page.keyboard.press('ControlOrMeta+End');
    await expect.poll(() => editor.evaluate(caretAtEnd), { timeout: 1_000 }).toBe(true);
  }).toPass({ timeout: 10_000 });
  await settleCaret(page);
  return editor;
}

/**
 * Is the (collapsed) selection inside `el` with no text after it? Widgets that aren't text (another person's cursor
 * and its name label, contenteditable=false) don't count. (Runs in the page.)
 */
function caretAtEnd(el: Element): boolean {
  const s = getSelection();
  if (!s || !s.rangeCount || !s.isCollapsed || !el.contains(s.focusNode)) return false;
  const rest = document.createRange();
  rest.selectNodeContents(el);
  rest.setStart(s.focusNode!, s.focusOffset);
  const after = rest.cloneContents();
  after.querySelectorAll('[contenteditable="false"], .ProseMirror-widget, .collaboration-carets__caret').forEach((w) => w.remove());
  return (after.textContent ?? '').length === 0;
}

/** Inserts a task with /task at the end of the note, titles and commits it, and leaves task mode. Returns the task-ref locator. */
export async function addInlineTask(page: Page, title: string) {
  await focusEnd(page);
  await page.keyboard.press('Enter');
  await page.keyboard.type('/task');
  await expect(page.locator('.slash-menu .slash-title').first()).toHaveText('Task');
  await page.keyboard.press('Enter');
  const input = page.locator('.task-ref-title:focus');
  await expect(input).toBeVisible();
  await input.fill(title);
  await input.press('Enter'); // commit + new empty task
  await expect(page.locator('.task-ref-title:focus')).toHaveValue('');
  await page.keyboard.press('Enter'); // empty task + Enter = leave task mode
  return page.locator('.task-ref', { has: page.locator(`.task-ref-title[data-value="${title.replace(/"/g, '\\"')}"]`) });
}

/** A task-ref node in the note by (exact) title. */
export function taskRef(page: Page, title: string) {
  return page.locator('.task-ref').filter({ has: page.locator('.task-ref-title').and(page.locator(`[data-value="${title.replace(/"/g, '\\"')}"]`)) });
}

/** A dashboard row by title. */
export function taskRow(page: Page, title: string) {
  return page.locator('.task-row').filter({ has: page.locator('.task-title', { hasText: title }) });
}

/** Open a task's details panel from its row: the row's open button (a click on the title renames in place, the row's
 *  chips act in place; only this button opens the panel). */
export async function openTaskRow(page: Page, title: string) {
  await taskRow(page, title).locator('.task-open-btn').click();
}

/** The ribbon (desktop and tablet; phones have none). */
export const ribbon = (page: Page) => page.getByRole('toolbar', { name: 'Ribbon' });

/** Filter kind label → the chip's data-filter key. */
const FILTER_KEYS: Record<string, string> = {
  Status: 'status',
  Team: 'teamId',
  Assignee: 'assignee',
  'Assigned by': 'assignedBy',
  Tags: 'tagsAny',
  'Without tags': 'tagsNone',
  Due: 'due',
  Priority: 'priority',
  Source: 'source',
  Notebook: 'notebookId',
  Section: 'sectionId',
};

/** The filter bar's chip for a kind (by its label: "Tags", "Assignee", …). */
export const filterChip = (page: Page, kind: string) => page.locator(`.filter-chip[data-filter="${FILTER_KEYS[kind] ?? kind}"]`);

/**
 * Open a filter kind's value list: its chip in the filter bar when it is on, else the ribbon's Filter menu (desktop)
 * or the bar's "+ Filter" (phones) → kind.
 */
export async function openFilterKind(page: Page, kind: string) {
  const chip = filterChip(page, kind).locator('.filter-chip-btn');
  if (await chip.count()) return chip.click();
  const bar = ribbon(page);
  if (await bar.isVisible()) await bar.getByRole('button', { name: /^Filter/ }).click();
  else await page.getByRole('button', { name: 'Add filter' }).click();
  await page.getByRole('menuitem', { name: kind, exact: true }).click();
}

/** A task view: filter by kind → value. */
export async function addFilter(page: Page, kind: string, value: string) {
  await openFilterKind(page, kind);
  const esc = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Match the item's label exactly (people items also contain their avatar's initials).
  await page.locator('.popover [role="menuitem"], .popover [role="menuitemcheckbox"]').filter({ has: page.locator('.menu-label', { hasText: new RegExp(`^${esc}$`) }) }).first().click(); // (a person in two teams is listed under both)
  await page.keyboard.press('Escape'); // most kinds take several values and stay open
}

/** The Status filter (Open, Completed or All) of the task view that is open. */
export async function setStatus(page: Page, status: 'Open' | 'Completed' | 'All') {
  await openFilterKind(page, 'Status');
  await page.getByRole('menuitem', { name: status, exact: true }).click();
}

/** Remove one filter: its chip's ✕. */
export async function removeFilter(page: Page, kind: string) {
  await page.getByRole('button', { name: `Remove ${kind} filter` }).click();
}

/** Back to how the view opens: the ribbon's Reset (desktop) or the filter bar's (phones). */
export async function resetView(page: Page) {
  const bar = ribbon(page);
  if (await bar.isVisible()) await bar.getByRole('button', { name: 'Reset', exact: true }).click();
  else await page.getByTestId('filter-count').getByRole('button', { name: 'Reset' }).click();
}

/** Polls the API until `check` passes (for server-side effects such as the debounced page save). */
export async function eventually<T>(fn: () => Promise<T>, check: (v: T) => boolean, message: string, timeout = 10_000) {
  await expect.poll(async () => check(await fn()), { message, timeout }).toBe(true);
}

/** Switches the desktop rail to a view (Notes or Tasks; Calendar is shown inside Tasks). */
export async function railTo(page: Page, view: 'Notes' | 'Tasks') {
  await page.getByRole('navigation', { name: 'Views' }).getByRole('button', { name: view, exact: true }).click();
}

/**
 * Opens the Notes panel's notebook picker and returns its menu: every notebook grouped by workspace
 * (`.nb-ws-group[data-ws-id]`, see workspaceGroup), then pages shared one by one. Goes to the Notes view first when
 * the picker isn't on screen (desktop: the rail; phones: the Notes tab, then the drawer).
 */
export async function openNotebookPicker(page: Page) {
  const btn = page.locator('.nb-picker-btn');
  await expect(page.locator('.rail, .tabbar').first()).toBeVisible(); // the app shell is up (desktop rail or phone tab bar)
  if (await page.locator('.rail').isVisible()) {
    if (!(await btn.isVisible())) await railTo(page, 'Notes');
  } else if (!(await page.locator('.drawer-backdrop').isVisible())) {
    // Phone: the picker is in the drawer, which shows the Notes panel once Notes is the current view.
    if (!(await page.locator('.sb-panel[data-panel="notes"]').count())) await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Notes' }).click();
    await page.getByRole('button', { name: 'Open menu' }).click();
    await expect(page.locator('.drawer-backdrop')).toBeVisible();
  }
  await btn.click();
  const menu = page.locator('.nb-menu');
  await expect(menu).toBeVisible();
  return menu;
}

/** YYYY-MM-DD in UTC (the suite runs the browser in UTC). */
export function isoDay(offsetDays = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}

// ── A (unified workspaces: notebook navigation) ──

/** The notebook dropdown's group for a workspace (its header button is named after the workspace). */
export function workspaceGroup(page: Page, workspaceName: string) {
  return page.locator('.nb-menu .nb-ws-group').filter({ has: page.getByRole('button', { name: workspaceName, exact: true }) });
}

/**
 * Opens the notebook dropdown until it lists the workspace (live updates may take a moment) and returns its group.
 * The dropdown stays open.
 */
export async function expectWorkspaceInPicker(page: Page, workspaceName: string) {
  await expect(async () => {
    if (await page.locator('.nb-menu').isVisible()) await page.keyboard.press('Escape'); // reopen: the app may have navigated meanwhile
    await openNotebookPicker(page);
    await expect(workspaceGroup(page, workspaceName)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  return workspaceGroup(page, workspaceName);
}

// ── C: notebook sharing (unified workspaces) ──

export type GrantRole = 'view' | 'edit' | 'manage';
export interface Grant {
  principalKind: 'user' | 'team' | 'workspace';
  principalId: string;
  role: GrantRole;
  name?: string | null;
}

/** GET /notebooks/:id/grants (Manage only). */
export const getGrants = (request: APIRequestContext, user: TestUser, notebookId: string) =>
  api<{ grants: Grant[]; workspaceId: string; createdBy: string }>(request, 'GET', `/notebooks/${notebookId}/grants`, user.token);

/** PUT /notebooks/:id/grants: replace every grant (keep a Manage holder). */
export const putGrants = (request: APIRequestContext, user: TestUser, notebookId: string, grants: Grant[]) =>
  api(request, 'PUT', `/notebooks/${notebookId}/grants`, user.token, { grants: grants.map(({ principalKind, principalId, role }) => ({ principalKind, principalId, role })) });

/** A Team in a workspace with the given members (Teams API). */
export const createWsTeam = (request: APIRequestContext, user: TestUser, wsId: string, name: string, memberIds: string[]) =>
  api<{ id: string }>(request, 'POST', `/workspaces/${wsId}/teams`, user.token, { name, memberIds });

/** Notebook ids `user` can see across workspaces (GET /tree). */
export async function treeNotebookIds(request: APIRequestContext, user: TestUser) {
  const t = await api<{ workspaces: { notebooks: { id: string }[] }[] }>(request, 'GET', '/tree', user.token);
  return t.workspaces.flatMap((w) => w.notebooks.map((n) => n.id));
}

/**
 * Opens the Share dialog of the notebook shown in the Notes panel (open one of its pages first) from its options menu
 * ("Share…", formerly "Share with people…").
 */
export async function openNotebookShare(page: Page) {
  await page.locator('.nb-picker').getByRole('button', { name: 'Notebook options' }).click();
  await page.getByRole('menuitem', { name: /^Share( with people)?…$/ }).click();
  const dialog = page.getByRole('dialog', { name: /^Share “/ });
  await expect(dialog).toBeVisible();
  return dialog;
}

// ── D: tasks and search across workspaces (unified workspaces) ──

/** Quick add: pick the workspace a standalone task goes to (the chip shows the workspace's name). */
export async function pickTaskWorkspace(page: Page, name: string) {
  await page.getByRole('dialog', { name: 'Quick add task' }).locator('.qa-ws').click();
  await page.getByRole('menuitem', { name, exact: true }).click();
}

/** The task list's (or search's) workspace chips. */
export const wsChips = (page: Page) => page.getByTestId('ws-chips');

// ── Integration (unified workspaces phase 3) ──

/** Screenshot options for docs/design/screens: menus and dialogs fully faded in, no toasts on top. */
export const SHOT = { animations: 'disabled', style: '.toast, .toasts { display: none !important; }' } as const;
