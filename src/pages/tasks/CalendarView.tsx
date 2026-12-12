// The Tasks view shown as a calendar (docs/rewrite/tasks-workspaces-calendar.md §4 Calendar, §5): the same tasks as
// the list (the view's base, the workspace filter, every filter and search), dated ones on a month or week grid and
// the undated open ones in the "No date" tray. Drag a task onto another day to reschedule it, or from the tray to
// schedule it; each task follows its own workspace's edit rule. Phones show a week at a time.
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { ui, updateTask, useStore, useTasks } from '../../store.ts';
import { applyFilters, inBase, sortTasks } from '../../lib/taskViews.ts';
import { useIsMobile } from '../../components/ui.tsx';
import { addDays, parseISODate, toISODate, today } from '../../../shared/dates.ts';
import type { Task } from '../../../shared/types.ts';
import { formatTime } from '../../lib/format.ts';
import { taskView, useTaskView } from './taskViewState.ts';
import { matchingFilters, type ViewModel } from './ListViews.tsx';
import { useScopeFacets } from './scopeFacets.ts';
import { canEditTask, reportSkipped, useCanAddTasks } from './rights.ts';
import { t } from '../../i18n/index.ts';

export type Mode = 'month' | 'week';
const DRAG_TYPE = 'application/x-task';

/** Monday on or before `d`. */
export function weekStart(d: string): string {
  return addDays(d, -((parseISODate(d).getDay() + 6) % 7));
}

/** The 42 days (6 weeks, Monday first) shown for the month containing `d`. */
export function monthGrid(d: string): string[] {
  const first = d.slice(0, 8) + '01';
  const start = weekStart(first);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

/** The date the calendar shows (?d=, default today); the Tasks panel's mini month sets it. */
export const calendarDate = (params: URLSearchParams) => {
  const d = params.get('d');
  return d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : today();
};

/** The date one month or week before (n = -1) or after (n = 1) `cursor`. */
export function stepCalendar(cursor: string, mode: Mode, n: number): string {
  if (mode === 'week') return addDays(cursor, 7 * n);
  const d = parseISODate(cursor);
  return toISODate(new Date(d.getFullYear(), d.getMonth() + n, 1));
}

/** Show `d` (today drops the param). Shared by the page, the ribbon and the mini month. */
export const setCalendarDate = (p: URLSearchParams, d: string) => {
  if (d === today()) p.delete('d');
  else p.set('d', d);
  return p;
};

export function CalendarView({ m }: { m: ViewModel }) {
  const tasks = useTasks();
  const me = useStore((s) => s.user!.id);
  const facets = useScopeFacets();
  const canAdd = useCanAddTasks();
  // Desktop and tablet: Today, ◀ ▶ and Week / Month are in the ribbon (src/components/shell/SectionRibbons.tsx).
  const isMobile = useIsMobile();
  const [params, setParams] = useSearchParams();
  const chosenMode = useTaskView((s) => s.calendarMode);
  // Phones show one week at a time.
  const mode: Mode = isMobile ? 'week' : chosenMode;
  const status = useTaskView((s) => s.filters.status);
  const filters = useTaskView((s) => s.filters);
  const showCompleted = useTaskView((s) => s.showCompleted);
  const cursor = calendarDate(params);
  const setCursor = (d: string) => setParams((p) => setCalendarDate(p, d), { replace: true });
  const [dropDay, setDropDay] = useState<string | null>(null);
  const now = today();

  // Finished tasks of the same set, when Status or the Completed toggle asks for them.
  const done = useMemo(() => {
    if (status === 'open' && !showCompleted) return [];
    const f = { ...matchingFilters(m.base, filters, facets), status: 'any' as const };
    return applyFilters(Object.values(tasks).filter((x) => x.status === 'done').filter(inBase(m.base, me)), f, me, facets.tree, facets.teams);
  }, [status, showCompleted, tasks, m.base, me, filters, facets]);
  const byDay = useMemo(() => {
    const open = status === 'done' ? [] : m.list.filter((x) => x.status === 'open' || status === 'any' || showCompleted);
    const list = [...open, ...done.filter((x) => !open.some((o) => o.id === x.id))].filter((x) => x.dueDate);
    const map = new Map<string, Task[]>();
    for (const x of sortTasks(list)) map.set(x.dueDate!, [...(map.get(x.dueDate!) ?? []), x]);
    return map;
  }, [m.list, done, status, showCompleted]);
  const undated = useMemo(() => (status === 'done' ? [] : sortTasks(m.list.filter((x) => !x.dueDate && x.status === 'open'), 'priority')), [m.list, status]);

  const days = mode === 'month' ? monthGrid(cursor) : Array.from({ length: 7 }, (_, i) => addDays(weekStart(cursor), i));
  const month = parseISODate(cursor).getMonth();
  const step = (n: number) => setCursor(stepCalendar(cursor, mode, n));
  const title =
    mode === 'month'
      ? new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(parseISODate(cursor))
      : weekTitle(days[0], days[6]);
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(undefined, { weekday: 'short' }).format(new Date(2024, 0, 1 + i)));
  const unit = mode === 'week' ? t('tasks.calendar.week').toLowerCase() : t('tasks.calendar.month').toLowerCase();

  const drop = (e: React.DragEvent, day: string | null) => {
    e.preventDefault();
    setDropDay(null);
    const id = e.dataTransfer.getData(DRAG_TYPE);
    const task = id ? tasks[id] : undefined;
    if (!task || task.dueDate === day) return;
    // Each task follows its own workspace's rule (a viewer's tasks don't move).
    if (!canEditTask(task)) return reportSkipped(1);
    void updateTask(id, day ? { dueDate: day } : { dueDate: null, dueTime: null });
  };
  const dropTarget = (day: string | null) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropDay(day ?? 'none');
    },
    onDragLeave: () => setDropDay((x) => (x === (day ?? 'none') ? null : x)),
    onDrop: (e: React.DragEvent) => drop(e, day),
  });

  const chip = (x: Task, full = false) => {
    const editable = canEditTask(x);
    return (
      <div
        key={x.id}
        className={`cal-task p${x.priority} ${x.status === 'done' ? 'is-done' : ''} ${x.dueDate && x.dueDate < now && x.status === 'open' ? 'is-overdue' : ''} ${full ? 'is-full' : ''}`}
        draggable={editable}
        data-task-id={x.id}
        onDragStart={(e) => {
          e.dataTransfer.setData(DRAG_TYPE, x.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onClick={() => ui.openTask(x.id)}
        onKeyDown={(e) => e.key === 'Enter' && ui.openTask(x.id)}
        role="button"
        tabIndex={0}
        title={x.title}
      >
        {x.dueTime && <span className="cal-time">{formatTime(x.dueTime)}</span>}
        {x.title || t('tasks.calendar.untitled')}
      </div>
    );
  };

  const limit = mode === 'month' ? 4 : Infinity;
  return (
    <div className={`calendar cal-${mode}`} data-testid="tasks-calendar">
      <header className="cal-head">
        <h2 className="cal-title">{title}</h2>
        {isMobile && (
          <div className="row gap-6">
            <button className="btn btn-secondary btn-sm" onClick={() => setCursor(today())}>
              {t('tasks.calendar.today')}
            </button>
            <button className="btn-ghost icon-btn" aria-label={t('tasks.calendar.previous', { unit })} onClick={() => step(-1)}>
              <ChevronLeft size={18} />
            </button>
            <button className="btn-ghost icon-btn" aria-label={t('tasks.calendar.next', { unit })} onClick={() => step(1)}>
              <ChevronRight size={18} />
            </button>
          </div>
        )}
      </header>
      <div className="cal-body">
        <div className="cal-main">
          <div className="cal-grid cal-weekdays">
            {weekdays.map((w, i) => (
              <div key={w}>
                {w}
                {mode === 'week' && <span className={`cal-wdate ${days[i] === now ? 'is-today' : ''}`}>{parseISODate(days[i]).getDate()}</span>}
              </div>
            ))}
          </div>
          <div className="cal-grid cal-days">
            {days.map((d) => {
              const items = byDay.get(d) ?? [];
              const out = mode === 'month' && parseISODate(d).getMonth() !== month;
              return (
                <div
                  key={d}
                  className={`cal-day ${out ? 'is-out' : ''} ${d === now ? 'is-today' : ''} ${d < now ? 'is-past' : ''} ${dropDay === d ? 'is-drop' : ''}`}
                  {...dropTarget(d)}
                  onDoubleClick={(e) => canAdd && e.target === e.currentTarget && ui.openQuickAdd({ dueDate: d })}
                  // Touch screens have no double-click: a tap on a day (not on a task) adds one there.
                  onClick={(e) => {
                    if (isTouch() && canAdd && e.target === e.currentTarget) ui.openQuickAdd({ dueDate: d });
                  }}
                  data-date={d}
                >
                  <div className="cal-date">
                    <span>{mode === 'month' ? parseISODate(d).getDate() : <span className="cal-mobile-label">{weekdayLabel(d)}</span>}</span>
                    {canAdd && (
                      <button className="btn-ghost icon-btn sm cal-add" title={t('tasks.calendar.addTask')} onClick={() => ui.openQuickAdd({ dueDate: d })}>
                        <Plus size={13} />
                      </button>
                    )}
                  </div>
                  <div className="cal-items">
                    {items.slice(0, limit).map((x) => chip(x, mode === 'week'))}
                    {items.length > limit && (
                      <button
                        className="cal-more muted small"
                        onClick={() => {
                          setCursor(d);
                          taskView.setCalendarMode('week');
                        }}
                      >
                        {t('tasks.calendar.more', { count: items.length - limit })}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        {status !== 'done' && (
          <aside className={`cal-tray ${dropDay === 'none' ? 'is-drop' : ''}`} {...dropTarget(null)} aria-label={t('tasks.calendar.trayLabel')}>
            <h3 className="group-title">
              {t('tasks.calendar.undated')} <span className="group-count">{undated.length || ''}</span>
            </h3>
            <div className="cal-items">{undated.map((x) => chip(x, true))}</div>
            {!undated.length && <p className="muted small">{t('tasks.calendar.dropHint')}</p>}
          </aside>
        )}
      </div>
      <p className="muted small pad cal-hint-pointer">{t('tasks.calendar.hintPointer')}</p>
      <p className="muted small pad cal-hint-touch">{t('tasks.calendar.hintTouch')}</p>
    </div>
  );
}

const isTouch = () => window.matchMedia('(hover: none), (max-width: 760px)').matches;

function weekTitle(a: string, b: string) {
  const da = parseISODate(a);
  const db = parseISODate(b);
  const md = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
  const y = new Intl.DateTimeFormat(undefined, { year: 'numeric' });
  return `${md.format(da)} – ${md.format(db)}, ${y.format(db)}`;
}

function weekdayLabel(d: string) {
  return new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric' }).format(parseISODate(d));
}
