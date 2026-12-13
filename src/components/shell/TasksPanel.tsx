// The Tasks view's panel: Add task, the built-in task views with counts (over the workspaces shown), saved views
// ("My views", then "Shared in <Workspace>" for each shown workspace: docs/rewrite/tasks-workspaces-calendar.md §2.4),
// and, while Tasks shows as a calendar, a small month to jump to a day.
import type { ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Bookmark, CalendarRange, ChevronDown, ChevronUp, Inbox, ListChecks, Plus, Sun, Users } from 'lucide-react';
import { ui, useStore } from '../../store.ts';
import { Badge, Kbd, MenuItem, MenuSeparator, useContextMenu } from '../ui.tsx';
import { baseCount, isMine } from '../../lib/taskViews.ts';
import { useOpen } from '../../pages/tasks/common.tsx';
import { today } from '../../../shared/dates.ts';
import { moveSavedView, savedViewPath, useSavedViews, viewGroups, type SavedView } from '../../pages/tasks/savedViews.ts';
import { SavedViewActions, saveViewAs, useIsWsAdmin } from '../../pages/tasks/ViewActions.tsx';
import { currentSetup, presentationChanged, useTaskView } from '../../pages/tasks/taskViewState.ts';
import { useCanAddTasks } from '../../pages/tasks/rights.ts';
import { useMyWorkspaces } from '../../pages/tasks/WorkspaceChips.tsx';
import { useUnified } from '../../store/unified.ts';
import { t } from '../../i18n/index.ts';
import { MiniMonth } from './MiniMonth.tsx';
import { sameSetup } from '../../pages/tasks/viewSetup.ts';
import { Group } from './NotesPanel.tsx';
import { RowMenuButton, treeKeys } from './notesRows.tsx';
import { dragProps, dropClass, dropProps, useDnd } from './treeDnd.ts';

export function TasksPanel({ wsId }: { wsId: string; canEdit?: boolean }) {
  const user = useStore((s) => s.user!);
  const canEdit = useCanAddTasks();
  const views = useSavedViews(wsId);
  const chips = useUnified((s) => s.taskWorkspaceFilter);
  const order = useMyWorkspaces();
  const groups = viewGroups(views, chips, order.map((w) => w.id));
  const { pathname, search } = useLocation();
  const showsCalendar = useTaskView((s) => s.presentation === 'calendar');
  const calendar = showsCalendar && /\/tasks\/(today|my|upcoming|all|team)\/?$/.test(pathname);
  // Moving between the built-in views keeps showing a calendar.
  const calMode = useTaskView((s) => s.calendarMode);
  const keep = calendar ? `?show=calendar${calMode === 'week' ? '&mode=week' : ''}` : '';
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const viewParam = pathname.includes('/tasks/') ? params.get('view') : null;
  // The open view is filtered (or otherwise changed from how it opens): its row gets a dot.
  const dirty = useTaskView((s) => !sameSetup(currentSetup(s), s.opened) || presentationChanged(s));

  // Each count is what the view lists as it opens (same starting set, same rows: taskViews.ts baseCount).
  const now = today();
  const open = useOpen().filter((x) => x.status === 'open');
  const todayCount = baseCount('today', open, user.id, now);
  const myCount = baseCount('my', open, user.id, now);
  const upcomingCount = baseCount('upcoming', open, user.id, now);
  const overdue = open.some((x) => isMine(x, user.id) && x.dueDate && x.dueDate < now);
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
          <NavItem to={`/w/${wsId}/tasks/today${keep}`} active={at('today')} filtered={at('today') && dirty} icon={<Sun size={16} />} label="Today" count={todayCount} danger={overdue} />
          <NavItem to={`/w/${wsId}/tasks/my${keep}`} active={at('my')} filtered={at('my') && dirty} icon={<Inbox size={16} />} label="My Tasks" count={myCount} />
          <NavItem to={`/w/${wsId}/tasks/upcoming${keep}`} active={at('upcoming')} filtered={at('upcoming') && dirty} icon={<CalendarRange size={16} />} label="Upcoming" count={upcomingCount} />
          <NavItem to={`/w/${wsId}/tasks/all${keep}`} active={at('all')} filtered={at('all') && dirty} icon={<ListChecks size={16} />} label="All tasks" />
          <NavItem to={`/w/${wsId}/tasks/team${keep}`} active={at('team')} filtered={at('team') && dirty} icon={<Users size={16} />} label="Team" />
        </div>
        {calendar && (
          <div className="sb-section">
            <MiniMonth />
          </div>
        )}
        <Group id={`views:${wsId}`} title={t('tasks.views.mine')}>
          <div className="sb-section">
            {groups.mine.map((v, i) => (
              <SavedViewItem key={v.id} v={v} wsId={wsId} active={viewParam === v.id} filtered={viewParam === v.id && dirty} first={i === 0} last={i === groups.mine.length - 1} />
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
        {groups.shared.map((g) => (
          <SharedGroup key={g.workspaceId} workspaceId={g.workspaceId}>
            {g.views.map((v, i) => (
              <SavedViewItem key={v.id} v={v} wsId={wsId} active={viewParam === v.id} filtered={viewParam === v.id && dirty} first={i === 0} last={i === g.views.length - 1} />
            ))}
          </SharedGroup>
        ))}
      </div>
    </>
  );
}

/** The views shared in one workspace, under "Shared in <Workspace>" (listed while that workspace is shown). */
function SharedGroup({ workspaceId, children }: { workspaceId: string; children: ReactNode }) {
  const name = useMyWorkspaces().find((w) => w.id === workspaceId)?.name ?? '';
  return (
    <Group id={`views-shared:${workspaceId}`} title={t('tasks.views.sharedIn', { workspace: name })}>
      <div className="sb-section" data-shared-in={workspaceId}>
        {children}
      </div>
    </Group>
  );
}

/** A saved view in the panel: drag to reorder, or Move up / Move down in its menu (⋯, right-click, long-press). */
function SavedViewItem({ v, wsId, active, filtered, first, last }: { v: SavedView; wsId: string; active: boolean; filtered: boolean; first: boolean; last: boolean }) {
  const me = useStore((s) => s.user!.id);
  const isAdmin = useIsWsAdmin();
  const adminThere = useStore((s) => !!v.sharedWorkspaceId && ['owner', 'admin'].includes(s.workspaces.find((w) => w.id === v.sharedWorkspaceId)?.role ?? ''));
  const drop = useDnd((s) => s.drop);
  const mine = v.canEdit ?? (v.ownerId === me || (v.shared && (adminThere || isAdmin)));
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
