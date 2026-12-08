// The Tasks view's panel: Add task, the built-in task views with counts, and
// saved views (Track 1 serves them from the server behind useSavedViews).
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bookmark, CalendarRange, ChevronDown, ChevronUp, Inbox, ListChecks, Plus, Sun, Users } from 'lucide-react';
import { ui, useStore, useTasks } from '../../store.ts';
import { Badge, Kbd, MenuItem, MenuSeparator, useContextMenu } from '../ui.tsx';
import { isMine } from '../../lib/taskViews.ts';
import { today } from '../../../shared/dates.ts';
import { moveSavedView, savedViewPath, useSavedViews, type SavedView } from '../../pages/tasks/savedViews.ts';
import { SavedViewActions, useIsWsAdmin } from '../../pages/tasks/AllView.tsx';
import { Group } from './NotesPanel.tsx';
import { RowMenuButton, treeKeys } from './notesRows.tsx';
import { dragProps, dropClass, dropProps, useDnd } from './treeDnd.ts';

export function TasksPanel({ wsId, canEdit }: { wsId: string; canEdit: boolean }) {
  const user = useStore((s) => s.user!);
  const tasks = useTasks();
  const views = useSavedViews(wsId);
  const { pathname, search } = useLocation();
  const params = new URLSearchParams(search);
  const viewParam = pathname.endsWith('/tasks/all') ? params.get('view') : null;

  const t = today();
  const in7 = new Date(Date.now() + 7 * 86400_000).toISOString().slice(0, 10);
  const mine = Object.values(tasks).filter((x) => x.status === 'open' && isMine(x, user.id));
  const todayCount = mine.filter((x) => x.dueDate && x.dueDate <= t).length;
  const overdue = mine.some((x) => x.dueDate && x.dueDate < t);
  const upcomingCount = mine.filter((x) => x.dueDate && x.dueDate > t && x.dueDate <= in7).length;
  const at = (view: string) => pathname.endsWith(`/tasks/${view}`) && !(view === 'all' && (viewParam || params.get('new')));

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
          <NavItem to={`/w/${wsId}/tasks/today`} active={at('today')} icon={<Sun size={16} />} label="Today" count={todayCount} danger={overdue} />
          <NavItem to={`/w/${wsId}/tasks/my`} active={at('my')} icon={<Inbox size={16} />} label="My Tasks" count={mine.length} />
          <NavItem to={`/w/${wsId}/tasks/upcoming`} active={at('upcoming')} icon={<CalendarRange size={16} />} label="Upcoming" count={upcomingCount} />
          <NavItem to={`/w/${wsId}/tasks/all`} active={at('all')} icon={<ListChecks size={16} />} label="All tasks" />
          <NavItem to={`/w/${wsId}/tasks/team`} active={at('team')} icon={<Users size={16} />} label="Team" />
        </div>
        <Group id={`views:${wsId}`} title="Views">
          <div className="sb-section">
            {views.map((v, i) => (
              <SavedViewItem key={v.id} v={v} wsId={wsId} active={viewParam === v.id} first={i === 0} last={i === views.length - 1} />
            ))}
            <Link to={`/w/${wsId}/tasks/all?new=1`} className="sb-item sb-new-view muted">
              <Plus size={15} /> <span>New view</span>
            </Link>
          </div>
        </Group>
      </div>
    </>
  );
}

/** A saved view in the panel: drag to reorder, or Move up / Move down in its menu (⋯, right-click, long-press). */
function SavedViewItem({ v, wsId, active, first, last }: { v: SavedView; wsId: string; active: boolean; first: boolean; last: boolean }) {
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
      <SavedViewActions v={v} wsId={wsId} isCurrent={true} isAdmin={isAdmin} />
    </div>
  ));
  return (
    <>
      <Link
        to={savedViewPath(wsId, v.id)}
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

export function NavItem({ to, active, icon, label, count, danger }: { to: string; active: boolean; icon: ReactNode; label: string; count?: number; danger?: boolean }) {
  return (
    <Link to={to} className={`sb-item ${active ? 'is-active' : ''}`} aria-current={active ? 'page' : undefined}>
      {icon}
      <span className="truncate">{label}</span>
      {!!count && (
        <Badge tone={danger ? 'danger' : 'neutral'} className="sb-badge">
          {count}
        </Badge>
      )}
    </Link>
  );
}
