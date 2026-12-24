// Task dashboard: one route (/w/:wsId/tasks/:view[?view=<saved id>][&show=calendar]). The views share one header and
// filter bar (docs/design/tasks-page.md) over one body: the list (./tasks/ListViews.tsx) or, shown as a calendar
// (docs/rewrite/tasks-workspaces-calendar.md §5), the same filtered tasks on a month or week grid
// (./tasks/CalendarView.tsx). The old Calendar route (/tasks/calendar) opens My Tasks as a calendar.
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { Navigate, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';

import { presentationChanged, taskView, loadDensity, useDensity, useTaskView } from './tasks/taskViewState.ts';
import { VIEWS, type Filters, type ViewId } from '../lib/taskViews.ts';
import { ProductivityLine, ViewBody, useViewModel, type ViewModel } from './tasks/ListViews.tsx';
import { CalendarView } from './tasks/CalendarView.tsx';
import '../styles/tasks.css';
import { chipsDiffer, savedViewPath, setupOf, useSavedViews, type SavedView } from './tasks/savedViews.ts';
import { calendarModeOf, fromOldCalendar, presentationOf, setPresentationParams, type CalendarMode, type Presentation } from './tasks/presentation.ts';
import { PresentationToggle } from './tasks/PresentationToggle.tsx';
import { t } from '../i18n/index.ts';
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
import { useTaskUndoKeys } from './tasks/undoKeys.ts';

/** Set by the old /tasks/completed link: All tasks opens with Status Completed. */
let openCompleted = false;
/** Set by the old /tasks/calendar link: its ?who / ?tags / ?team as the view's filters. */
let openFilters: Partial<Filters> | null = null;

/** List, or calendar with its mode: one key, so a list's leftover ?mode doesn't count as a change. */
const showKey = (p: Presentation, m: CalendarMode) => (p === 'calendar' ? `calendar|${m}` : 'list');

export function TasksView() {
  const { view: viewParam, wsId } = useParams() as { view: string; wsId: string };
  const view = viewParam as ViewId;
  useTaskListCommands();
  useListClipboard();
  useTaskUndoKeys();
  useEffect(loadDensity, []);
  // Before the views' own effects: another workspace starts fresh.
  useLayoutEffect(() => taskView.forWorkspace(wsId), [wsId]);
  const [params, setParams] = useSearchParams();
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const show = presentationOf(params);
  const calMode = calendarModeOf(params);
  const urlShow = showKey(show, calMode);
  /** The URL's list-or-calendar already accounted for (by opening a view, or by following it). */
  const urlSeen = useRef<string | null>(null);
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
    if (openedKey.current === key && !openCompleted && !openFilters) return;
    openedKey.current = key;
    taskView.open(
      base,
      target ? { id: target.id, setup: setupOf(target), workspaces: target.scopeGone ? undefined : target.workspaces, presentation: target.presentation, calendarMode: target.calendarMode } : undefined,
      { presentation: show, calendarMode: calMode },
    );
    // A saved view opens as it was saved (list or calendar): bring the URL in step.
    const s = useTaskView.getState();
    urlSeen.current = urlShow;
    if (showKey(s.presentation, s.calendarMode) !== urlShow) setParams((p) => setPresentationParams(p, s.presentation, s.calendarMode), { replace: true });
    // ?page=<id> (a note's Task menu: "Open in Tasks"): the view narrowed to that page's tasks (a Page chip; Reset drops it).
    if (pageParam) taskView.setFilters((f) => ({ ...f, pageId: { values: [pageParam], not: false } }));
    if (openCompleted) {
      openCompleted = false;
      taskView.setFilters((f) => ({ ...f, status: 'done' }));
      useTaskView.setState((s) => ({ opened: { ...s.opened, filters: { ...s.opened.filters, status: 'done' } } }));
    }
    if (openFilters) {
      const f = openFilters;
      openFilters = null;
      taskView.setFilters((x) => ({ ...x, ...f }));
    }
    // (The URL's list-or-calendar is read when a view opens; later changes are followed below.)
  }, [wsId, base, target, navigate, pageParam]);
  // A link, back or forward changed ?show / ?mode: show it that way.
  useLayoutEffect(() => {
    if (urlSeen.current === urlShow) return;
    urlSeen.current = urlShow;
    taskView.followUrl(show, calMode);
  }, [urlShow, show, calMode]);
  // The toggle, the ribbon or G C changed it: write it into the URL (kept on reload, in links and in "reopen where you were").
  useEffect(
    () =>
      useTaskView.subscribe((s, prev) => {
        const next = showKey(s.presentation, s.calendarMode);
        if (next === showKey(prev.presentation, prev.calendarMode)) return;
        const p = paramsRef.current;
        if (showKey(presentationOf(p), calendarModeOf(p)) === next) return;
        urlSeen.current = next;
        setParams((q) => setPresentationParams(q, s.presentation, s.calendarMode), { replace: true });
      }),
    [setParams],
  );
  const presentation = useTaskView((s) => s.presentation);
  const m = useViewModel(base ?? 'all');
  const density = useDensity((s) => s.density);
  const isMobile = useIsMobile();
  // The old Completed view (and its deep links) is All tasks with Status Completed.
  if (viewParam === 'completed') return <CompletedRedirect />;
  // The old Calendar route (bookmarks, reminder emails, the desktop app's last view): My Tasks as a calendar.
  if (viewParam === 'calendar') return <CalendarRedirect />;
  if (!base || !VIEWS.some((v) => v.id === view)) return <Navigate to="../today" replace />;
  const calendar = presentation === 'calendar';
  return (
    <div className={`tasks-page task-views ${calendar ? 'is-calendar' : ''} ${density === 'compact' && !isMobile ? 'is-compact' : ''}`}>
      <div className="tasks-inner">
        <ViewHeader base={base} saved={target} wsId={wsId} m={m} />
        <FilterBar m={m} />
        {calendar ? <CalendarView m={m} /> : <ViewBody m={m} />}
      </div>
      {!calendar && <BulkBar />}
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
  const showChanged = useTaskView(presentationChanged);
  // A view whose picked workspaces were all deleted asks for new ones: saving stores the chips on screen.
  const chipsChanged = !!saved && (saved.scopeGone || chipsDiffer(saved.workspaces, chips));
  const modified = !!saved && (m.dirty || chipsChanged || showChanged);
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
        <PresentationToggle />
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
      {saved?.scopeGone && (
        <p className="view-scope-gone" role="status" data-testid="view-scope-gone">
          {t('tasks.views.scopeGone')}
        </p>
      )}
    </header>
  );
}

/** /tasks/calendar (old bookmarks, reminder emails, a remembered last view): the Tasks view shown as a calendar. */
function CalendarRedirect() {
  const { wsId } = useParams() as { wsId: string };
  const { search } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const to = fromOldCalendar(search);
    openFilters = to.filters;
    navigate(`/w/${wsId}/tasks/${to.base}${to.search}`, { replace: true });
  }, [wsId, search, navigate]);
  return null;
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
