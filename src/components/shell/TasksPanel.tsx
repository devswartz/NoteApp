// The Tasks view's panel: Add task, the built-in task views with counts, and
// saved views (Track 1 serves them from the server behind useSavedViews).
import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bookmark, CalendarRange, ChevronDown, ChevronUp, Inbox, ListChecks, Plus, Sun, Users } from 'lucide-react';
import { ui, useStore } from '../../store.ts';
import { Badge, Kbd, MenuItem, MenuSeparator, useContextMenu } from '../ui.tsx';
import { baseCount, isMine } from '../../lib/taskViews.ts';
import { useOpen } from '../../pages/tasks/common.tsx';
import { today } from '../../../shared/dates.ts';
import { moveSavedView, savedViewPath, useSavedViews, type SavedView } from '../../pages/tasks/savedViews.ts';
import { SavedViewActions, saveViewAs, useIsWsAdmin } from '../../pages/tasks/ViewActions.tsx';
import { currentSetup, useTaskView } from '../../pages/tasks/taskViewState.ts';
import { sameSetup } from '../../pages/tasks/viewSetup.ts';
import { Group } from './NotesPanel.tsx';
import { RowMenuButton, treeKeys } from './notesRows.tsx';
import { dragProps, dropClass, dropProps, useDnd } from './treeDnd.ts';

export function TasksPanel({ wsId, canEdit }: { wsId: string; canEdit: boolean }) {
  const user = useStore((s) => s.user!);
  const views = useSavedViews(wsId);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const viewParam = pathname.includes('/tasks/') ? params.get('view') : null;
  // The open view is filtered (or otherwise changed from how it opens): its row gets a dot.
  const dirty = useTaskView((s) => !sameSetup(currentSetup(s), s.opened));

  // Each count is what the view lists as it opens (same starting set, same rows: taskViews.ts baseCount).
  const t = today();
  const open = useOpen().filter((x) => x.status === 'open');
  const todayCount = baseCount('today', open, user.id, t);
  const myCount = baseCount('my', open, user.id, t);
  const upcomingCount = baseCount('upcoming', open, user.id, t);
  const overdue = open.some((x) => isMine(x, user.id) && x.dueDate && x.dueDate < t);
  const at = (view: string) => pathname.endsWith(`/tasks/${view}`) && !viewParam;

  return (
    <>
      <div className="panel-head">
        <h2 className="panel-title">Tasks</h2>
      </div>
      <div className="sb-scroll" onKeyDown={treeKeys}>
        {canEdit && (
          <div className="sb-section">
            <button className="sb-item sb-add" onClick={() => ui.openQuickAdd()}>
              <Plus size={16} /> <span>Add task</span> <Kbd>Q</Kbd>
            </button>
          </div>
        )}
        <div className="sb-section">
          <NavItem to={`/w/${wsId}/tasks/today`} active={at('today')} filtered={at('today') && dirty} icon={<Sun size={16} />} label="Today" count={todayCount} danger={overdue} />
          <NavItem to={`/w/${wsId}/tasks/my`} active={at('my')} filtered={at('my') && dirty} icon={<Inbox size={16} />} label="My Tasks" count={myCount} />
          <NavItem to={`/w/${wsId}/tasks/upcoming`} active={at('upcoming')} filtered={at('upcoming') && dirty} icon={<CalendarRange size={16} />} label="Upcoming" count={upcomingCount} />
          <NavItem to={`/w/${wsId}/tasks/all`} active={at('all')} filtered={at('all') && dirty} icon={<ListChecks size={16} />} label="All tasks" />
          <NavItem to={`/w/${wsId}/tasks/team`} active={at('team')} filtered={at('team') && dirty} icon={<Users size={16} />} label="Team" />
        </div>
        <Group id={`views:${wsId}`} title="Views">
          <div className="sb-section">
            {views.map((v, i) => (
              <SavedViewItem key={v.id} v={v} wsId={wsId} active={viewParam === v.id} filtered={viewParam === v.id && dirty} first={i === 0} last={i === views.length - 1} />
            ))}
            {/* Saves the view on screen (any list view, with its filters); elsewhere, starts from All tasks. */}
            <button
              type="button"
              className="sb-item sb-new-view muted"
              title="Save the view on screen, with its filters, as a new view"
              onClick={() => {
                if (/\/tasks\/(today|my|upcoming|all|team)$/.test(pathname)) void saveViewAs(wsId, navigate);
                else navigate(`/w/${wsId}/tasks/all`);
              }}
            >
              <Plus size={15} /> <span>New view</span>
            </button>
          </div>
        </Group>
      </div>
    </>
  );
}

/** A saved view in the panel: drag to reorder, or Move up / Move down in its menu (⋯, right-click, long-press). */
function SavedViewItem({ v, wsId, active, filtered, first, last }: { v: SavedView; wsId: string; active: boolean; filtered: boolean; first: boolean; last: boolean }) {
  const me = useStore((s) => s.user!.id);
  const isAdmin = useIsWsAdmin();
  const drop = useDnd((s) => s.drop);
  const mine = v.ownerId === me || isAdmin;
  const menu = useContextMenu((close) => (
    <div className="menu" role="menu">
      <MenuItem icon={<ChevronUp size={15} />} disabled={first} onSelect={() => void moveSavedView(wsId, v.id, -1)}>
        Move up
      </MenuItem>
      <MenuItem icon={<ChevronDown size={15} />} disabled={last} onSelect={() => void moveSavedView(wsId, v.id, 1)}>
        Move down
      </MenuItem>
      <MenuSeparator />
      <SavedViewActions v={v} wsId={wsId} isAdmin={isAdmin} />
    </div>
  ));
  return (
    <>
      <Link
        to={savedViewPath(wsId, v)}
        className={`sb-item ${active ? 'is-active' : ''} ${dropClass(`view-${v.id}`, drop)}`}
        aria-current={active ? 'page' : undefined}
        data-view-id={v.id}
        {...(mine ? menu.bind : {})}
        {...dragProps('view', v.id, mine)}
        {...dropProps('view', `view-${v.id}`, (where) => {
          const d = useDnd.getState().drag;
          if (d?.kind === 'view' && where !== 'inside') void moveSavedView(wsId, d.id, v.id, where);
        })}
      >
        {v.shared ? <Users size={15} /> : <Bookmark size={15} />}
        <span className="truncate">{v.name}</span>
        {filtered && <span className="sb-filtered" title="Changed since it opened" aria-label="modified" />}
        {mine && (
          <div className="sb-row-actions" onClick={(e) => (e.preventDefault(), e.stopPropagation())}>
            <RowMenuButton label={`Options for ${v.name}`} openAt={menu.openAt} />
          </div>
        )}
      </Link>
      {mine && menu.menu}
    </>
  );
}

export function NavItem({
  to,
  active,
  icon,
  label,
  count,
  danger,
  filtered,
}: {
  to: string;
  active: boolean;
  icon: ReactNode;
  label: string;
  count?: number;
  danger?: boolean;
  /** The view is open and filtered: a small dot after its name. */
  filtered?: boolean;
}) {
  return (
    <Link to={to} className={`sb-item ${active ? 'is-active' : ''}`} aria-current={active ? 'page' : undefined}>
      {icon}
      <span className="truncate">{label}</span>
      {filtered && <span className="sb-filtered" title="Filtered" aria-label="filtered" />}
      {!!count && (
        <Badge tone={danger ? 'danger' : 'neutral'} className="sb-badge">
          {count}
        </Badge>
      )}
    </Link>
  );
}
