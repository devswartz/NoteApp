// Finished work for a task view: its Completed section (the Completed toggle; collapsed, "Completed · 23") or, with
// the "Status: Completed" filter, the whole list. Newest completion first, grouped by day, with paging. Each view
// passes the filter that scopes it (ListViews.tsx).
import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { useStore, useTasks, useUnified } from '../../store.ts';
import { get, unifiedApi } from '../../api.ts';
import { RowList } from '../../components/TaskRow.tsx';
import { addDays, toISODate, today } from '../../../shared/dates.ts';
import type { Task } from '../../../shared/types.ts';
import { longDate } from '../../lib/format.ts';
import { Loading } from './common.tsx';
import { byCompletion } from '../../lib/taskViews.ts';

export function CompletedList({ filter, filtering, heading, collapsible }: { filter: (list: Task[]) => Task[]; filtering: boolean; heading?: string; collapsible?: boolean }) {
  const [open, setOpen] = useState(!collapsible);
  const wsId = useStore((s) => s.wsId);
  const live = useTasks();
  // Unified workspaces: finished tasks across the workspaces the chips show.
  const unified = useUnified((s) => s.unified === true);
  const wsFilter = useUnified((s) => s.taskWorkspaceFilter);
  const fetchPage = (before?: string) =>
    unified
      ? unifiedApi.completedTasks({ workspaceIds: wsFilter.length ? wsFilter : null, before: before ?? null, limit: 100 })
      : get<Task[]>(`/workspaces/${wsId}/tasks/completed${before ? `?before=${encodeURIComponent(before)}` : ''}`);
  const [items, setItems] = useState<Task[] | null>(null);
  const [more, setMore] = useState(true);
  useEffect(() => {
    setItems(null);
    let stale = false;
    fetchPage().then((r) => {
      if (stale) return;
      setItems(r);
      setMore(r.length === 100);
    });
    return () => {
      stale = true;
    };
  }, [wsId, unified, wsFilter]); // eslint-disable-line react-hooks/exhaustive-deps
  // Merge with live store so un-completing / new completions reflect instantly.
  const merged = useMemo(() => {
    if (!items) return null;
    const map = new Map(items.map((t) => [t.id, live[t.id] ?? t]));
    for (const t of Object.values(live)) if (t.status === 'done') map.set(t.id, t);
    return filter([...map.values()].filter((t) => t.status === 'done' && t.completedAt)).sort(byCompletion);
  }, [items, live, filter]);
  if (!merged) return collapsible ? null : <Loading />;
  const groups = new Map<string, Task[]>();
  for (const t of merged) {
    const d = toISODate(new Date(t.completedAt!));
    groups.set(d, [...(groups.get(d) ?? []), t]);
  }
  return (
    <div className="completed-list" data-testid="completed-list">
      {heading && collapsible ? (
        <h2 className="completed-heading">
          <button type="button" className="completed-toggle" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            {heading}
            <span className="group-count">· {merged.length}{more ? '+' : ''}</span>
          </button>
        </h2>
      ) : (
        heading && merged.length > 0 && <h2 className="completed-heading">{heading}</h2>
      )}
      {open && [...groups.entries()].map(([d, list]) => (
        <section key={d} className="task-group">
          <h3 className="group-title">{d === today() ? 'Today' : d === addDays(today(), -1) ? 'Yesterday' : longDate(d)}</h3>
          <RowList tasks={list} />
        </section>
      ))}
      {open && collapsible && !merged.length && <p className="muted small pad">Nothing completed yet.</p>}
      {!merged.length && !heading && <div className="empty">{filtering ? 'No completed tasks match these filters.' : 'Nothing completed yet.'}</div>}
      {open && more && items!.length > 0 && (
        <button
          className="btn btn-secondary"
          onClick={() => {
            const last = items![items!.length - 1];
            fetchPage(last.completedAt!).then((r) => {
              setItems((x) => [...(x ?? []), ...r]);
              setMore(r.length === 100);
            });
          }}
        >
          Load more
        </button>
      )}
    </div>
  );
}
