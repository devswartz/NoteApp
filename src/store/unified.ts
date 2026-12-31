// Unified workspaces (phase 3, web): account-wide state the new UI pieces share.
// docs/design/unified-workspaces.md, docs/design/unified-workspaces-server-notes.md, plan in
// docs/design/unified-workspaces-web-plan.md.
//
// - Feature detection: the account-wide calls exist only on servers whose /api/health lists 'unified'.
//   Until that is known (or on older servers) everything here stays empty and the app works per workspace
//   as before (src/store/workspace.ts).
// - All notebooks grouped by workspace (GET /tree), refetched on `grants`, `tree` and `workspaces` events
//   from any workspace (src/store/events.ts calls unifiedEvent).
// - Tasks across workspaces (GET /tasks ?workspace=), the remembered task workspace filter, and the workspace
//   the last standalone task went to.
//
// Nothing in the current UI reads this yet; it is the foundation the phase 3 chunks build on.
import { create } from 'zustand';
import { unifiedApi } from '../api.ts';
import { cached, cachedFrom } from './cache.ts';
import { st as appState } from './state.ts';
import { platform } from '../platform/index.ts';
import { sortWorkspaces, syncWorkspaceOrder, useWorkspaceOrder } from './workspaceOrder.ts';
import { detectAccessRequests } from './accessRequests.ts';
import { quickAddTarget } from '../pages/tasks/scope.ts';
import type { OtherNotebook, PageMeta, Section, Task, TaskAudience, TreeNotebook, UnifiedTree, Workspace } from '../../shared/types.ts';

/** platform.kv keys (per device; cleared with the rest on sign-out by resetUnified). */
export const TASK_WS_FILTER_KEY = 'noteapp.taskWsFilter';
export const LAST_TASK_WS_KEY = 'noteapp.lastTaskWs';
/** The audience last picked for a new standalone task, per workspace (JSON { [wsId]: audience/teamId }). */
export const LAST_TASK_AUDIENCE_KEY = 'noteapp.lastTaskAudience';

export interface TaskAudienceChoice {
  audience: TaskAudience;
  /** With audience 'team'. */
  teamId?: string | null;
}

export interface UnifiedState {
  /** null: not known yet; false: older server (no account-wide calls). */
  unified: boolean | null;
  /** /api/health's features once known (null until then; [] when it couldn't be read). */
  features: string[] | null;
  /** GET /tree, as loaded (null until the first load). */
  tree: UnifiedTree | null;
  treeLoaded: boolean;
  /** Tasks across the user's workspaces (GET /tasks with the current filter), by id. */
  tasks: Record<string, Task>;
  tasksLoaded: boolean;
  /** Workspace ids the task list is filtered to; [] = all. Remembered per device. */
  taskWorkspaceFilter: string[];
  /** While a saved view shows its own workspaces: the ticks to go back to (null: the filter is the person's own). */
  ownTaskWorkspaceFilter: string[] | null;
  /** The workspace the last standalone task was created in (remembered per device). */
  lastTaskWorkspaceId: string | null;
}

function readFilter(): string[] {
  try {
    const v = JSON.parse(platform.kv.get(TASK_WS_FILTER_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export const useUnified = create<UnifiedState>(() => ({
  unified: null,
  features: null,
  tree: null,
  treeLoaded: false,
  tasks: {},
  tasksLoaded: false,
  taskWorkspaceFilter: typeof window === 'undefined' ? [] : readFilter(),
  ownTaskWorkspaceFilter: null,
  lastTaskWorkspaceId: typeof window === 'undefined' ? null : platform.kv.get(LAST_TASK_WS_KEY),
}));

const set = useUnified.setState;
const ust = useUnified.getState;

// ───────────── Feature detection ─────────────

let detecting: Promise<boolean> | null = null;

/** Does the server have the account-wide calls? Asks /api/health once per session (an error counts as "no" for now). */
export function detectUnified(): Promise<boolean> {
  const known = ust().unified;
  if (known !== null) return Promise.resolve(known);
  detecting ??= unifiedApi
    .health()
    .then((h) => h.features ?? [])
    .catch(() => [] as string[])
    .then((features) => {
      const yes = features.includes('unified');
      set({ unified: yes, features });
      return yes;
    })
    .finally(() => (detecting = null));
  return detecting;
}

/** Does the server list this feature in /api/health? (Asks once per session; false until known or on error.) */
export async function hasFeature(name: string): Promise<boolean> {
  await detectUnified();
  return !!ust().features?.includes(name);
}

/** Forget everything (sign-out, or another user signing in). Device preferences stay in kv unless `prefs`. */
export function resetUnified(prefs = false) {
  if (prefs) {
    platform.kv.remove(TASK_WS_FILTER_KEY);
    platform.kv.remove(LAST_TASK_WS_KEY);
    platform.kv.remove(LAST_TASK_AUDIENCE_KEY);
  }
  tasksWanted = false;
  set({
    unified: null,
    features: null,
    tree: null,
    treeLoaded: false,
    tasks: {},
    tasksLoaded: false,
    ...(prefs ? { taskWorkspaceFilter: [], ownTaskWorkspaceFilter: null, lastTaskWorkspaceId: null } : {}),
  });
}

// ───────────── Notebooks across workspaces ─────────────

/** Load GET /tree (cached for offline). No-op on servers without 'unified'. */
export async function loadUnifiedTree(): Promise<UnifiedTree | null> {
  if (!(await detectUnified())) return null;
  const userId = appState().user?.id;
  const { data: tree, fresh } = await cachedFrom<UnifiedTree>('utree', '/tree');
  set({ tree, treeLoaded: true });
  // A server that keeps the user's workspace order sends it; it wins over this device's (workspaceOrder.ts).
  void detectAccessRequests().then(() => syncWorkspaceOrder(tree.workspaceOrder));
  dropLeftWorkspaces(tree, fresh, userId);
  return tree;
}

/**
 * Drop filter entries for workspaces the user left. Only the server's own answer for the person still signed in
 * decides that: a kept copy read without a connection, an answer without workspaces, or one that arrives after
 * someone else signed in changes nothing (a load that failed never gets here).
 */
function dropLeftWorkspaces(tree: UnifiedTree, fresh: boolean, userId: string | undefined) {
  if (!fresh || !userId || appState().user?.id !== userId) return;
  if (!Array.isArray(tree.workspaces) || !tree.workspaces.length) return;
  const ids = new Set(tree.workspaces.map((w) => w.id));
  const known = (id: string) => ids.has(id);
  const own = ust().ownTaskWorkspaceFilter;
  if (own === null) {
    const f = ust().taskWorkspaceFilter;
    if (!f.every(known)) setTaskWorkspaceFilter(f.filter(known));
    return;
  }
  // A saved view's workspaces are on show: the person's own ticks are cleaned where they are kept, in memory and in
  // storage. Storage is only rewritten while it still holds these very ticks, so a choice made meanwhile in another
  // tab, or by another person who signed in there, is never overwritten.
  if (own.every(known)) return;
  const cleaned = own.filter(known);
  const stored = readFilter();
  if (stored.length === own.length && stored.every((id) => own.includes(id))) platform.kv.set(TASK_WS_FILTER_KEY, JSON.stringify(cleaned));
  set({ ownTaskWorkspaceFilter: cleaned });
}

export interface WorkspaceGroup {
  workspace: Workspace & { isDefault?: boolean };
  notebooks: TreeNotebook[];
  /** Owners/admins: notebooks they have no grant on (names and owners only, never openable). */
  otherNotebooks: OtherNotebook[];
}

/** The notebook dropdown's groups: one per workspace in the user's order (workspaceOrder.ts), notebooks by position. */
export function notebooksByWorkspace(tree: UnifiedTree | null = ust().tree, order: readonly string[] = useWorkspaceOrder.getState().order): WorkspaceGroup[] {
  if (!tree) return [];
  return sortWorkspaces(tree.workspaces, order).map(({ notebooks, otherNotebooks, ...workspace }) => ({
    workspace,
    notebooks: [...notebooks].sort((a, b) => a.position - b.position),
    otherNotebooks: otherNotebooks ?? [],
  }));
}

export function unifiedNotebook(id: string | null | undefined): TreeNotebook | undefined {
  if (!id) return undefined;
  for (const w of ust().tree?.workspaces ?? []) {
    const n = w.notebooks.find((x) => x.id === id);
    if (n) return n;
  }
  return undefined;
}

export function unifiedSection(id: string | null | undefined): Section | undefined {
  return id ? ust().tree?.sections.find((s) => s.id === id) : undefined;
}

export function unifiedPage(id: string | null | undefined): PageMeta | undefined {
  return id ? ust().tree?.pages.find((p) => p.id === id) : undefined;
}

/** The workspace a notebook, section or page belongs to (from /tree). */
export function workspaceOfNotebook(notebookId: string | null | undefined): string | undefined {
  return unifiedNotebook(notebookId)?.workspaceId;
}
export function workspaceOfSection(sectionId: string | null | undefined): string | undefined {
  return workspaceOfNotebook(unifiedSection(sectionId)?.notebookId);
}
export function workspaceOfPage(pageId: string | null | undefined): string | undefined {
  return workspaceOfSection(unifiedPage(pageId)?.sectionId);
}

// A: the whole /tree as a per-workspace-shaped Tree (all notebooks, sections and pages the user can see), for
// navigation rules (src/components/shell/navRules.ts) that work on a Tree. Memoised on the loaded tree.
let flatFor: UnifiedTree | null = null;
let flatTree: { notebooks: TreeNotebook[]; sections: Section[]; pages: PageMeta[] } = { notebooks: [], sections: [], pages: [] };
export function unifiedFlatTree(tree: UnifiedTree | null = ust().tree) {
  if (tree !== flatFor) {
    flatFor = tree;
    flatTree = tree ? { notebooks: tree.workspaces.flatMap((w) => w.notebooks), sections: tree.sections, pages: tree.pages } : { notebooks: [], sections: [], pages: [] };
  }
  return flatTree;
}

/** Every workspace the user belongs to (from /tree when loaded, else GET /workspaces). */
export function allWorkspaceIds(): string[] {
  const t = ust().tree;
  return t ? t.workspaces.map((w) => w.id) : appState().workspaces.map((w) => w.id);
}

/** The user's default workspace (Settings): /tree's, else the one GET /workspaces marks, else the first. */
export function defaultWorkspaceId(): string | null {
  const t = ust().tree;
  if (t?.defaultWorkspaceId) return t.defaultWorkspaceId;
  const ws = appState().workspaces;
  return ws.find((w) => w.isDefault)?.id ?? ws[0]?.id ?? null;
}

/** PATCH /me {defaultWorkspaceId}, then refresh /tree (the server also sends a `workspaces` event). */
export async function setDefaultWorkspace(workspaceId: string) {
  await unifiedApi.setDefaultWorkspace(workspaceId);
  const t = ust().tree;
  if (t)
    set({
      tree: { ...t, defaultWorkspaceId: workspaceId, workspaces: t.workspaces.map((w) => ({ ...w, isDefault: w.id === workspaceId })) },
    });
}

// ───────────── Tasks across workspaces ─────────────

/** Load GET /tasks with the remembered workspace filter (cached for offline). No-op on older servers. */
// D: live task events that arrive while a load is in flight are kept and laid over its result, so a change made
// between the server's snapshot and its arrival isn't lost (a task created elsewhere right after opening Tasks).
let tasksLoading = 0;
// A load was asked for. Until it succeeds, a change of the workspace filter asks again: the first one may have been
// refused because the remembered ticks named a workspace the person is no longer in (the server answers 404), and
// nothing else would ever load the list ("Loading tasks…" until a reload).
let tasksWanted = false;
let missedEvents: ({ task: Task } | { deleted: string })[] = [];

export async function loadAllTasks(): Promise<void> {
  if (!(await detectUnified())) return;
  tasksWanted = true;
  const filter = ust().taskWorkspaceFilter;
  const key = `utasks:${filter.length ? [...filter].sort().join(',') : 'all'}`;
  let list: Task[];
  tasksLoading++;
  try {
    list = await cached<Task[]>(key, `/tasks${filter.length ? `?workspace=${filter.map(encodeURIComponent).join(',')}` : ''}`);
  } catch (e) {
    // It failed for a filter that isn't the one on show any more: the list for the new one is what counts. Any other
    // failure is the caller's to see.
    if (ust().taskWorkspaceFilter !== filter) return loadAllTasks();
    throw e;
  } finally {
    tasksLoading--;
  }
  // The filter changed meanwhile: load for the new one (D: a change of the filter leaves a load that is on its way
  // alone, so returning here left a first load that raced a filter change stuck on "Loading tasks…").
  if (ust().taskWorkspaceFilter !== filter) return loadAllTasks();
  const tasks: Record<string, Task> = {};
  for (const t of list) tasks[t.id] = t;
  set({ tasks, tasksLoaded: true });
  if (!tasksLoading && missedEvents.length) {
    const missed = missedEvents;
    missedEvents = [];
    for (const e of missed) if ('task' in e) unifiedTaskChanged(e.task);
    else unifiedTaskDeleted(e.deleted);
  }
}

function keepWhileLoading(e: { task: Task } | { deleted: string }) {
  if (!tasksLoading) return;
  missedEvents.push(e);
  if (missedEvents.length > 500) missedEvents.splice(0, missedEvents.length - 500);
}

/** Does a task belong in the filtered list? */
export function inTaskFilter(t: Pick<Task, 'workspaceId'>, filter = ust().taskWorkspaceFilter): boolean {
  return !filter.length || filter.includes(t.workspaceId);
}

// D: src/store/tasks.ts plugs in how live echoes meet local writes (deleted here stays deleted; edits still on
// their way are laid over the server's copy), as upsertTask does for the current workspace's list.
let taskEcho: ((t: Task) => Task | null) | null = null;
export function setUnifiedTaskEcho(f: (t: Task) => Task | null) {
  taskEcho = f;
}

/** Live task changes (events.ts): keep the cross-workspace list current while it is loaded. */
export function unifiedTaskChanged(incoming: Task) {
  keepWhileLoading({ task: incoming });
  if (!ust().tasksLoaded) return;
  const t = taskEcho ? taskEcho(incoming) : incoming;
  if (!t) return;
  const prev = ust().tasks[t.id];
  if (prev && prev.updatedAt > t.updatedAt) return;
  if (!inTaskFilter(t)) {
    if (prev) unifiedTaskDeleted(t.id);
    return;
  }
  set((s) => ({ tasks: { ...s.tasks, [t.id]: t } }));
}

export function unifiedTaskDeleted(id: string) {
  keepWhileLoading({ deleted: id });
  if (!ust().tasks[id]) return;
  set((s) => {
    const tasks = { ...s.tasks };
    delete tasks[id];
    return { tasks };
  });
}

/**
 * Set the task list's workspace filter; [] = all workspaces. Reloads the list if it was loaded. It is remembered unless
 * a saved view's workspaces are being shown: only the person's own ticks are stored.
 */
export function setTaskWorkspaceFilter(workspaceIds: string[]) {
  if (ust().ownTaskWorkspaceFilter === null) platform.kv.set(TASK_WS_FILTER_KEY, JSON.stringify([...new Set(workspaceIds)]));
  applyTaskWorkspaceFilter(workspaceIds);
}

/** Show a saved view's workspaces, keeping the person's ticks for returnTaskWorkspaceFilter. Nothing is stored. */
export function borrowTaskWorkspaceFilter(workspaceIds: string[]) {
  set((s) => ({ ownTaskWorkspaceFilter: s.ownTaskWorkspaceFilter ?? s.taskWorkspaceFilter }));
  applyTaskWorkspaceFilter(workspaceIds);
}

/** The saved view was left: the person's own ticks again. */
export function returnTaskWorkspaceFilter() {
  const own = ust().ownTaskWorkspaceFilter;
  if (own === null) return;
  set({ ownTaskWorkspaceFilter: null });
  applyTaskWorkspaceFilter(own);
}

function applyTaskWorkspaceFilter(workspaceIds: string[]) {
  const next = [...new Set(workspaceIds)];
  const cur = ust().taskWorkspaceFilter;
  // D: the same choice again (opening a saved view) changes nothing and doesn't reload.
  if (next.length === cur.length && next.every((id) => cur.includes(id))) return;
  set({ taskWorkspaceFilter: next });
  // A loaded list is loaded again. So is one that was asked for and failed; one still on its way follows the change
  // itself (loadAllTasks).
  if (ust().tasksLoaded || (tasksWanted && !tasksLoading)) void loadAllTasks().catch(() => {});
}

/** Remember where the last standalone task went (and, optionally, who it was for in that workspace). */
export function rememberTaskWorkspace(workspaceId: string, audience?: TaskAudienceChoice) {
  platform.kv.set(LAST_TASK_WS_KEY, workspaceId);
  set({ lastTaskWorkspaceId: workspaceId });
  if (audience) {
    const all = readAudiences();
    all[workspaceId] = audience;
    platform.kv.set(LAST_TASK_AUDIENCE_KEY, JSON.stringify(all));
  }
}

function readAudiences(): Record<string, TaskAudienceChoice> {
  try {
    const v = JSON.parse(platform.kv.get(LAST_TASK_AUDIENCE_KEY) ?? '{}');
    return v && typeof v === 'object' ? (v as Record<string, TaskAudienceChoice>) : {};
  } catch {
    return {};
  }
}

/**
 * Where a new task lands (design §4 "Where new things land"; docs/rewrite/tasks-workspaces-calendar.md §4 Quick-add):
 * - on a page: the page's workspace (pass pageWorkspaceId, e.g. workspaceOfPage(pageId));
 * - standalone: the single workspace the task filter is set to, else (several or all shown) the last one used for a
 *   standalone task, else the default workspace, among the shown ones the user can add to (not as a viewer).
 */
export function newTaskWorkspace(o: { pageWorkspaceId?: string | null } = {}): string | null {
  if (o.pageWorkspaceId) return o.pageWorkspaceId;
  return newTaskTarget().workspaceId ?? appState().wsId;
}

/** The standalone task target and the workspaces to choose from (`ask`: several, so quick-add shows a picker). */
export function newTaskTarget() {
  const all = allWorkspaceIds();
  const roles = appState().workspaces;
  const writable = all.filter((id) => {
    const role = roles.find((w) => w.id === id)?.role;
    // Not known yet (GET /workspaces still loading): assume they may.
    return role === undefined ? !roles.length : role !== 'viewer';
  });
  return quickAddTarget({ filter: ust().taskWorkspaceFilter, all, writable, last: ust().lastTaskWorkspaceId, defaultWs: defaultWorkspaceId() });
}

/**
 * Who sees a new standalone task by default (decision 2): only its creator and assignee, unless the user last
 * picked something wider in that workspace. Tasks on a page follow the page (send no audience then).
 */
export function newTaskAudience(workspaceId: string): TaskAudienceChoice {
  const last = readAudiences()[workspaceId];
  if (last && (last.audience === 'workspace' || last.audience === 'private' || (last.audience === 'team' && last.teamId))) return last;
  return { audience: 'private' };
}

// ───────────── Live events (called from src/store/events.ts) ─────────────

let treeTimer: ReturnType<typeof setTimeout> | null = null;
/** Refetch /tree soon (debounced), if it is in use. */
export function unifiedTreeChanged(ms = 400) {
  if (!ust().treeLoaded) return;
  if (treeTimer) clearTimeout(treeTimer);
  treeTimer = setTimeout(() => void loadUnifiedTree().catch(() => {}), ms);
}

/** After a gap the event socket can't replay: reload what is in use. */
export function unifiedResync() {
  if (ust().treeLoaded) void loadUnifiedTree().catch(() => {});
  if (ust().tasksLoaded) void loadAllTasks().catch(() => {});
}
