// The list views (Today, Upcoming, My Tasks, All tasks, Team) as one body: the view's starting set, the filters,
// search, group and sort of ./taskViewState.ts on top, the Completed section, and the empty states
// (docs/design/tasks-page.md §4). Team is All tasks grouped by assignee, with each person's numbers in the header.
import { useDeferredValue, useMemo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useStore, useTasksLoaded, useTasks, ui } from '../../store.ts';
import { TaskGroups } from '../../components/TaskRow.tsx';
import { Button, Dropdown } from '../../components/ui.tsx';
import {
  NO_PICK,
  activeFilterKeys,
  applyFilters,
  groupBy,
  inBase,
  isMine,
  memberStats,
  ownRows,
  productivity,
  sortTasks,
  todayGroups,
  upcomingDays,
  upcomingGroups,
  UPCOMING_DAYS,
  type Filters,
  type Group,
  type PlaceContext,
} from '../../lib/taskViews.ts';
import { addDays, parseISODate, today } from '../../../shared/dates.ts';
import type { Task } from '../../../shared/types.ts';
import { Loading, useOpen } from './common.tsx';
import { CompletedList } from './CompletedView.tsx';
import { currentSetup, taskView, useTaskView } from './taskViewState.ts';
import { lockedMe, narrows, sameSetup, type BaseId } from './viewSetup.ts';
import { useUnified } from '../../store/unified.ts';
import { useMyWorkspaces } from './WorkspaceChips.tsx';
import { useFilterWords } from './FilterChips.tsx';
import { applyOrder } from './manualOrder.ts';
import { moveRows, useViewOrder } from './viewOrder.ts';
import { useScopeFacets, type ScopeFacets } from './scopeFacets.ts';
import { expandFilters } from './scope.ts';
import { collapseName } from '../../lib/collapsedGroups.ts';
import { useCanAddTasks } from './rights.ts';

/** The filters as they apply to a view: Today, Upcoming and My Tasks are mine by their base, so Assignee doesn't apply there. */
export const effectiveFilters = (base: BaseId, f: Filters): Filters => (lockedMe(base) ? { ...f, assignee: NO_PICK } : f);

/** The filters as they match across the shown workspaces: tag and Team picks match by name in each (§4). */
export const matchingFilters = (base: BaseId, f: Filters, facets: Pick<ScopeFacets, 'tags' | 'teams'>): Filters => expandFilters(effectiveFilters(base, f), facets.tags, facets.teams);

export interface ViewModel {
  base: BaseId;
  /** Open tasks shown. */
  list: Task[];
  /** Open tasks the view shows as it opens (the "of m"). */
  total: number;
  /** Filters or search narrow the view beyond how it opened. */
  narrowed: boolean;
  /** Anything differs from how it opened (filters, search, group, sort, Completed). */
  dirty: boolean;
  loaded: boolean;
}

/** The open view's tasks and counts. */
export function useViewModel(base: BaseId): ViewModel {
  const open = useOpen();
  const me = useStore((s) => s.user!.id);
  const facets = useScopeFacets();
  const { tree, teams } = facets;
  const loaded = useTasksLoaded();
  const state = useTaskView();
  // Filtering thousands of tasks shouldn't block typing in the search box.
  const filters = useDeferredValue(state.filters);
  const opened = state.opened;
  const baseList = useMemo(() => open.filter(inBase(base, me)), [open, base, me]);
  const list = useMemo(() => applyFilters(baseList, { ...matchingFilters(base, filters, facets), status: 'any' }, me, tree, teams), [baseList, base, filters, me, tree, teams, facets]);
  const total = useMemo(() => applyFilters(baseList, { ...matchingFilters(base, opened.filters, facets), status: 'any' }, me, tree, teams).length, [baseList, base, opened, me, tree, teams, facets]);
  const setup = currentSetup(state);
  return { base, list, total, narrowed: narrows(setup, opened), dirty: !sameSetup(setup, opened), loaded };
}

/** The groups a view shows: Today and Upcoming have their own date groups when grouped by due date. */
function useGroups(m: ViewModel): Group[] {
  const me = useStore((s) => s.user!.id);
  // Across workspaces: everyone in them (by user id), their Teams (grouped by name) and all their pages.
  const { tree, members, teams } = useScopeFacets();
  const sort = useTaskView((s) => s.sort);
  const group = useTaskView((s) => s.group);
  const tasks = useTasks();
  const place = usePlaceContext();
  const order = useViewOrder();
  return useMemo(() => {
    const sorted = (gs: Group[]) => (sort === 'due' ? gs : gs.map((g) => ({ ...g, tasks: sortTasks(g.tasks, sort) })));
    let groups: Group[];
    // Subtasks without a date sit under their parent (TaskRow), not in a row of their own.
    const rows = ownRows(m.list);
    if (group === 'due' && m.base === 'today') groups = sorted(todayGroups(rows, me));
    else if (group === 'due' && m.base === 'upcoming') groups = sorted(upcomingGroups(rows));
    else groups = groupBy(rows, group, sort, { members, tree, teams, place });
    if (group === 'assignee' || group === 'team') {
      // The old Team cards' numbers, in each group's header.
      const all = Object.values(tasks);
      groups = groups.map((g) => {
        const scoped = group === 'assignee' ? all : all.filter((t) => (g.teamIds ? !!t.teamId && g.teamIds.includes(t.teamId) : g.teamId ? t.teamId === g.teamId : !t.teamId));
        const ids = group === 'assignee' ? [g.assigneeId ?? null] : [...new Set(scoped.map((t) => t.assigneeId))];
        const s = ids.reduce(
          (acc, id) => {
            const x = memberStats(scoped, id);
            return { open: acc.open + x.open, overdue: acc.overdue + x.overdue, done: acc.done + x.doneThisWeek };
          },
          { open: 0, overdue: 0, done: 0 },
        );
        return { ...g, note: `${s.open} open${s.overdue ? ` · ${s.overdue} overdue` : ''} · ${s.done} done this week`, noteDanger: s.overdue > 0 };
      });
    }
    // Manual: the user's own order inside each group (./manualOrder.ts).
    if (sort === 'manual') groups = groups.map((g) => ({ ...g, tasks: applyOrder(g.tasks, order) }));
    return groups;
  }, [m.list, m.base, group, sort, me, members, tree, teams, tasks, place, order]);
}

/** The finished tasks that belong to a view (its Completed section, or Status: Completed). */
function useDoneFilter(base: BaseId): (list: Task[]) => Task[] {
  const me = useStore((s) => s.user!.id);
  const facets = useScopeFacets();
  const { tree, teams } = facets;
  const filters = useDeferredValue(useTaskView((s) => s.filters));
  return useMemo(() => {
    const t = today();
    const fits =
      base === 'today'
        ? (x: Task) => isMine(x, me) && !!x.completedAt && today(new Date(x.completedAt)) === t
        : base === 'upcoming'
          ? (x: Task) => isMine(x, me) && !!x.dueDate && x.dueDate > t && x.dueDate <= upcomingDays(t).at(-1)!
          : base === 'my'
            ? (x: Task) => isMine(x, me)
            : () => true;
    const f = { ...matchingFilters(base, filters, facets), status: 'any' as const };
    return (list: Task[]) => applyFilters(list.filter(fits), f, me, tree, teams);
  }, [base, filters, me, tree, teams, facets]);
}

export function ViewBody({ m }: { m: ViewModel }) {
  const groups = useGroups(m);
  const group = useTaskView((s) => s.group);
  const savedId = useTaskView((s) => s.savedId);
  const status = useTaskView((s) => s.filters.status);
  const showCompleted = useTaskView((s) => s.showCompleted);
  const doneFilter = useDoneFilter(m.base);
  if (!m.loaded) return <Loading />;
  // Status: Completed lists only finished tasks, by completion day.
  if (status === 'done') return <CompletedList filter={doneFilter} filtering={m.narrowed} />;
  const empty = !m.list.length;
  return (
    <>
      {!empty && m.base === 'upcoming' && group === 'due' && <WeekStrip list={m.list} />}
      {empty ? (
        <EmptyView m={m} />
      ) : (
        <TaskGroups
          groups={groups}
          emptyText=""
          addable={m.base !== 'all' && m.base !== 'team' && group !== 'place'}
          hideEmptyGroups
          selectable
          // Rows are dragged up and down by their grip: the view's sort becomes Manual (./viewOrder.ts).
          onReorder={(before, after) => void moveRows(groups.flatMap((g) => g.tasks.map((t) => t.id)), before, after)}
          collapseKey={collapseName({ savedId, base: m.base }, group)}
        />
      )}
      {(showCompleted || status === 'any') && <CompletedList filter={doneFilter} filtering={m.narrowed} heading="Completed" collapsible={status !== 'any'} />}
    </>
  );
}

/** The workspaces, notebooks, sections and pages My Tasks groups by: every workspace's (/tree), else this one's. */
function usePlaceContext(): PlaceContext {
  const workspaces = useMyWorkspaces();
  const utree = useUnified((s) => s.tree);
  const tree = useStore((s) => s.tree);
  return useMemo(() => {
    const notebooks = [...(utree?.workspaces.flatMap((w) => w.notebooks) ?? []), ...tree.notebooks];
    return {
      workspaces,
      notebooks: notebooks.map((n) => ({ id: n.id, name: n.name })),
      sections: [...(utree?.sections ?? []), ...tree.sections],
      pages: [...(utree?.pages ?? []), ...tree.pages],
    };
  }, [workspaces, utree, tree]);
}

/** Upcoming's strip: the next 14 days with a count under each; a click scrolls to that day. */
function WeekStrip({ list }: { list: Task[] }) {
  const t = today();
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const x of ownRows(list)) if (x.dueDate) m.set(x.dueDate, (m.get(x.dueDate) ?? 0) + 1);
    return m;
  }, [list]);
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
  return (
    <div className="week-strip" role="list" aria-label={`Tasks per day, the next ${UPCOMING_DAYS} days`} data-testid="week-strip">
      {upcomingDays(t).map((d) => {
        const n = counts.get(d) ?? 0;
        const date = parseISODate(d);
        return (
          <button
            key={d}
            type="button"
            role="listitem"
            className={`week-day ${n ? 'has-tasks' : ''} ${date.getDay() === 0 || date.getDay() === 6 ? 'is-weekend' : ''}`}
            disabled={!n}
            title={`${n} task${n === 1 ? '' : 's'}`}
            data-day={d}
            onClick={() => document.querySelector(`.task-group[data-group="${d}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' })}
          >
            <span className="week-day-name">{dayName.format(date)}</span>
            <span className="week-day-num">{date.getDate()}</span>
            <span className="week-day-count">{n || ''}</span>
          </button>
        );
      })}
    </div>
  );
}

/** One style for every empty view: emoji, a bold line, one muted sentence, at most one button. */
function Empty({ emoji, title, text, action }: { emoji?: string; title: string; text?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty-state" data-testid="tasks-empty">
      {emoji && <div className="empty-emoji">{emoji}</div>}
      <strong>{title}</strong>
      {text && <p className="muted">{text}</p>}
      {action}
    </div>
  );
}

function EmptyView({ m }: { m: ViewModel }) {
  const wsId = useStore((s) => s.wsId);
  // New tasks can go to any shown workspace the user may add to (quick-add asks which when there are several).
  const canEdit = useCanAddTasks();
  const filters = useTaskView((s) => s.filters);
  const words = useFilterWords(effectiveFilters(m.base, filters));
  const chips = useUnified((s) => s.taskWorkspaceFilter);
  const workspaces = useMyWorkspaces();
  const open = useOpen();
  const newTask = canEdit ? (
    <Button variant="secondary" onClick={() => ui.openQuickAdd({})}>
      New task
    </Button>
  ) : undefined;
  if (m.narrowed && m.total > 0) {
    const hidden = m.total;
    const what = words.length ? `${words[0]}${words.length > 1 ? ` and ${words.length - 1} more filter${words.length > 2 ? 's' : ''}` : ''}` : filters.q.trim() ? `Searching “${filters.q.trim()}”` : 'These filters';
    return (
      <Empty
        title="No tasks match"
        text={`${what} ${words.length === 1 || (!words.length && filters.q.trim()) ? 'hides' : 'hide'} ${hidden} task${hidden === 1 ? '' : 's'}.`}
        action={
          <Button variant="secondary" onClick={taskView.reset}>
            Reset
          </Button>
        }
      />
    );
  }
  if (m.narrowed) return <Empty title="No tasks match" action={<Button variant="secondary" onClick={taskView.reset}>Reset</Button>} />;
  // The workspace chips leave everything out.
  if (chips.length && open.length === 0 && workspaces.length > 1) {
    const names = workspaces.filter((w) => chips.includes(w.id)).map((w) => w.name);
    return <Empty title={`Nothing in ${names.join(', ') || 'these workspaces'}`} text="Tasks in your other workspaces are hidden." />;
  }
  switch (m.base) {
    case 'today':
      return (
        <Empty
          emoji="☀️"
          title="All clear for today"
          text="Nothing due today or overdue."
          action={
            <Link className="btn btn-secondary" to={`/w/${wsId}/tasks/upcoming`}>
              Plan ahead in Upcoming
            </Link>
          }
        />
      );
    case 'upcoming':
      return <Empty emoji="📅" title="Nothing scheduled" text="Your tasks due from tomorrow through the next two weeks show here." action={newTask} />;
    case 'my':
      return <Empty emoji="📥" title="Nothing assigned to you" action={newTask} />;
    default:
      return <Empty emoji="✅" title="No tasks yet" text="Add one here, or type [] on any page." action={newTask} />;
  }
}

/** Today's progress in one line beside the title; a click opens the last 7 days. */
export function ProductivityLine() {
  const tasks = useTasks();
  const me = useStore((s) => s.user!.id);
  const p = useMemo(() => productivity(Object.values(tasks), me), [tasks, me]);
  return (
    <Dropdown
      buttonClass="prod-line"
      title="Your progress: the last 7 days"
      nameFromContent
      placement="bottom-end"
      trigger={
        <>
          <span>
            <b>{p.doneToday}</b> done
          </span>
          <span>
            <b>{p.left}</b> left
          </span>
          {p.streak > 0 && (
            <span title="Days in a row with at least one completed task">
              🔥 <b>{p.streak}</b> day{p.streak === 1 ? '' : 's'}
            </span>
          )}
        </>
      }
    >
      <ProductivityChart />
    </Dropdown>
  );
}

/** Done today, what's left, completion streak and the last 7 days (the popover of ProductivityLine). */
function ProductivityChart() {
  const tasks = useTasks();
  const me = useStore((s) => s.user!.id);
  const p = useMemo(() => productivity(Object.values(tasks), me), [tasks, me]);
  const total = p.doneToday + p.left;
  const max = Math.max(1, ...p.week);
  const dayName = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
  const t = today();
  return (
    <div className="prod-strip" aria-label="Your progress">
      <div className="prod-stat">
        <b>{p.doneToday}</b>
        <span>done today</span>
      </div>
      <div className="prod-stat">
        <b>{p.left}</b>
        <span>left</span>
      </div>
      <div className="prod-stat" title="Days in a row with at least one completed task">
        <b>
          {p.streak}
          {p.streak >= 30 ? '+' : ''}
        </b>
        <span>day streak{p.streak >= 3 ? ' 🔥' : ''}</span>
      </div>
      <div className="prod-week" aria-label="Completed per day, last 7 days">
        {p.week.map((n, i) => {
          const d = addDays(t, i - 6);
          return (
            <div key={d} className="prod-day" title={`${n} completed`}>
              <div className="prod-bar">
                <div style={{ height: `${(n / max) * 100}%` }} className={d === t ? 'is-today' : ''} />
              </div>
              <span>{dayName.format(parseISODate(d))}</span>
            </div>
          );
        })}
      </div>
      {total > 0 && (
        <div className="progress prod-progress" title={`${p.doneToday} of ${total} for today`}>
          <div style={{ width: `${(p.doneToday / total) * 100}%` }} />
        </div>
      )}
    </div>
  );
}

/** Active filter kinds for a view (its locked Me isn't one). */
export const viewFilterCount = (base: BaseId, f: Filters) => activeFilterKeys(effectiveFilters(base, f)).length;
