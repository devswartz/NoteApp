// Tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4): the pure rules every Tasks control follows
// once the list spans several workspaces. "Selected" = the workspaces in the task filter ([] = every membership).
// No store or platform imports, so tests/tasksScope.test.ts loads it.
import { teamLabel, type Filters, type Pick } from '../../lib/taskViews.ts';

/** The workspaces the task list shows: the filter's (those the user is still in), or all of them. */
export function selectedWorkspaces(filter: readonly string[], all: readonly string[]): string[] {
  const picked = filter.filter((id) => all.includes(id));
  return picked.length ? all.filter((id) => picked.includes(id)) : [...all];
}

// ───────────── Tags and teams, merged by name ─────────────

/** Names match case-insensitively, ignoring surrounding spaces. */
export const nameKey = (name: string) => name.trim().toLocaleLowerCase();

export interface Named {
  id: string;
  name: string;
  color?: string;
}

/** One tag (or team) name across the selected workspaces: every id with that name, one colour (the first workspace's). */
export interface MergedName {
  key: string;
  name: string;
  color?: string;
  ids: string[];
  /** workspace id → the id it has for this name. */
  byWs: Record<string, string>;
}

/**
 * Merge per-workspace lists by name. `lists` are in the user's workspace order, so a merged entry takes its name's
 * spelling and colour from the first workspace that has it. Order: as first met.
 */
export function mergeByName<T extends Named>(lists: { wsId: string; items: readonly T[] }[]): MergedName[] {
  const out = new Map<string, MergedName>();
  for (const { wsId, items } of lists)
    for (const it of items) {
      const key = nameKey(it.name);
      let m = out.get(key);
      if (!m) out.set(key, (m = { key, name: it.name.trim(), color: it.color, ids: [], byWs: {} }));
      if (!m.ids.includes(it.id)) m.ids.push(it.id);
      m.byWs[wsId] ??= it.id;
    }
  return [...out.values()];
}

/**
 * Stored ids → every id with the same names in `items` (the selected workspaces' tags or teams). An id that isn't in
 * `items` (a workspace not selected now) is kept as is, so matching still works when that workspace comes back.
 */
export function expandByName(ids: readonly string[], items: readonly Named[]): string[] {
  if (!ids.length) return [];
  const names = new Set<string>();
  for (const id of ids) {
    const it = items.find((x) => x.id === id);
    if (it) names.add(nameKey(it.name));
  }
  const out = new Set(ids);
  for (const it of items) if (names.has(nameKey(it.name))) out.add(it.id);
  return [...out];
}

/** A team as names are compared: a subteam goes by its full label, so "Youth › Music" is never "Staff › Music". */
export interface NamedTeam extends Named {
  parentId?: string | null;
}
const byLabel = (teams: readonly NamedTeam[]): Named[] => teams.map((t) => ({ id: t.id, name: teamLabel(t, teams) }));

/** The filters as they match across workspaces: tag picks widened to every id with the same name, team picks to every id with the same label. */
export function expandFilters(f: Filters, tags: readonly Named[], teams: readonly NamedTeam[]): Filters {
  const pick = (p: Pick): Pick => (p.values.length ? { ...p, values: expandByName(p.values, byLabel(teams)) } : p);
  if (!f.tagsAny.length && !f.tagsNone.length && !f.teamId.values.length) return f;
  return { ...f, tagsAny: expandByName(f.tagsAny, tags), tagsNone: expandByName(f.tagsNone, tags), teamId: pick(f.teamId) };
}

/** Ticking or unticking a merged name in a picker: all of its ids go in or out together. */
export function toggleNamed(values: readonly string[], ids: readonly string[]): string[] {
  const on = ids.some((id) => values.includes(id));
  return on ? values.filter((v) => !ids.includes(v)) : [...values, ...ids.filter((id) => !values.includes(id))];
}

/** The id a name has in one workspace (bulk tagging; with labels, a group's team when adding a task there), if it has one. */
export function idInWorkspace(name: string, items: readonly Named[]): string | undefined {
  const k = nameKey(name);
  return items.find((x) => nameKey(x.name) === k)?.id;
}

// ───────────── People ─────────────

/** Members of several workspaces as one list: ids are global, so the same person is listed once. */
export function unionById<T extends { id: string }>(lists: readonly (readonly T[])[]): T[] {
  const seen = new Map<string, T>();
  for (const l of lists) for (const m of l) if (!seen.has(m.id)) seen.set(m.id, m);
  return [...seen.values()];
}

/**
 * Bulk assign: everyone in any of the selected tasks' workspaces, each with the workspaces they are not in (those
 * people are shown disabled, "Not in <Workspace>"). People in every workspace come first.
 */
export function assignableAcross<T extends { id: string; name: string }>(membersByWs: Record<string, readonly T[]>, taskWs: readonly string[]): { member: T; missing: string[] }[] {
  const wss = [...new Set(taskWs)];
  const all = unionById(wss.map((w) => membersByWs[w] ?? []));
  return all
    .map((member) => ({ member, missing: wss.filter((w) => !(membersByWs[w] ?? []).some((m) => m.id === member.id)) }))
    .sort((a, b) => Number(a.missing.length > 0) - Number(b.missing.length > 0) || a.member.name.localeCompare(b.member.name));
}

// ───────────── Rights ─────────────

export type Role = 'owner' | 'admin' | 'member' | 'viewer' | string | undefined;

/** A member who isn't a viewer may edit a task in that workspace (grants on shared pages are checked by the row). */
export const roleCanEdit = (role: Role) => role !== undefined && role !== 'viewer';

/**
 * May a page share let the caller edit this task? Someone who edits a page through a page share (#98) without being a
 * member of its workspace may change the tasks on it (the server allows it), so a task on such a page, or a subtask of
 * one (its page is found through its parents), counts as editable. `pageCanEdit` says whether the caller has an editing
 * share of a page; `parentOf` finds a task by id.
 */
export function pageGrantEdits<T extends { pageId?: string | null; parentId?: string | null }>(
  task: T,
  pageCanEdit: (pageId: string) => boolean,
  parentOf: (id: string) => T | undefined,
): boolean {
  let t: T | undefined = task;
  for (let depth = 0; t && depth < 20; depth++) {
    if (t.pageId) return pageCanEdit(t.pageId);
    t = t.parentId ? parentOf(t.parentId) : undefined;
  }
  return false;
}

/**
 * Split tasks into those the caller may change and those left alone (view only), keeping order. `granted` (optional)
 * makes a task editable without a role in its workspace: an editing page share (pageGrantEdits).
 */
export function splitEditable<T extends { workspaceId: string }>(
  tasks: readonly T[],
  roleOf: (wsId: string) => Role,
  granted?: (task: T) => boolean,
): { editable: T[]; skipped: T[] } {
  const editable: T[] = [];
  const skipped: T[] = [];
  for (const t of tasks) (roleCanEdit(roleOf(t.workspaceId)) || granted?.(t) ? editable : skipped).push(t);
  return { editable, skipped };
}

// ───────────── Where a new task goes ─────────────

/**
 * Quick-add / add in group / a calendar day: the single selected workspace if there is one (and the user may add
 * there); otherwise the choice is offered among the selected workspaces the user can add to, starting on the last
 * one used, else the default, else the first. `ask`: show the workspace picker.
 */
export function quickAddTarget(o: {
  filter: readonly string[];
  all: readonly string[];
  writable: readonly string[];
  last: string | null;
  defaultWs: string | null;
}): { workspaceId: string | null; choices: string[]; ask: boolean } {
  const selected = selectedWorkspaces(o.filter, o.all);
  const choices = selected.filter((id) => o.writable.includes(id));
  if (!choices.length) {
    // Only viewer workspaces are selected: fall back to any workspace the user can add to.
    const any = o.all.filter((id) => o.writable.includes(id));
    const pick = [o.last, o.defaultWs].find((x): x is string => !!x && any.includes(x)) ?? any[0] ?? null;
    return { workspaceId: pick, choices: any, ask: any.length > 1 };
  }
  if (choices.length === 1) return { workspaceId: choices[0], choices, ask: false };
  const pick = [o.last, o.defaultWs].find((x): x is string => !!x && choices.includes(x)) ?? choices[0];
  return { workspaceId: pick, choices, ask: true };
}

/**
 * A group's values carried into the workspace a task goes to: its team by its label (none if that workspace has no
 * such team), its assignee only if they are a member there.
 */
export function carryGroupValues(
  g: { teamName?: string | null; assigneeId?: string | null },
  target: { teams: readonly NamedTeam[]; memberIds: readonly string[] },
): { teamId?: string; assigneeId?: string | null } {
  const out: { teamId?: string; assigneeId?: string | null } = {};
  if (g.teamName) {
    const id = idInWorkspace(g.teamName, byLabel(target.teams));
    if (id) out.teamId = id;
  }
  if (g.assigneeId !== undefined) out.assigneeId = g.assigneeId === null || target.memberIds.includes(g.assigneeId) ? g.assigneeId : undefined;
  return out;
}

// ───────────── Bulk tags by name ─────────────

/**
 * Bulk tagging across workspaces: each task gets the tag with that name in its own workspace. Returns, per task, the
 * tag id to add, and the workspaces that have no tag of that name yet (the caller creates it there first).
 */
export function tagPlan<T extends { id: string; workspaceId: string }>(tasks: readonly T[], name: string, tagsByWs: Record<string, readonly Named[]>): { add: Record<string, string>; missing: string[] } {
  const add: Record<string, string> = {};
  const missing = new Set<string>();
  for (const t of tasks) {
    const id = idInWorkspace(name, tagsByWs[t.workspaceId] ?? []);
    if (id) add[t.id] = id;
    else missing.add(t.workspaceId);
  }
  return { add, missing: [...missing] };
}
