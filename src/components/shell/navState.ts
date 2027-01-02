// Where each rail view opens and the Notes selection (notebook → section → page)
// derived from the route. The pure rules are in navRules.ts.
import { useEffect } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useStore } from '../../store.ts';
import { unifiedFlatTree, workspaceOfNotebook, workspaceOfPage, workspaceOfSection } from '../../store/unified.ts';
import { useSidebar, type RailView } from './sidebarState.ts';
import { byPos } from './treePosition.ts';
import { clearPanePin, usePanePin } from './dndState.ts';
import { resolveNotes, wsKey, type Existence } from './wsMemory.ts';
import { childSections, resolveSelection, VIEW_HOME, type NotesSelection } from './navRules.ts';

export * from './navRules.ts';

/**
 * Where a rail button (and the app at launch) goes: the last place visited in that view, in this workspace or
 * (unified workspaces, where you move between workspaces as you go) in any. Notes: the last page open, unless you
 * last stood on a notebook or section screen; the bare overview only when there's no page to go back to.
 */
export function viewTarget(wsId: string, view: RailView): string {
  const s = useSidebar.getState();
  const own = s.lastLoc[wsId]?.[view];
  const mine = own && own.startsWith(`/w/${wsId}/`) ? own : undefined;
  const any = s.lastAny?.[view];
  const home = `/w/${wsId}/${VIEW_HOME[view]}`;
  const mem = s.wsMem?.[wsKey(useStore.getState().user?.id, wsId)];
  if (view !== 'notes') {
    // This workspace's own last Tasks view wins (switching away and back reopens it).
    const ownTasks = mem?.tasks;
    if (ownTasks && ownTasks.startsWith(`/w/${wsId}/tasks/`)) return ownTasks;
    // Task views list every workspace's tasks: the last view opens under this workspace.
    const last = mine ?? (any ? any.replace(/^\/w\/[^/]+\//, `/w/${wsId}/`) : undefined);
    return last && /^\/w\/[^/]+\/tasks\//.test(last) ? last : home;
  }
  // This workspace's remembered place: the page, else its section, else its notebook (never an error).
  const found = resolveNotes(mem, wsId, existence());
  if (found?.kind === 'path' && !isOverview(found.path)) return found.path;
  if (found?.kind === 'section') return sectionTarget(wsId, found.id);
  if (found?.kind === 'notebook') return notebookTarget(wsId, found.id);
  const last = [mine, any].find((p) => !!p && notesPlaceExists(p));
  if (last && !isOverview(last)) return last;
  const page = lastPagePath(wsId);
  return page ?? last ?? home;
}

const isOverview = (path: string) => {
  const [p, q = ''] = path.split('?');
  const params = new URLSearchParams(q);
  return /\/notes\/?$/.test(p) && !params.get('nb') && !params.get('sec');
};

/** Is the page / notebook / section a remembered Notes path points at still there? */
function notesPlaceExists(path: string): boolean {
  const flat = [useStore.getState().tree, unifiedFlatTree()];
  const page = path.match(/\/p\/([^/?#]+)/)?.[1];
  if (page) return flat.some((t) => t.pages.some((p) => p.id === page));
  const q = new URLSearchParams(path.split('?')[1] ?? '');
  const sec = q.get('sec');
  if (sec) return flat.some((t) => t.sections.some((x) => x.id === sec));
  const nb = q.get('nb');
  if (nb) return flat.some((t) => t.notebooks.some((x) => x.id === nb));
  // The bare overview of a workspace: there while the workspace is one of this account's. The device remembers the last
  // Notes place of whoever used it; another account's overview would send the app there, back to / and round again.
  const ws = path.match(/^\/w\/([^/?#]+)/)?.[1];
  return !!ws && useStore.getState().workspaces.some((w) => w.id === ws);
}

function existence(): Existence {
  const flat = [useStore.getState().tree, unifiedFlatTree()];
  return {
    page: (id) => flat.some((t) => t.pages.some((p) => p.id === id)),
    section: (id) => flat.some((t) => t.sections.some((x) => x.id === id)),
    notebook: (id) => flat.some((t) => t.notebooks.some((x) => x.id === id)),
  };
}

/** The page most recently open on this device that's still there, as a path. */
function lastPagePath(wsId: string): string | undefined {
  const { tree } = useStore.getState();
  for (const id of useSidebar.getState().recents) {
    if (tree.pages.some((p) => p.id === id)) return `/w/${wsId}/p/${id}`;
    const ws = unifiedFlatTree().pages.some((p) => p.id === id) ? workspaceOfPage(id) : undefined;
    if (ws) return `/w/${ws}/p/${id}`;
  }
  return undefined;
}

/**
 * The Notes selection: from the open page when there is one, else from
 * /notes?nb=&sec=, else the last selection on this device, else the first
 * notebook and its first section.
 */
export function useNotesSelection(wsId: string): NotesSelection {
  const { pathname } = useLocation();
  const [params] = useSearchParams();
  const tree = useStore((s) => s.tree);
  const me = useStore((s) => s.user?.id ?? '');
  const stored = useSidebar((s) => s.notesSel[wsId]);
  const lastSection = useSidebar((s) => s.lastSection);
  const pin = usePanePin((s) => s.pin);
  // The pin lasts until the user opens something else.
  const openId = pathname.match(/\/p\/([^/?#]+)/)?.[1] ?? null;
  useEffect(() => {
    if (pin && pin.pageId !== openId) clearPanePin();
  }, [pin, openId]);
  return resolveSelection(tree, me, pathname, params, stored, lastSection, pin);
}

/** The tree that holds a section / notebook: the current workspace's, else the cross-workspace /tree. */
function treeWithSection(sectionId: string) {
  const { tree } = useStore.getState();
  return tree.sections.some((s) => s.id === sectionId) ? tree : unifiedFlatTree();
}
export function treeWithNotebook(notebookId: string) {
  const { tree } = useStore.getState();
  return tree.notebooks.some((n) => n.id === notebookId) ? tree : unifiedFlatTree();
}

/**
 * Where opening a section goes: its last opened page, else its first page, else the empty-section screen.
 * A section of another workspace (unified workspaces) opens under that workspace's route.
 */
export function sectionTarget(wsId: string, sectionId: string): string {
  const tree = treeWithSection(sectionId);
  if (tree !== useStore.getState().tree) wsId = workspaceOfSection(sectionId) ?? wsId;
  const pages = tree.pages.filter((p) => p.sectionId === sectionId).sort(byPos);
  const last = useSidebar.getState().lastPage[sectionId];
  const page = pages.find((p) => p.id === last) ?? pages[0];
  return page ? `/w/${wsId}/p/${page.id}` : `/w/${wsId}/notes?sec=${encodeURIComponent(sectionId)}`;
}

/**
 * Where opening a notebook goes: its last section (see sectionTarget), else the notebook screen. A notebook of
 * another workspace opens under that workspace's route (the implicit switch).
 */
export function notebookTarget(wsId: string, notebookId: string): string {
  const tree = treeWithNotebook(notebookId);
  if (tree !== useStore.getState().tree) wsId = workspaceOfNotebook(notebookId) ?? wsId;
  const { notebookOpen = 'last', nbPage } = useSidebar.getState();
  const overview = `/w/${wsId}/notes?nb=${encodeURIComponent(notebookId)}`;
  if (notebookOpen === 'overview') return overview;
  const inNotebook = new Set(tree.sections.filter((s) => s.notebookId === notebookId).map((s) => s.id));
  if (notebookOpen === 'first') {
    const first = firstPageOf(tree, notebookId, null);
    return first ? `/w/${wsId}/p/${first}` : overview;
  }
  // The page last open in this notebook (any section, nested ones too), while it's still in the notebook.
  const lastPage = nbPage?.[notebookId];
  if (lastPage && tree.pages.some((p) => p.id === lastPage && inNotebook.has(p.sectionId))) return `/w/${wsId}/p/${lastPage}`;
  const last = useSidebar.getState().lastSection[notebookId];
  const sec = tree.sections.find((s) => s.id === last && s.notebookId === notebookId) ?? childSections(tree, notebookId, null)[0];
  return sec ? sectionTarget(wsId, sec.id) : `/w/${wsId}/notes?nb=${encodeURIComponent(notebookId)}`;
}

/**
 * Phones: tapping a notebook or a section always shows its own screen (what it holds), never a page; only tapping a
 * page opens a page. Another workspace's notebook opens under that workspace's route.
 */
export function notebookScreen(wsId: string, notebookId: string): string {
  const tree = treeWithNotebook(notebookId);
  if (tree !== useStore.getState().tree) wsId = workspaceOfNotebook(notebookId) ?? wsId;
  return `/w/${wsId}/notes?nb=${encodeURIComponent(notebookId)}`;
}

export function sectionScreen(wsId: string, sectionId: string): string {
  const tree = treeWithSection(sectionId);
  if (tree !== useStore.getState().tree) wsId = workspaceOfSection(sectionId) ?? wsId;
  return `/w/${wsId}/notes?sec=${encodeURIComponent(sectionId)}`;
}

/** The first page of a notebook in tree order: the first section (or its subsections, depth first) that has pages. */
function firstPageOf(tree: ReturnType<typeof treeWithNotebook>, notebookId: string, parent: string | null): string | undefined {
  for (const sec of childSections(tree, notebookId, parent)) {
    const page = tree.pages.filter((p) => p.sectionId === sec.id).sort(byPos)[0];
    if (page) return page.id;
    const nested = firstPageOf(tree, notebookId, sec.id);
    if (nested) return nested;
  }
  return undefined;
}
