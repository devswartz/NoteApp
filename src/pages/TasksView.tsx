// Task dashboard: one route (/w/:wsId/tasks/:view[?view=<saved id>]). The list views share one body
// (./tasks/ListViews.tsx) under one header and filter bar (docs/design/tasks-page.md); Calendar is its own page.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { taskView, loadDensity, useDensity, useTaskView } from './tasks/taskViewState.ts';
import { VIEWS, type ViewId } from '../lib/taskViews.ts';
import { ProductivityLine, ViewBody, useViewModel, type ViewModel } from './tasks/ListViews.tsx';
import { CalendarView } from './tasks/CalendarView.tsx';
import '../styles/tasks.css';
import { savedViewPath, setupOf, useSavedViews, type SavedView } from './tasks/savedViews.ts';
import { FilterBar } from './tasks/FilterBar.tsx';
import { BulkBar } from './tasks/BulkBar.tsx';
import { useTaskListCommands } from './tasks/commands.tsx';
import { useMyWorkspaces, useShowWorkspaces } from './tasks/WorkspaceChips.tsx';
import { BASE_LABELS, baseOfView, type BaseId } from './tasks/viewSetup.ts';
import { useFilterWords } from './tasks/FilterChips.tsx';
import { saveOpenView, saveViewAs, useCanSaveOver } from './tasks/ViewActions.tsx';
import { useUnified } from '../store/unified.ts';
import { useIsMobile } from '../components/ui.tsx';
import { ui } from '../store.ts';
import { useListClipboard } from './tasks/clipboard.ts';

/** Set by the old /tasks/completed link: All tasks opens with Status Completed. */
let openCompleted = false;

export function TasksView() {
  const { view: viewParam, wsId } = useParams() as { view: string; wsId: string };
  const view = viewParam as ViewId;
  useTaskListCommands();
  useListClipboard();
  useEffect(loadDensity, []);
  // Before the views' own effects: another workspace starts fresh.
  useLayoutEffect(() => taskView.forWorkspace(wsId), [wsId]);
  const [params] = useSearchParams();
  const savedParam = params.get('view');
  // ?task=<id> (a copied task link, a notification): open that task's details.
  const taskParam = params.get('task');
  const pageParam = params.get('page');
  useEffect(() => {
    if (taskParam) ui.openTask(taskParam);
  }, [taskParam]);
  const base = baseOfView(view);
  const views = useSavedViews(wsId);
  const target = savedParam ? views.find((v) => v.id === savedParam) : undefined;
  const navigate = useNavigate();
  // Open the view when the link changes: a built-in view clean, a saved one as stored (once the views have loaded).
  // Later edits (or a live reload of the views) never snap back; leaving a view drops what wasn't saved.
  const openedKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!base) return;
    if (target && target.base !== base) {
      navigate(savedViewPath(wsId, target), { replace: true });
      return;
    }
    const key = `${wsId}|${base}|${target ? target.id : ''}|${pageParam ?? ''}`;
    if (openedKey.current === key && !openCompleted) return;
    openedKey.current = key;
    taskView.open(base, target ? { id: target.id, setup: setupOf(target), workspaces: target.workspaces } : undefined);
    // ?page=<id> (a note's Task menu: "Open in Tasks"): the view narrowed to that page's tasks (a Page chip; Reset drops it).
    if (pageParam) taskView.setFilters((f) => ({ ...f, pageId: { values: [pageParam], not: false } }));
    if (openCompleted) {
      openCompleted = false;
      taskView.setFilters((f) => ({ ...f, status: 'done' }));
      useTaskView.setState((s) => ({ opened: { ...s.opened, filters: { ...s.opened.filters, status: 'done' } } }));
    }
  }, [wsId, base, target, navigate, pageParam]);
  const m = useViewModel(base ?? 'all');
  const density = useDensity((s) => s.density);
  const isMobile = useIsMobile();
  // The old Completed view (and its deep links) is All tasks with Status Completed.
  if (viewParam === 'completed') return <CompletedRedirect />;
  if (!VIEWS.some((v) => v.id === view)) return <Navigate to="../today" replace />;
  return (
    <div className={`tasks-page task-views ${density === 'compact' && !isMobile ? 'is-compact' : ''}`}>
      {view === 'calendar' || !base ? (
        <CalendarView />
      ) : (
        <div className="tasks-inner">
          <ViewHeader base={base} saved={target} wsId={wsId} m={m} />
          <FilterBar m={m} />
          <ViewBody m={m} />
        </div>
      )}
      {view !== 'calendar' && <BulkBar />}
    </div>
  );
}

const SUBTITLES: Record<BaseId, [string, string]> = {
  today: ['What to do now: overdue and due today, assigned to you.', 'What to do now: overdue and due today, assigned to you.'],
  my: ['Everything that’s yours, by notebook and page, dated or not.', 'Everything that’s yours, by workspace and page, dated or not.'],
  upcoming: ['What’s coming: your tasks due from tomorrow through the next two weeks.', 'What’s coming: your tasks due from tomorrow through the next two weeks.'],
  all: ['Every task in the workspace.', 'Every task across your workspaces.'],
  team: ['Who’s working on what across the workspace.', 'Who’s working on what across your workspaces.'],
};

/** The title, a saved view's "modified · Save · Reset", Today's progress line and the subtitle. */
function ViewHeader({ base, saved, wsId, m }: { base: BaseId; saved: SavedView | undefined; wsId: string; m: ViewModel }) {
  const across = useShowWorkspaces();
  const navigate = useNavigate();
  const chips = useUnified((s) => s.taskWorkspaceFilter);
  const workspaces = useMyWorkspaces();
  const canSave = useCanSaveOver(saved);
  const words = useFilterWords(saved?.filters ?? useTaskView.getState().filters);
  const chipsChanged = !!saved?.workspaces && (saved.workspaces.length !== chips.length || saved.workspaces.some((w) => !chips.includes(w)));
  const modified = !!saved && (m.dirty || chipsChanged);
  const subtitle = useMemo(() => {
    if (!saved) return SUBTITLES[base][across ? 1 : 0];
    const ws = saved.workspaces?.length ? workspaces.filter((w) => saved.workspaces!.includes(w.id)).map((w) => w.name) : [];
    return ['Saved view', [BASE_LABELS[base], ...ws, ...words, saved.filters.q ? `“${saved.filters.q}”` : ''].filter(Boolean).join(', ')].join(' · ');
  }, [saved, base, across, workspaces, words]);
  return (
    <header className="view-head">
      <div className="view-title-row">
        <h1>
          {saved?.name ?? BASE_LABELS[base]}
          {modified && <span className="view-modified"> · modified</span>}
        </h1>
        {modified && (
          <div className="view-modified-actions">
            {canSave ? (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveOpenView(wsId, saved!)}>
                Save
              </button>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void saveViewAs(wsId, navigate, `${saved!.name} (copy)`)}>
                Save as new
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={taskView.reset}>
              Reset
            </button>
          </div>
        )}
        {base === 'today' && <ProductivityLine />}
      </div>
      <p className="muted">{subtitle}</p>
    </header>
  );
}

/** /tasks/completed (old bookmarks, deep links): All tasks with Status Completed. Other query parameters are kept. */
function CompletedRedirect() {
  const { wsId } = useParams() as { wsId: string };
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    openCompleted = true;
    navigate(`/w/${wsId}/tasks/all${search}`, { replace: true });
  }, [wsId, search, navigate]);
  return null;
}
