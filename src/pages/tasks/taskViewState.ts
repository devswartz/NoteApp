// The task view that is open and how it is filtered, sorted and grouped. Shared by the page (filter bar, header),
// the ribbon (desktop and tablet) and the phone's top bar, so all of them always show the same state.
// Each view opens clean: a built-in view with its defaults (./viewSetup.ts), a saved view with what it stores.
// Leaving a view drops its ad-hoc filters; the workspace chips are the user's scope and stay (a saved view that set
// them puts the user's own back when it is left). Reset when the workspace changes (filters name its teams and tags).
import { create } from 'zustand';
import type { Filters, GroupKey, SortKey } from '../../lib/taskViews.ts';
import { setTaskWorkspaceFilter, useUnified } from '../../store/unified.ts';
import { platform } from '../../platform/index.ts';
import { viewDefaults, type BaseId, type ViewSetup } from './viewSetup.ts';
import { manualOrder, orderKey } from './manualOrder.ts';
import type { CalendarMode, Presentation } from './savedViewTypes.ts';

/** How a built-in view opens: its defaults, sorted Manual once the user ordered it by hand (./manualOrder.ts). */
function builtIn(wsId: string | null, base: BaseId): ViewSetup {
  const d = viewDefaults(base);
  return wsId && manualOrder.isOn(orderKey(wsId, base, null)) ? { ...d, sort: 'manual' } : d;
}

interface TaskViewState extends ViewSetup {
  wsId: string | null;
  /** The open view's starting set. */
  base: BaseId;
  /** The saved view that is open (null: a built-in view). */
  savedId: string | null;
  /** How the open view opened: what Reset returns to, and what "modified" compares with. */
  opened: ViewSetup;
  /** The open saved view's remembered workspace chips (Reset puts them back); undefined: it follows the chips. */
  savedWorkspaces?: string[];
  /** The user's own workspace chips from before a saved view set them (restored when it is left); null: untouched. */
  prevWorkspaces: string[] | null;
  /** List or calendar, and the calendar's week or month (the URL's ?show and ?mode; TasksView keeps them in step). */
  presentation: Presentation;
  calendarMode: CalendarMode;
  /** How the open view opened as: a saved view's own (Reset puts it back; "modified" compares with it). */
  openedPresentation: { presentation: Presentation; calendarMode: CalendarMode };
}

const initial = (wsId: string | null): TaskViewState => {
  const d = viewDefaults('today');
  return { wsId, base: 'today', savedId: null, opened: d, ...d, prevWorkspaces: null, presentation: 'list', calendarMode: 'month', openedPresentation: { presentation: 'list', calendarMode: 'month' } };
};

export const useTaskView = create<TaskViewState>(() => initial(null));

/** The setup on screen right now. */
export const currentSetup = (s: ViewSetup = useTaskView.getState()): ViewSetup => ({ filters: s.filters, sort: s.sort, group: s.group, showCompleted: s.showCompleted });

function restoreChips() {
  const prev = useTaskView.getState().prevWorkspaces;
  if (prev) setTaskWorkspaceFilter(prev);
  useTaskView.setState({ prevWorkspaces: null });
}

export const taskView = {
  /** Start fresh for another workspace (no-op for the same one). */
  forWorkspace(wsId: string) {
    if (useTaskView.getState().wsId !== wsId) useTaskView.setState(initial(wsId));
  },
  /**
   * Open a view: a built-in one clean, or a saved one as stored (with its workspace chips, when it remembers them, and
   * list or calendar). `show`: what the link asks for (a built-in view keeps it; a saved one opens as it was saved).
   */
  open(base: BaseId, saved?: { id: string; setup: ViewSetup; workspaces?: string[]; presentation?: Presentation; calendarMode?: CalendarMode | null }, show?: { presentation: Presentation; calendarMode: CalendarMode }) {
    const setup = saved?.setup ?? builtIn(useTaskView.getState().wsId, base);
    const cur = useTaskView.getState();
    const pres = saved
      ? { presentation: saved.presentation ?? 'list', calendarMode: saved.calendarMode ?? 'month' }
      : (show ?? { presentation: cur.presentation, calendarMode: cur.calendarMode });
    if (saved?.workspaces) {
      const s = useTaskView.getState();
      // Remember the user's own chips once, so leaving the view puts them back.
      useTaskView.setState({ prevWorkspaces: s.prevWorkspaces ?? useUnified.getState().taskWorkspaceFilter });
      setTaskWorkspaceFilter(saved.workspaces);
    } else restoreChips();
    useTaskView.setState({ base, savedId: saved?.id ?? null, opened: setup, ...setup, savedWorkspaces: saved?.workspaces, ...pres, openedPresentation: pres });
  },
  /** List or calendar (the header's toggle, G C). On a saved view a change marks it modified, like a filter. */
  setPresentation(presentation: Presentation) {
    useTaskView.setState((s) => (s.savedId ? { presentation } : { presentation, openedPresentation: { presentation, calendarMode: s.calendarMode } }));
  },
  togglePresentation() {
    taskView.setPresentation(useTaskView.getState().presentation === 'calendar' ? 'list' : 'calendar');
  },
  setCalendarMode(calendarMode: CalendarMode) {
    useTaskView.setState((s) => (s.savedId ? { calendarMode } : { calendarMode, openedPresentation: { presentation: s.presentation, calendarMode } }));
  },
  /** The URL said list or calendar (a link, back/forward): follow it without marking anything modified. */
  followUrl(presentation: Presentation, calendarMode: CalendarMode) {
    const s = useTaskView.getState();
    if (s.presentation === presentation && s.calendarMode === calendarMode) return;
    useTaskView.setState(s.savedId ? { presentation, calendarMode } : { presentation, calendarMode, openedPresentation: { presentation, calendarMode } });
  },
  setFilters: (f: Filters | ((f: Filters) => Filters)) => useTaskView.setState((s) => ({ filters: typeof f === 'function' ? f(s.filters) : f })),
  setQuery: (q: string) => useTaskView.setState((s) => ({ filters: { ...s.filters, q } })),
  setSort(sort: SortKey) {
    const s = useTaskView.getState();
    // A built-in view keeps Manual (it opens sorted Manual) until another sort is picked; its order stays either way.
    if (!s.savedId && s.wsId) {
      manualOrder.setOn(orderKey(s.wsId, s.base, null), sort === 'manual');
      if (sort === 'manual') useTaskView.setState({ opened: { ...s.opened, sort } });
      else if (s.opened.sort === 'manual') useTaskView.setState({ opened: { ...s.opened, sort: viewDefaults(s.base).sort } });
    }
    useTaskView.setState({ sort });
  },
  setGroup: (group: GroupKey) => useTaskView.setState({ group }),
  setShowCompleted: (showCompleted: boolean) => useTaskView.setState({ showCompleted }),
  /** The Me toggle: "Assignee: me" on or off (other people picked in the Assignee filter are dropped with it). */
  toggleMe() {
    useTaskView.setState((s) => {
      const on = !s.filters.assignee.not && s.filters.assignee.values.includes('me');
      return { filters: { ...s.filters, assignee: on ? { values: [], not: false } : { values: ['me'], not: false } } };
    });
  },
  /** Back to how the view opened: its filters, search, group, sort and Completed; a saved view's own chips and list or calendar too. */
  reset() {
    const s = useTaskView.getState();
    if (s.savedWorkspaces) setTaskWorkspaceFilter(s.savedWorkspaces);
    useTaskView.setState({ ...s.opened, ...(s.savedId ? s.openedPresentation : {}) });
  },
  /** The open saved view was saved (or saved as a new view): the current setup is now what it opens with. */
  saved(id: string, workspaces?: string[]) {
    useTaskView.setState((s) => ({ savedId: id, opened: currentSetup(s), savedWorkspaces: workspaces, openedPresentation: { presentation: s.presentation, calendarMode: s.calendarMode } }));
  },
};

/** A saved view is open and shows as something other than it was saved as (list or calendar, week or month). */
export const presentationChanged = (s: TaskViewState): boolean =>
  !!s.savedId && (s.presentation !== s.openedPresentation.presentation || (s.presentation === 'calendar' && s.calendarMode !== s.openedPresentation.calendarMode));

/** "Me" is on: Assignee is exactly "me". */
export const meOn = (f: Filters) => !f.assignee.not && f.assignee.values.length === 1 && f.assignee.values[0] === 'me';

// ───────────── Density (per device) ─────────────

export type Density = 'comfortable' | 'compact';
const DENSITY_KEY = 'noteapp.tasks.density';

export const useDensity = create<{ density: Density }>(() => ({ density: 'comfortable' }));
let densityLoaded = false;
/** Read the remembered density once the platform's storage is ready. */
export function loadDensity() {
  if (densityLoaded) return;
  densityLoaded = true;
  try {
    if (platform.kv.get(DENSITY_KEY) === 'compact') useDensity.setState({ density: 'compact' });
  } catch {
    /* storage not ready: comfortable */
  }
}
export function setDensity(density: Density) {
  useDensity.setState({ density });
  try {
    platform.kv.set(DENSITY_KEY, density);
  } catch {
    /* not remembered */
  }
}

/**
 * Subtasks listed under their parent row (task-model §2): collapsed by default ("▸ 3 subtasks"); a parent's toggle
 * opens its own, View ▸ Subtasks opens them all. For this session only.
 */
export const useSubtaskFold = create<{ flipped: Set<string>; all: boolean }>(() => ({ flipped: new Set(), all: false }));
/** Is this parent's list of subtasks open? (a hook) */
export const useSubtasksOpen = (id: string) => useSubtaskFold((s) => s.all !== s.flipped.has(id));
export const subtaskFold = {
  toggle(id: string) {
    useSubtaskFold.setState((s) => {
      const flipped = new Set(s.flipped);
      if (flipped.has(id)) flipped.delete(id);
      else flipped.add(id);
      return { flipped };
    });
  },
  /** Show this parent's subtasks (a task just went under it: it stays in sight). */
  open(id: string) {
    useSubtaskFold.setState((s) => {
      if (s.all !== s.flipped.has(id)) return s;
      const flipped = new Set(s.flipped);
      if (s.all) flipped.delete(id);
      else flipped.add(id);
      return { flipped };
    });
  },
  setAll(all: boolean) {
    useSubtaskFold.setState({ all, flipped: new Set() });
  },
};
