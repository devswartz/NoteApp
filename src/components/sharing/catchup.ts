// Catch up (the bell's second tab): changes others made in notebooks you follow. Owner: Collaboration & Access.
// Server: docs/design/catch-up-api.md (GET /catchup, /catchup/count, POST /catchup/read, /catchup/seen, /follow).
//
// Quiet by design: Catch up never feeds the bell badge, the tab title or the app icon badge (only "For you" does).
// With Catch up off (`enabled: false`) the tab is hidden and nothing is fetched beyond the cheap count.
import { create } from 'zustand';
import { api, get, post } from '../../api.ts';

export type FollowLevel = 'all' | 'catchup' | 'muted';

export interface CatchUpCounts {
  comments: number;
  replies: number;
  resolved: number;
  edits: number;
  renames: number;
  tasks_added: number;
  tasks_done: number;
}
export interface CatchUpPage {
  id: string;
  title: string;
  actors: { id: string; name: string }[];
  latest_at: string;
  counts: CatchUpCounts;
  snippet: string | null;
  locked: boolean;
}
export interface CatchUpGroup {
  /** null: "Shared with me" (pages shared with you on their own). */
  notebook: { id: string; name: string; workspace_id: string } | null;
  pages: CatchUpPage[];
}
export interface CatchUpList {
  enabled: boolean;
  generated_at: string;
  items: CatchUpGroup[];
  total_pages: number;
  next_cursor: string | null;
}
export interface CatchUpCount {
  enabled: boolean;
  toast: boolean;
  generated_at: string;
  pages: number;
  changes: number;
  notebooks: number;
}
export interface FollowItem {
  scope: 'notebook' | 'page';
  id: string;
  name: string;
  workspace_id: string;
  level: FollowLevel;
}

interface CatchUpState {
  /** null until the first count answers (the tab stays hidden until then). */
  enabled: boolean | null;
  toast: boolean;
  count: CatchUpCount | null;
  list: CatchUpList | null;
  /** The list is being (re)loaded. */
  loading: boolean;
  /** The last list load failed (offline): the old list stays, with a note. */
  offline: boolean;
  /** "Catch up on this notebook": only this scope in the list. */
  scope: string | null;
  follow: FollowItem[] | null;
  /** Asks a bell to open its panel (toast, notebook menu); `seq` changes each time. */
  openRequest: { seq: number; tab: 'you' | 'catchup' } | null;
}

export const useCatchUp = create<CatchUpState>(() => initial());
const set = useCatchUp.setState;
const st = useCatchUp.getState;

function initial(): CatchUpState {
  return { enabled: null, toast: false, count: null, list: null, loading: false, offline: false, scope: null, follow: null, openRequest: null };
}

export function resetCatchUp() {
  set(initial());
}

let countSeq = 0;
/** The quiet tab count and toast numbers. Cheap; safe to call on focus, timers and socket events. */
export async function refreshCatchUpCount(): Promise<CatchUpCount | null> {
  const seq = ++countSeq;
  try {
    const c = await get<CatchUpCount>('/catchup/count');
    if (seq !== countSeq) return c;
    set({ count: c, enabled: c.enabled, toast: c.enabled && c.toast });
    if (!c.enabled) set({ list: null, scope: null });
    return c;
  } catch {
    return null;
  }
}

let listSeq = 0;
/** The Catch up list (first 20 pages), optionally for one scope. */
export async function loadCatchUp(scope: string | null = st().scope) {
  const seq = ++listSeq;
  set({ loading: true, scope });
  try {
    const q = new URLSearchParams();
    if (scope) q.set('scope', scope);
    const r = await get<CatchUpList>(`/catchup${q.size ? `?${q}` : ''}`);
    if (seq !== listSeq) return;
    set({ list: r, loading: false, offline: false, enabled: r.enabled });
  } catch {
    if (seq === listSeq) set({ loading: false, offline: true });
  }
}

/** "+N more pages": appends the next batch. */
export async function loadMoreCatchUp() {
  const l = st().list;
  if (!l?.next_cursor) return;
  const q = new URLSearchParams({ cursor: l.next_cursor });
  if (st().scope) q.set('scope', st().scope!);
  try {
    const r = await get<CatchUpList>(`/catchup?${q}`);
    const groups = [...l.items.map((g) => ({ ...g, pages: [...g.pages] }))];
    for (const g of r.items) {
      const same = groups.find((x) => (x.notebook?.id ?? null) === (g.notebook?.id ?? null));
      if (same) same.pages.push(...g.pages.filter((p) => !same.pages.some((q2) => q2.id === p.id)));
      else groups.push(g);
    }
    set({ list: { ...l, items: groups, next_cursor: r.next_cursor } });
  } catch {
    set({ offline: true });
  }
}

/** Drops pages (or whole groups) from the shown list without a reload. */
function dropLocal(pred: (g: CatchUpGroup, p: CatchUpPage) => boolean) {
  const l = st().list;
  if (!l) return;
  let removed = 0;
  const items = l.items
    .map((g) => {
      const pages = g.pages.filter((p) => !pred(g, p));
      removed += g.pages.length - pages.length;
      return { ...g, pages };
    })
    .filter((g) => g.pages.length);
  set({ list: { ...l, items, total_pages: Math.max(0, l.total_pages - removed) } });
}

/**
 * Mark read: 'all' (the tab's button), a notebook id (its header) or a page id (a row's ×).
 * Uses the list's generated_at, so changes that came in after the list was built stay.
 */
export async function markCatchUpRead(scope: 'all' | string) {
  const l = st().list;
  const upTo = l?.generated_at ?? st().count?.generated_at ?? new Date().toISOString();
  if (scope === 'all') {
    if (st().scope) {
      // A filtered list: "Mark all read" means this notebook only.
      return markCatchUpRead(st().scope!);
    }
    if (l) set({ list: { ...l, items: [], total_pages: 0, next_cursor: null } });
  } else dropLocal((g, p) => g.notebook?.id === scope || p.id === scope);
  try {
    await post('/catchup/read', { scope, upTo });
  } catch {
    /* the next load shows what's still unread */
  }
  void refreshCatchUpCount();
}

/** Pages this device has already told the server it opened (this session). */
const reported = new Set<string>();
/** The page was open in the foreground for 3 s: it no longer needs catching up on. */
export async function reportPageSeen(pageId: string) {
  const s = st();
  if (!s.enabled) return;
  const listed = !!s.list?.items.some((g) => g.pages.some((p) => p.id === pageId));
  // Nothing to catch up on anywhere (and not in the list): nothing to report.
  if (!listed && !(s.count && s.count.pages > 0)) return;
  if (!listed && reported.has(pageId)) return;
  reported.add(pageId);
  dropLocal((_, p) => p.id === pageId);
  try {
    await post('/catchup/seen', { items: [{ pageId, seenAt: new Date().toISOString(), marker: null }] });
  } catch {
    reported.delete(pageId);
    return;
  }
  void refreshCatchUpCount();
}

let leaveTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * You left a page: the server clears a page's items when you edit or comment on it (at the room's save), so a moment
 * later refresh what the panel shows.
 */
export function pageLeft() {
  if (!st().enabled) return;
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    void refreshCatchUpCount();
    if (st().list) void loadCatchUp();
  }, 4000);
}

// ── Follow levels ───────────────────────────────────────────────────────────

export async function loadFollow() {
  try {
    const r = await get<{ items: FollowItem[] }>('/follow');
    set({ follow: r.items });
  } catch {
    /* the menu just doesn't offer Follow */
  }
}

export async function setFollowLevel(id: string, level: FollowLevel) {
  const prev = st().follow;
  set({ follow: prev?.map((f) => (f.id === id ? { ...f, level } : f)) ?? prev });
  try {
    const item = await api<FollowItem>(`/follow/${encodeURIComponent(id)}`, { method: 'PUT', json: { level } });
    set({ follow: st().follow?.map((f) => (f.id === id ? item : f)) ?? null });
  } catch (e) {
    set({ follow: prev });
    throw e;
  }
  void refreshCatchUpCount();
  if (st().list) void loadCatchUp();
}

// ── Opening the panel from elsewhere ────────────────────────────────────────

let reqSeq = 0;
/** Opens the bell's panel on a tab; `scope` filters Catch up to one notebook ("Catch up on this notebook"). */
export function openNotificationPanel(tab: 'you' | 'catchup', scope: string | null = null) {
  if (tab === 'catchup') set({ scope });
  set({ openRequest: { seq: ++reqSeq, tab } });
}
/** Bells claim an open request once, so only one of several mounted bells opens. */
let claimed = 0;
export function claimOpenRequest(seq: number): boolean {
  if (seq <= claimed) return false;
  claimed = seq;
  return true;
}

// ── Text ────────────────────────────────────────────────────────────────────

/** The parts of a row's counts line, in order ("3 comments", "edited", "2 tasks done"). Caller translates. */
export function countParts(c: CatchUpCounts): { key: keyof CatchUpCounts; n: number }[] {
  const order: (keyof CatchUpCounts)[] = ['comments', 'replies', 'resolved', 'edits', 'renames', 'tasks_added', 'tasks_done'];
  return order.filter((k) => c[k] > 0).map((k) => ({ key: k, n: c[k] }));
}

/** Where a Catch up row opens. */
export function catchUpHref(g: CatchUpGroup, p: CatchUpPage): string {
  return g.notebook ? `/w/${g.notebook.workspace_id}/p/${p.id}` : `/shared/${p.id}`;
}
