// How the task views are filtered, sorted and grouped. Shared by the views (in-page controls on
// phones) and the ribbon (desktop and tablet), so both always show the same state.
// All Tasks: filters + sort + group (saved views store these). My Tasks: its grouping.
// Upcoming: mine or everyone. Reset when the workspace changes (filters name its teams and tags).
import { create } from 'zustand';
import { DEFAULT_FILTERS, type Filters, type GroupKey, type SortKey } from '../../lib/taskViews.ts';
import { setTaskWorkspaceFilter, useUnified } from '../../store/unified.ts';

export type MyGroup = 'due' | 'note' | 'priority';

interface TaskViewState {
  wsId: string | null;
  filters: Filters;
  sort: SortKey;
  group: GroupKey;
  myGroup: MyGroup;
  upcomingScope: 'mine' | 'all';
  /** A saved view's filters are on (apply); cleared by leaveSavedView. */
  savedActive: boolean;
  /** The user's own workspace chips from before a saved view set them (restored when it is left); null: untouched. */
  prevWorkspaces: string[] | null;
}

const initial = (wsId: string | null): TaskViewState => ({
  wsId,
  filters: DEFAULT_FILTERS,
  sort: 'due',
  group: 'none',
  myGroup: 'due',
  upcomingScope: 'mine',
  savedActive: false,
  prevWorkspaces: null,
});

export const useTaskView = create<TaskViewState>(() => initial(null));

export const taskView = {
  /** Start fresh for another workspace (no-op for the same one). */
  forWorkspace(wsId: string) {
    if (useTaskView.getState().wsId !== wsId) useTaskView.setState(initial(wsId));
  },
  setFilters: (f: Filters | ((f: Filters) => Filters)) => useTaskView.setState((s) => ({ filters: typeof f === 'function' ? f(s.filters) : f })),
  setSort: (sort: SortKey) => useTaskView.setState({ sort }),
  setGroup: (group: GroupKey) => useTaskView.setState({ group }),
  setMyGroup: (myGroup: MyGroup) => useTaskView.setState({ myGroup }),
  setUpcomingScope: (upcomingScope: 'mine' | 'all') => useTaskView.setState({ upcomingScope }),
  /** Open a saved view: its filters, sort and group, and (unified workspaces) the workspace chips saved with it. */
  apply: (v: { filters: Filters; sort: SortKey; group: GroupKey; workspaces?: string[] }) => {
    const s = useTaskView.getState();
    // Remember the user's own chips once, so leaving the view puts them back.
    const prevWorkspaces = v.workspaces ? (s.prevWorkspaces ?? useUnified.getState().taskWorkspaceFilter) : s.prevWorkspaces;
    useTaskView.setState({ filters: v.filters, sort: v.sort, group: v.group, savedActive: true, prevWorkspaces });
    if (v.workspaces) setTaskWorkspaceFilter(v.workspaces);
  },
  /** A clean slate for All Tasks (keeps the other views' settings). Chips a saved view set go back to the user's. */
  reset: () => {
    restoreChips();
    useTaskView.setState({ filters: DEFAULT_FILTERS, sort: 'due', group: 'none', savedActive: false });
  },
  /** Leaving a saved view: its filters, sort and group are cleared and the user's workspace chips come back. */
  leaveSavedView: () => taskView.reset(),
};

function restoreChips() {
  const prev = useTaskView.getState().prevWorkspaces;
  if (prev) setTaskWorkspaceFilter(prev);
  useTaskView.setState({ prevWorkspaces: null });
}
