// The filter bar under every list view's title (docs/design/tasks-page.md §3.2): workspace chips, search, the Me chip
// (locked in Today, Upcoming and My Tasks), one chip per condition, "+ Filter", and at the right "9 of 21 · Reset" once
// anything narrows the view. Phones get it as one horizontally scrolling strip with the count on its own line.
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { Lock, Search, X } from 'lucide-react';
import { useIsMobile } from '../../components/ui.tsx';
import { FilterChips } from './FilterChips.tsx';
import { meOn, taskView, useTaskView } from './taskViewState.ts';
import { lockedMe } from './viewSetup.ts';
import { TaskWorkspaceChips, useShowWorkspaces } from './WorkspaceChips.tsx';
import type { ViewModel } from './ListViews.tsx';

/** Phones: the search field is open (the top bar's search button opens it). */
export const useMobileSearch = create<{ open: boolean }>(() => ({ open: false }));
export const openMobileSearch = () => useMobileSearch.setState({ open: true });

function SearchBox({ autoFocus }: { autoFocus?: boolean }) {
  const q = useTaskView((s) => s.filters.q);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <label className="tv-search">
      <Search size={14} aria-hidden />
      <input
        ref={ref}
        type="search"
        placeholder="Search tasks"
        aria-label="Search tasks"
        value={q}
        onChange={(e) => taskView.setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && q) {
            e.stopPropagation();
            taskView.setQuery('');
          }
        }}
        onBlur={() => useMobileSearch.setState({ open: false })}
      />
      {q && (
        <button type="button" className="tv-search-x" aria-label="Clear search" onMouseDown={(e) => e.preventDefault()} onClick={() => taskView.setQuery('')}>
          <X size={12} />
        </button>
      )}
    </label>
  );
}

/** The locked "Assignee me" of Today, Upcoming and My Tasks: part of the view, so no ✕. */
function LockedMe() {
  return (
    <span className="filter-chip is-locked" data-filter="me" title="This view always shows your tasks">
      <span className="filter-chip-btn">
        <span className="filter-chip-key">Assignee</span> <span className="filter-chip-val">me</span>
      </span>
      <span className="filter-chip-lock">
        <Lock size={12} aria-hidden />
        <span className="sr-only">(always on in this view)</span>
      </span>
    </span>
  );
}

/** "9 of 21 · Reset" (or just Reset when only the layout changed). Nothing when the view is as it opened. */
export function FilterCount({ m, mobile }: { m: ViewModel; mobile?: boolean }) {
  if (!m.dirty) return null;
  const n = m.list.length;
  return (
    <div className="tv-count" data-testid="filter-count" role="status">
      {m.narrowed && (
        <span>
          <b>{n}</b> {n <= m.total ? `of ${m.total}${mobile ? ' tasks' : ''}` : `task${n === 1 ? '' : 's'}`}
        </span>
      )}
      {m.narrowed && !mobile && <span aria-hidden> · </span>}
      <button type="button" className="tv-reset" onClick={taskView.reset} title="Back to how this view opens">
        Reset
      </button>
    </div>
  );
}

export function FilterBar({ m }: { m: ViewModel }) {
  const filters = useTaskView((s) => s.filters);
  const isMobile = useIsMobile();
  const searchOpen = useMobileSearch((s) => s.open);
  const showWs = useShowWorkspaces();
  const locked = lockedMe(m.base);
  const lead = (
    <>
      {locked && <LockedMe />}
    </>
  );
  if (isMobile)
    return (
      <div className="tv-filterbar is-mobile">
        {searchOpen && (
          <div className="tv-search-row">
            <SearchBox autoFocus />
          </div>
        )}
        <div className="tv-strip" aria-label="Filters">
          <TaskWorkspaceChips className="tv-ws" />
          {!searchOpen && filters.q && (
            <span className="filter-chip" data-filter="q">
              <button type="button" className="filter-chip-btn" onClick={() => useMobileSearch.setState({ open: true })}>
                <Search size={12} /> <span className="filter-chip-val truncate">{filters.q}</span>
              </button>
              <button type="button" className="filter-chip-x" aria-label="Clear search" onClick={() => taskView.setQuery('')}>
                <X size={12} />
              </button>
            </span>
          )}
          {!locked && !meOn(filters) && (
            <button type="button" className="filter-chip filter-chip-me" onClick={taskView.toggleMe}>
              Me
            </button>
          )}
          <FilterChips filters={filters} onChange={taskView.setFilters} hide={locked ? ['assignee'] : []} lead={lead} />
        </div>
        <FilterCount m={m} mobile />
      </div>
    );
  return (
    <div className="tv-filterbar">
      {showWs && (
        <>
          <TaskWorkspaceChips className="tv-ws" />
          <span className="tv-sep" aria-hidden />
        </>
      )}
      <SearchBox />
      <FilterChips filters={filters} onChange={taskView.setFilters} hide={locked ? ['assignee'] : []} lead={lead} />
      <FilterCount m={m} />
    </div>
  );
}
