// The context panels next to the rail (shell/Rail.tsx): one per view.
//   Notes    → shell/NotesPanel.tsx: notebook picker + section tree, and a second
//              panel with the selected section's pages (folded into the first
//              on narrow windows and phones)
//   Tasks    → shell/TasksPanel.tsx (with a small month calendar when Tasks shows as a calendar)
// Under either, the suite modules the server has (modules/ModuleNav.tsx: Files, …); a module's page keeps the
// panel of the last view, like Settings.
// Settings and Activity keep the panel of the last view. On phones this is the
// drawer behind the top bar's menu button, with the user menu (there is no rail
// there; on servers without unified workspaces also the workspace switcher). Device-local state (widths, collapsed
// nodes, favourites, the Notes selection) is in shell/sidebarState.ts.
import { useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { createPageIn } from '../editor/defaultTemplates.ts';
import { errorToast, ui, useStore } from '../store.ts';
import { useIsMobile, useMediaQuery } from './ui.tsx';
import { sidebar, useSidebar, PAGES_MAX, PAGES_MIN, SIDEBAR_MAX, SIDEBAR_MIN, type RailView } from './shell/sidebarState.ts';
import { MoveDialog } from './shell/MoveDialog.tsx';
import { useNotesSelection, viewOf } from './shell/navState.ts';
import { NotesPanel, PagesPanel } from './shell/NotesPanel.tsx';
import { TasksPanel } from './shell/TasksPanel.tsx';
import { UserMenu, WorkspaceSwitcher } from './shell/Rail.tsx';
import { unifiedNotebook, useUnified } from '../store/unified.ts';
import { platform } from '../platform/index.ts';
import { wsKey } from './shell/wsMemory.ts';
import { ModuleNav } from '../modules/ModuleNav.tsx';

/** platform.kv: the workspace of the notebook last opened in Notes (the `/` home goes there; src/App.tsx). */
export const LAST_NOTEBOOK_WS_KEY = 'noteapp.lastNbWs';
import type { MoveItem, NodeProps } from './shell/notesRows.tsx';

/**
 * Below this width the pages list folds into the sections tree (one panel instead of two).
 * 1200 keeps two panels on a maximised 1920px screen at 150% Windows scaling (1280 wide).
 */
export const FOLD_QUERY = '(max-width: 1199px)';

export function Sidebar() {
  const { wsId } = useParams() as { wsId: string };
  const me = useStore((s) => s.user?.id);
  const role = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role);
  const unified = useUnified((s) => s.unified);
  useUnified((s) => s.tree); // re-render when the notebook roles change
  const sel = useNotesSelection(wsId);
  // Unified workspaces: rights come from the notebook's grant too (view-only notebooks hide editing).
  const nbRole = unified ? unifiedNotebook(sel.notebookId)?.myRole : undefined;
  const canEdit = role !== undefined && role !== 'viewer' && nbRole !== 'view';
  const isAdmin = role === 'owner' || role === 'admin';
  const collapsed = useSidebar((s) => s.collapsed);
  const [editing, setEditing] = useState<string | null>(null);
  const [moving, setMoving] = useState<MoveItem>(null);
  const navigate = useNavigate();
  const location = useLocation();
  const isMobile = useIsMobile();
  const narrow = useMediaQuery(FOLD_QUERY);
  const pagesPanel = useSidebar((s) => s.pagesPanel);
  const folded = isMobile || narrow || !pagesPanel;
  const view = viewOf(location.pathname);
  const [lastView, setLastView] = useState<RailView>(view ?? 'tasks');
  const panel = view ?? lastView;

  useEffect(() => {
    if (isMobile) ui.setSidebar(false); // close the drawer after navigating
    const pageId = location.pathname.match(/\/p\/([^/?#]+)/)?.[1];
    if (pageId) sidebar.visit(pageId);
    if (view) {
      setLastView(view);
      sidebar.rememberLocation(wsId, view, location.pathname + location.search);
      sidebar.rememberWs(wsKey(me, wsId), { view, [view]: location.pathname + location.search });
    }
  }, [location.pathname, location.search, isMobile, wsId, view, me]);

  // Remember the Notes selection (and the last page of each section) for next time.
  useEffect(() => {
    if (view === 'notes' && sel.notebookId) {
      sidebar.selectNotes(wsId, sel.notebookId, sel.sectionId ?? undefined, sel.pageId ?? undefined);
      sidebar.rememberWs(wsKey(me, wsId), { nb: sel.notebookId, sec: sel.sectionId ?? undefined });
      platform.kv.set(LAST_NOTEBOOK_WS_KEY, wsId);
    }
  }, [view, wsId, me, sel.notebookId, sel.sectionId, sel.pageId]);

  // `template`: the section's default (New page), a chosen one (New page from template), or null for blank.
  const createPage = async (sectionId: string, template: 'default' | string | null = 'default') => {
    try {
      const { id } = await createPageIn(sectionId, template);
      sidebar.toggleNode(sectionId, false);
      navigate(`/w/${wsId}/p/${id}`);
    } catch (e) {
      errorToast(e);
    }
  };

  const nodeProps: NodeProps = { wsId, collapsed, editing, setEditing, canEdit, createPage, setMoving };
  const twoPanels = panel === 'notes' && !folded;

  return (
    <nav className={`sidebar view-${panel} ${twoPanels ? 'has-pages' : ''}`} aria-label="Sidebar">
      {isMobile && unified !== true && (
        <div className="sb-top">
          <WorkspaceSwitcher />
        </div>
      )}
      <div className="sb-panel" data-panel={panel}>
        {panel === 'notes' && <NotesPanel sel={sel} folded={folded} isAdmin={isAdmin} {...nodeProps} />}
        {panel === 'tasks' && <TasksPanel wsId={wsId} canEdit={canEdit} />}
        {/* Suite modules (Files, …) where the server has them: below the view's panel, in every view. */}
        <ModuleNav wsId={wsId} />
        {!isMobile && <PanelResizer which="panel" />}
      </div>
      {twoPanels && (
        <div className="pages-panel">
          <PagesPanel sectionId={sel.sectionId} {...nodeProps} />
          <PanelResizer which="pages" />
        </div>
      )}
      {isMobile && (
        <div className="sb-foot">
          <UserMenu wsId={wsId} full />
        </div>
      )}
      <MoveDialog item={moving} onClose={() => setMoving(null)} />
    </nav>
  );
}

/** Drag (or arrow keys) to resize a panel; double-click resets. Widths are kept per device. */
function PanelResizer({ which }: { which: 'panel' | 'pages' }) {
  const width = useSidebar((s) => (which === 'panel' ? s.width : s.pagesWidth));
  const setWidth = which === 'panel' ? sidebar.setWidth : sidebar.setPagesWidth;
  const cssVar = which === 'panel' ? '--sidebar-w' : '--pages-w';
  useEffect(() => {
    document.documentElement.style.setProperty(cssVar, `${width}px`);
  }, [width, cssVar]);
  return (
    <div
      className="sb-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label={which === 'panel' ? 'Resize sidebar' : 'Resize pages panel'}
      aria-valuemin={which === 'panel' ? SIDEBAR_MIN : PAGES_MIN}
      aria-valuemax={which === 'panel' ? SIDEBAR_MAX : PAGES_MAX}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize · double-click to reset"
      onDoubleClick={which === 'panel' ? sidebar.resetWidth : sidebar.resetPagesWidth}
      onKeyDown={(e) => {
        if (e.key === 'ArrowLeft') setWidth(width - 16);
        if (e.key === 'ArrowRight') setWidth(width + 16);
      }}
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX;
        const startW = width;
        document.body.classList.add('is-resizing');
        const move = (ev: PointerEvent) => setWidth(startW + ev.clientX - startX);
        const up = () => {
          document.body.classList.remove('is-resizing');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
    />
  );
}
