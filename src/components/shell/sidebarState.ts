// Sidebar preferences that live on this device: panel widths, collapsed tree
// nodes, favourite (pinned) pages, recently opened pages, the Notes selection
// (notebook / section, and the last page opened in each section and notebook), the page sort, where opening a
// notebook goes, and the last place visited in each rail view (per workspace and overall) and the last view used, so
// the app reopens where you left off. All on this device: there's no per-user settings store on the server. Favourites and
// recent pages span every workspace (unified workspaces): one list per account
// on this device, migrated from the older per-workspace lists on first load.
import { create } from 'zustand';
import { platform } from '../../platform/index.ts';
import { patchMemory, type WsMemory } from './wsMemory.ts';

const KEY = 'noteapp.sidebar';
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 420;
export const SIDEBAR_DEFAULT = 216;
export const PAGES_MIN = 160;
export const PAGES_MAX = 380;
export const PAGES_DEFAULT = 200;
const RECENT_MAX = 8;

/** The rail's views. Calendar was one until it moved inside Tasks (List | Calendar); stored 'calendar' reads as Tasks. */
export type RailView = 'notes' | 'tasks';
export type PageSort = 'manual' | 'title' | 'updated';
export type NotebookOpen = 'last' | 'overview' | 'first';

interface Persisted {
  width: number;
  collapsed: Record<string, boolean>;
  /** Pinned pages across every workspace, in order. */
  favs: string[];
  /** Recently opened pages across every workspace, newest first. */
  recents: string[];
  /** Before unified workspaces: wsId → page ids (merged into favs / recents on load, then emptied). */
  favorites?: Record<string, string[]>;
  recent?: Record<string, string[]>;
  /** Width of the Notes view's second panel (the pages of the selected section). */
  pagesWidth: number;
  /** wsId → the notebook and section last selected in the Notes panel. */
  notesSel: Record<string, { nb?: string; sec?: string }>;
  /** notebook id → last selected section; section id → last opened page. */
  lastSection: Record<string, string>;
  lastPage: Record<string, string>;
  pageSort: PageSort;
  /** Show the selected section's pages in their own panel on windows wide enough for it (else folded into the tree). */
  pagesPanel: boolean;
  /** wsId → view → last path (with query) visited in that view. */
  lastLoc: Record<string, Partial<Record<RailView, string>>>;
  /** view → last path visited in that view in any workspace (unified workspaces switch workspace as you go). */
  lastAny?: Partial<Record<RailView, string>>;
  /** `userId:wsId` → the view, last Notes / Tasks paths and notebook / section last used there (see wsMemory.ts). */
  wsMem?: Record<string, WsMemory>;
  /** The rail view last used: the app reopens there. */
  lastView?: RailView;
  /** notebook id → the page last open in it (any section). */
  nbPage?: Record<string, string>;
  /** Where opening a notebook goes: the page last open in it, its overview, or its first page. */
  notebookOpen?: NotebookOpen;
  /** Bumped when the default widths change, so saved widths from older defaults reset once. */
  layout?: number;
}

const LAYOUT = 2;

function load(): Persisted {
  const base: Persisted = {
    width: SIDEBAR_DEFAULT,
    collapsed: {},
    favs: [],
    recents: [],
    pagesWidth: PAGES_DEFAULT,
    notesSel: {},
    lastSection: {},
    lastPage: {},
    pageSort: 'manual',
    pagesPanel: true,
    lastLoc: {},
    lastAny: {},
    wsMem: {},
    nbPage: {},
    notebookOpen: 'last',
    layout: LAYOUT,
  };
  try {
    const v = JSON.parse(platform.kv.get(KEY) ?? 'null');
    if (v && typeof v === 'object') {
      // Older installs saved the wider v0.2.0 defaults; start them on the narrower ones.
      if ((v.layout ?? 1) < LAYOUT) Object.assign(v, { width: SIDEBAR_DEFAULT, pagesWidth: PAGES_DEFAULT, layout: LAYOUT });
      return migrateCalendar(migrateLists({ ...base, ...v }));
    }
    // Migrate the older collapsed-only key.
    const old = JSON.parse(platform.kv.get('noteapp.collapsed') ?? 'null');
    if (old && typeof old === 'object') base.collapsed = old;
  } catch {
    /* fall through */
  }
  return base;
}

/**
 * Calendar is inside Tasks now: a remembered Calendar view reopens Tasks, and its last place (…/tasks/calendar?…,
 * which redirects to My Tasks as a calendar) becomes Tasks' last place where Tasks had none.
 */
export function migrateCalendar(v: Persisted): Persisted {
  type Old = Partial<Record<RailView | 'calendar', string>>;
  const fold = (m: Old | undefined): Partial<Record<RailView, string>> | undefined => {
    if (!m || typeof m !== 'object' || !('calendar' in m)) return m;
    const { calendar, ...rest } = m;
    return { ...rest, tasks: rest.tasks ?? calendar };
  };
  const lastLoc: Persisted['lastLoc'] = {};
  for (const [ws, m] of Object.entries(v.lastLoc ?? {})) lastLoc[ws] = fold(m as Old) ?? {};
  return { ...v, lastLoc, lastAny: fold(v.lastAny as Old), lastView: (v.lastView as string) === 'calendar' ? 'tasks' : v.lastView };
}

/** Merge the older per-workspace favourites and recent pages into the account-wide lists (once). */
export function migrateLists(v: Persisted): Persisted {
  const oldFav = v.favorites && typeof v.favorites === 'object' ? Object.values(v.favorites) : [];
  const oldRecent = v.recent && typeof v.recent === 'object' ? Object.values(v.recent) : [];
  if (!oldFav.length && !oldRecent.length && Array.isArray(v.favs) && Array.isArray(v.recents)) return v;
  const flat = (lists: unknown[]) => lists.flatMap((l) => (Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string') : []));
  const favs = [...new Set([...(Array.isArray(v.favs) ? v.favs : []), ...flat(oldFav)])];
  // Old recents carry no times: interleave the workspaces' lists so each keeps its newest first.
  const lists = oldRecent.map((l) => (Array.isArray(l) ? l.filter((x): x is string => typeof x === 'string') : []));
  const merged: string[] = [...(Array.isArray(v.recents) ? v.recents : [])];
  for (let i = 0; lists.some((l) => i < l.length); i++) for (const l of lists) if (i < l.length) merged.push(l[i]);
  const { favorites: _f, recent: _r, ...rest } = v;
  void _f;
  void _r;
  return { ...rest, favs, recents: [...new Set(merged)].slice(0, RECENT_MAX) };
}

export const useSidebar = create<Persisted>(load);

let saveTimer: ReturnType<typeof setTimeout> | undefined;
const save = () => {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  platform.kv.set(KEY, JSON.stringify(useSidebar.getState()));
};
// Leaving or reloading within the debounce must not lose the last change (recent pages, selection).
if (typeof window !== 'undefined') window.addEventListener('pagehide', () => saveTimer !== undefined && save());
useSidebar.subscribe(() => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 150);
});

const clamp = (w: number, min = SIDEBAR_MIN, max = SIDEBAR_MAX) => Math.round(Math.min(max, Math.max(min, w)));

export const sidebar = {
  setWidth: (w: number) => useSidebar.setState({ width: clamp(w) }),
  resetWidth: () => useSidebar.setState({ width: SIDEBAR_DEFAULT }),
  setPagesWidth: (w: number) => useSidebar.setState({ pagesWidth: clamp(w, PAGES_MIN, PAGES_MAX) }),
  resetPagesWidth: () => useSidebar.setState({ pagesWidth: PAGES_DEFAULT }),
  setPageSort: (pageSort: PageSort) => useSidebar.setState({ pageSort }),
  setPagesPanel: (pagesPanel: boolean) => useSidebar.setState({ pagesPanel }),
  /** Remember the Notes selection (and, per notebook / section, the last child chosen). */
  selectNotes: (wsId: string, nb: string | undefined, sec: string | undefined, page?: string) =>
    useSidebar.setState((s) => {
      const cur = s.notesSel[wsId];
      const same =
        cur?.nb === nb && cur?.sec === sec && (!nb || !sec || s.lastSection[nb] === sec) && (!sec || !page || s.lastPage[sec] === page) && (!nb || !page || s.nbPage?.[nb] === page);
      if (same) return s;
      return {
        notesSel: { ...s.notesSel, [wsId]: { nb, sec } },
        lastSection: nb && sec ? { ...s.lastSection, [nb]: sec } : s.lastSection,
        lastPage: sec && page ? { ...s.lastPage, [sec]: page } : s.lastPage,
        nbPage: nb && page ? { ...s.nbPage, [nb]: page } : s.nbPage,
      };
    }),
  /** Remember what was last visited in one workspace for one user (key from wsKey). */
  rememberWs: (key: string, patch: Partial<WsMemory>) =>
    useSidebar.setState((s) => {
      const wsMem = patchMemory(s.wsMem ?? {}, key, patch);
      return wsMem === s.wsMem ? s : { wsMem };
    }),
  setNotebookOpen: (notebookOpen: NotebookOpen) => useSidebar.setState({ notebookOpen }),
  rememberLocation: (wsId: string, view: RailView, path: string) =>
    useSidebar.setState((s) => {
      if (s.lastLoc[wsId]?.[view] === path && s.lastAny?.[view] === path && s.lastView === view) return s;
      return { lastLoc: { ...s.lastLoc, [wsId]: { ...s.lastLoc[wsId], [view]: path } }, lastAny: { ...s.lastAny, [view]: path }, lastView: view };
    }),
  toggleNode: (id: string, value?: boolean) =>
    useSidebar.setState((s) => ({ collapsed: { ...s.collapsed, [id]: value ?? !s.collapsed[id] } })),
  isFavorite: (pageId: string) => useSidebar.getState().favs.includes(pageId),
  toggleFavorite: (pageId: string) =>
    useSidebar.setState((s) => ({ favs: s.favs.includes(pageId) ? s.favs.filter((x) => x !== pageId) : [...s.favs, pageId] })),
  moveFavorite: (pageId: string, index: number) =>
    useSidebar.setState((s) => {
      const list = s.favs.filter((x) => x !== pageId);
      list.splice(Math.max(0, Math.min(index, list.length)), 0, pageId);
      return { favs: list };
    }),
  visit: (pageId: string) =>
    useSidebar.setState((s) => (s.recents[0] === pageId ? s : { recents: [pageId, ...s.recents.filter((x) => x !== pageId)].slice(0, RECENT_MAX) })),
  /** A page that got locked leaves the recent list (it may be gone for everyone but its owner). */
  forgetRecent: (pageId: string) =>
    useSidebar.setState((s) => (s.recents.includes(pageId) ? { recents: s.recents.filter((x) => x !== pageId) } : s)),
  /** Drop favourites and recent pages that no longer exist anywhere the user can see (from GET /tree). */
  prune: (visible: ReadonlySet<string>) =>
    useSidebar.setState((s) => {
      const favs = s.favs.filter((id) => visible.has(id));
      const recents = s.recents.filter((id) => visible.has(id));
      return favs.length === s.favs.length && recents.length === s.recents.length ? s : { favs, recents };
    }),
};
