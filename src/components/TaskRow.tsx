import { Fragment, createContext, memo, useContext, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { FileText, AlignLeft, ArrowDown, ArrowUp, PanelRightOpen, CalendarClock, Check, ChevronDown, ChevronRight, CornerDownRight, GripVertical, ListChecks, Plus, RotateCcw, SquareCheck, Tag as TagIcon } from 'lucide-react';
import { MenuItem, isMac, keyLabel, useContextMenu } from './ui.tsx';
import { useListReorder, type ListReorder } from './shell/useListReorder.tsx';
import { moveToGap } from '../lib/listOrder.ts';
import { t } from '../i18n/index.ts';
import { SwipeRow } from './shell/SwipeRow.tsx';
import { TaskIndicators } from './notifications/TaskIndicators.tsx';
import { createTask, toast, toggleTask, ui, updateTask, useStore, useTask, useSubtasks, useUnified } from '../store.ts';
import { TaskWorkspaceLabel } from '../pages/tasks/WorkspaceChips.tsx';
import { defaultPlacement, placeStandalone } from '../pages/tasks/newTask.ts';
import { useCanAddTasks } from '../pages/tasks/rights.ts';
import { carryGroupValues } from '../pages/tasks/scope.ts';
import { useWsPeople } from '../pages/tasks/wsPeople.ts';
import { addDays, today } from '../../shared/dates.ts';
import type { PageMeta, Task } from '../../shared/types.ts';
import { AssigneeChip, DueChip, PriorityChip, TaskCheckbox } from './TaskControls.tsx';
import { TaskLabels, TaskTagsPopover } from './Labels.tsx';
import { subtasksUnder, type Group } from '../lib/taskViews.ts';
import { subtaskFold, useSubtasksOpen } from '../pages/tasks/taskViewState.ts';
import { useIsCut } from '../store/taskClipboard.ts';
import { parseQuickAdd } from '../../shared/quickadd.ts';
import { selection, useSelection } from '../pages/tasks/selection.ts';
import { MOVE_TASK_EVENT, RENAME_EVENT } from '../pages/tasks/commands.tsx';
import { sharedPagePath, useShared } from './sharing/sharedPages.ts';
import { readCollapsed, toggleKey, writeCollapsed } from '../lib/collapsedGroups.ts';
import '../styles/tasks.css'; // row touch sizing applies wherever a TaskRow renders

/** id → page, cached per tree.pages array so each row's lookup is O(1). */
const pageMaps = new WeakMap<PageMeta[], Map<string, PageMeta>>();
function pageIndex(pages: PageMeta[]) {
  let m = pageMaps.get(pages);
  if (!m) pageMaps.set(pages, (m = new Map(pages.map((p) => [p.id, p]))));
  return m;
}

export const TaskRow = memo(function TaskRow({
  task,
  showSource = true,
  draggable,
  selectable,
  nested,
}: {
  task: Task;
  showSource?: boolean;
  draggable?: boolean;
  /** Listed under its parent's row (a subtask): indented, without the "↳ parent" chip. */
  nested?: boolean;
  /** A selection box left of the tick (the task views). */
  selectable?: boolean;
}) {
  const { wsId } = useParams();
  const localPage = useStore((s) => (task.pageId && s.wsId === task.workspaceId ? pageIndex(s.tree.pages).get(task.pageId) : undefined));
  // Unified workspaces: a task on a page in another workspace (one task list across workspaces) finds it in /tree.
  const otherWsPage = useUnified((s) => (task.pageId && !localPage && s.tree ? pageIndex(s.tree.pages).get(task.pageId) : undefined));
  const treePage = localPage ?? otherWsPage;
  // A page shared with me one by one (#98): not in the tree, but its tasks show under it.
  const sharedPage = useShared((s) => (task.pageId ? s.pages.find((p) => p.id === task.pageId) : undefined));
  // A page in the Trash: its tasks stay, and say so; the chip opens the page read-only with its Restore button.
  const trashedPage = useStore((s) => (task.pageId && !treePage ? s.tree.trashedPages?.find((p) => p.id === task.pageId) : undefined));
  const page = treePage ?? sharedPage ?? (trashedPage ? { ...trashedPage, title: `${trashedPage.title || 'Untitled'} · in Trash` } : undefined);
  const pageHref = treePage ? `/w/${otherWsPage ? task.workspaceId : wsId}/p/${treePage.id}` : sharedPage ? sharedPagePath(sharedPage.workspaceId, sharedPage.id) : trashedPage ? `/w/${wsId}/p/${trashedPage.id}` : '';
  // A member (not a viewer) of the task's own workspace, or anyone who may edit the page it lives
  // on through a page share (#98 follow-up).
  const memberCanEdit = useStore((s) => {
    const role = s.workspaces.find((w) => w.id === task.workspaceId)?.role;
    return role !== undefined && role !== 'viewer';
  });
  const canEdit = memberCanEdit || !!sharedPage?.canEdit;
  const lingering = useStore((s) => !!s.lingering[task.id]);
  const [editing, setEditing] = useState(false);
  // Right-click on a row of the current workspace: "Tags…" (docs/design/task-tag-picker.md).
  const sameWsStore = useStore((s) => s.wsId === task.workspaceId);
  const [tagsAt, setTagsAt] = useState<{ x: number; y: number } | null>(null);
  const rowMenu = useContextMenu((close) => (
    <div className="menu" role="menu" aria-label={t('tags.listLabel')}>
      <MenuItem icon={<TagIcon size={15} />} onSelect={() => (close(), setTagsAt(menuPoint.current))}>
        {t('tags.menu')}
      </MenuItem>
    </div>
  ));
  const menuPoint = useRef<{ x: number; y: number } | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const press = useRef<{ start: { x: number; y: number } | null; fired: boolean; timer?: ReturnType<typeof setTimeout> }>({ start: null, fired: false });
  const selected = useSelection((s) => s.ids.has(task.id));
  // Selecting ("Select tasks" mode, or rows already picked): a click anywhere on the row toggles it.
  const selecting = useSelection((s) => !!selectable && (s.mode || s.ids.size > 0));
  // "Select tasks" mode itself: no select box at all, only the accent wash on picked rows (the round tick stays).
  const selectMode = useSelection((s) => !!selectable && s.mode);
  // In a list whose rows can be moved by hand (the task views): this row has a grip on its left.
  const reorderable = useContext(ReorderableCtx) && !nested;
  const subs = useSubtasks(task.id);
  const subsDone = subs?.filter((x) => x.status === 'done').length ?? 0;
  const parent = useTask(task.parentId);
  const subsOpen = useSubtasksOpen(task.id);
  const cut = useIsCut(task.id);
  const done = task.status === 'done';
  // The R shortcut (pages/tasks/commands.tsx) asks the focused row to rename itself.
  useEffect(() => {
    const el = rowRef.current;
    if (!el || !canEdit) return;
    const start = () => setEditing(true);
    el.addEventListener(RENAME_EVENT, start);
    return () => el.removeEventListener(RENAME_EVENT, start);
  }, [canEdit]);
  return (
    <>
    <SwipeRow
      disabled={!canEdit || editing || selecting} // selecting: a swipe mustn't complete or move the task
      right={{ label: done ? 'Reopen' : 'Complete', icon: done ? <RotateCcw size={18} /> : <Check size={18} />, tone: 'success', onTrigger: () => toggleTask(task.id) }}
      left={{ label: 'Tomorrow', icon: <CalendarClock size={18} />, tone: 'accent', onTrigger: () => moveToTomorrow(task) }}
    >
      <div
        ref={rowRef}
        data-task-id={task.id}
        data-reorder-id={reorderable ? task.id : undefined}
        className={`task-row ${selecting ? 'is-selecting' : ''} ${selectMode ? 'is-select-mode' : ''} ${done ? 'is-done' : ''} ${lingering ? 'is-lingering' : ''} ${selected ? 'is-selected' : ''} ${cut ? 'is-cut' : ''} ${nested ? 'is-subtask-row' : ''} ${selectable ? 'is-openable' : ''}`}
        onMouseDown={(e) => {
          if (e.shiftKey && canEdit) e.preventDefault(); // no text selection on Shift-click
        }}
        // Phones: a long press selects the row and starts selection mode (tasks-page.md §6); taps then toggle rows.
        onPointerDown={(e) => {
          if (!selectable || !canEdit || e.pointerType !== 'touch') return;
          const start = { x: e.clientX, y: e.clientY };
          clearTimeout(press.current.timer);
          press.current = {
            start,
            fired: false,
            timer: setTimeout(() => {
              press.current.fired = true;
              if (!useSelection.getState().ids.has(task.id)) selection.toggle(task.id);
              navigator.vibrate?.(10);
            }, 500),
          };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (p.start && Math.hypot(e.clientX - p.start.x, e.clientY - p.start.y) > 8) clearTimeout(p.timer);
        }}
        onPointerUp={() => clearTimeout(press.current.timer)}
        onPointerCancel={() => clearTimeout(press.current.timer)}
        onContextMenu={(e) => {
          if (press.current.fired) return e.preventDefault();
          if (!canEdit || editing || selecting || !sameWsStore) return;
          e.preventDefault();
          menuPoint.current = { x: e.clientX, y: e.clientY };
          rowMenu.openAt(e.clientX, e.clientY);
        }}
        onClickCapture={(e) => {
          // The click that ends a long press already selected the row: it mustn't also reach the tick (the selection
          // box appearing shifts the row under the finger) or open the task.
          if (!press.current.fired) return;
          press.current.fired = false;
          e.preventDefault();
          e.stopPropagation();
        }}
        onFocus={() => selection.setFocus(task.id)}
        onClick={(e) => {
          if (editing) return;
          // Ctrl/⌘-click toggles, Shift-click selects a range (bulk actions).
          if (canEdit && (e.metaKey || e.ctrlKey || e.shiftKey)) {
            e.preventDefault();
            if (e.shiftKey) selection.extendTo(task.id);
            else selection.toggle(task.id);
            return;
          }
          selection.setFocus(task.id);
          if (selecting && canEdit) {
            e.preventDefault();
            if (e.shiftKey) selection.extendTo(task.id);
            else selection.toggle(task.id);
            return;
          }
          // The row's items act in place (tick, chips, page link, avatar); the title text renames in place. Any other
          // click on the row (padding, gaps, empty space, the meta line's background) opens the task panel, like the
          // open button (docs/design/task-row-click.md). Not after a text selection (drag-select, mouseup on the row).
          const target = e.target as HTMLElement;
          if (canEdit && target.closest('.task-title')) setEditing(true);
          else if (selectable && !target.closest(ROW_CONTROLS) && !window.getSelection()?.toString()) ui.openTask(task.id);
        }}
        draggable={draggable && !selectMode}
        onDragStart={(e) => {
          e.dataTransfer.setData('application/x-task', task.id);
          e.dataTransfer.effectAllowed = 'move';
        }}
      >
        {reorderable && <ReorderGrip id={task.id} label={task.title || 'Untitled task'} />}
        {selectable && canEdit && !selectMode && (
          <button
            type="button"
            className={`task-select ${selected ? 'is-on' : ''}`}
            aria-label={`Select “${task.title || 'Untitled task'}”`}
            aria-pressed={selected}
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              if (e.shiftKey) selection.extendTo(task.id);
              else selection.toggle(task.id);
            }}
          >
            {selected && <Check size={12} strokeWidth={3} />}
          </button>
        )}
        <TaskCheckbox task={task} onToggle={() => toggleTask(task.id)} disabled={!canEdit} />
        <div className="task-main">
          {editing ? (
            <TitleEditor
              task={task}
              onDone={(viaKey) => {
                setEditing(false);
                if (viaKey) setTimeout(() => rowRef.current?.querySelector<HTMLElement>('.task-title-btn')?.focus());
              }}
            />
          ) : (
            // The row is a plain container; the title is its one primary control (no
            // interactive element nested in another). J/K focus it; the other row keys
            // (X, D, A, R, S, 1–4) are shortcuts in pages/tasks/commands.tsx.
            <button
              type="button"
              className="task-title task-title-btn"
              title={canEdit && !selecting ? 'Click (or press R) to rename · Enter opens the task' : undefined}
              tabIndex={selecting ? -1 : undefined}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  ui.openTask(task.id);
                } else if (e.key === ' ' && canEdit) {
                  e.preventDefault();
                  toggleTask(task.id);
                }
              }}
            >
              {task.title || <span className="muted">Untitled task</span>}
              {selected && <span className="sr-only"> (selected)</span>}
            </button>
          )}
          <div className="task-meta">
            <DueChip task={task} readOnly={!canEdit} onChange={(dueDate) => void updateTask(task.id, { dueDate })} />
            <PriorityChip task={task} readOnly={!canEdit} onChange={(priority) => void updateTask(task.id, { priority })} />
            <TaskLabels task={task} editable={canEdit} />
            {subs && subs.length > 0 && !nested &&
              (selectable ? (
                // The task views: the subtasks are listed under the row, folded by default ("▸ 3 subtasks").
                <button
                  type="button"
                  className={`chip chip-btn chip-subtasks ${subsDone === subs.length ? 'chip-active' : ''}`}
                  aria-expanded={subsOpen}
                  title={`${subsDone} of ${subs.length} subtasks done · ${subsOpen ? 'hide' : 'show'} them`}
                  onClick={(e) => {
                    e.stopPropagation();
                    subtaskFold.toggle(task.id);
                  }}
                >
                  {subsOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <ListChecks size={12} /> {subsOpen ? `${subsDone}/${subs.length}` : `${subs.length} subtask${subs.length === 1 ? '' : 's'}`}
                </button>
              ) : (
                <span className={`chip ${subsDone === subs.length ? 'chip-active' : ''}`} title={`${subsDone} of ${subs.length} subtasks done`}>
                  <ListChecks size={12} /> {subsDone}/{subs.length}
                </span>
              ))}
            {task.checklist && task.checklist.total > 0 && (
              // A plain checklist written under the task in its page: only its count shows here, never its items.
              <span className={`chip chip-checklist ${task.checklist.done === task.checklist.total ? 'chip-active' : ''}`} title={`Checklist in the note: ${task.checklist.done} of ${task.checklist.total} ticked`}>
                <SquareCheck size={12} /> {task.checklist.done}/{task.checklist.total}
              </span>
            )}
            {parent && !nested && (
              <button
                className="chip chip-btn chip-parent"
                title={`Subtask of “${parent.title || 'Untitled'}”`}
                onClick={(e) => {
                  e.stopPropagation();
                  ui.openTask(parent.id);
                }}
              >
                <CornerDownRight size={12} /> <span className="truncate">{parent.title || 'Untitled'}</span>
              </button>
            )}
            {task.description && <AlignLeft size={13} className="muted" aria-label="Has description" />}
            <TaskIndicators task={task} />
            <TaskWorkspaceLabel wsId={task.workspaceId} />
            {showSource && page && (
              <Link
                to={`${pageHref}?task=${task.id}`}
                className="chip chip-link"
                onClick={(e) => e.stopPropagation()}
                title="Open page"
              >
                <FileText size={12} />
                <span className="truncate">{page.title || 'Untitled'}</span>
              </Link>
            )}
          </div>
        </div>
        <div className="task-side">
          <AssigneeChip task={task} readOnly={!canEdit} onChange={(assigneeId) => void updateTask(task.id, { assigneeId })} />
          <button
            type="button"
            className="task-open-btn"
            aria-label={t('taskRow.openNamed', { title: task.title || 'Untitled task' })}
            title={t('taskRow.openDetails')}
            tabIndex={-1}
            onClick={(e) => {
              e.stopPropagation();
              if (selecting && canEdit) selection.toggle(task.id);
              else ui.openTask(task.id);
            }}
          >
            <PanelRightOpen size={15} />
          </button>
        </div>
      </div>
    </SwipeRow>
    {rowMenu.menu}
    <TaskTagsPopover task={task} open={!!tagsAt} point={tagsAt} onClose={() => setTagsAt(null)} />
    {subsOpen && !nested && selectable && subs && subs.length > 0 && (
      <div className="task-subrows" role="group" aria-label={`Subtasks of “${task.title || 'Untitled task'}”`}>
        {subtasksUnder(subs).map((s) => (
          <TaskRow key={s.id} task={s} nested selectable={selectable} showSource={false} />
        ))}
      </div>
    )}
    </>
  );
});

/** Row parts with their own click behaviour: a click on any of these never opens the task panel. */
const ROW_CONTROLS = 'button, a, input, select, textarea, label, [role="button"], [role="menuitem"], .task-check, .task-reorder-grip, .avatar-btn, .chip-btn, .chip-link, [data-task-control]';

/** Swipe-left action on touch screens: due tomorrow, with Undo. */
function moveToTomorrow(task: Task) {
  const prev = { dueDate: task.dueDate, dueTime: task.dueTime };
  void updateTask(task.id, { dueDate: addDays(today(), 1) });
  toast('Moved to tomorrow', { action: { label: 'Undo', run: () => void updateTask(task.id, prev) } });
}

/** In-place title editor for a dashboard row: Enter or blur saves, Escape cancels. */
function TitleEditor({ task, onDone }: { task: Task; onDone: (viaKey: boolean) => void }) {
  const [value, setValue] = useState(task.title);
  const done = useRef(false);
  const commit = (viaKey: boolean) => {
    if (done.current) return;
    done.current = true;
    const v = value.trim();
    if (v && v !== task.title) void updateTask(task.id, { title: v });
    onDone(viaKey);
  };
  return (
    <input
      autoFocus
      className="input input-sm task-title-input"
      value={value}
      aria-label="Task title"
      maxLength={1000}
      onFocus={(e) => e.target.select()}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => commit(false)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          commit(true);
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          done.current = true;
          onDone(true);
        }
      }}
    />
  );
}

/** Inline "Add task" row inside a group; inherits the group's date/assignee. */
export function InlineAdd({ group, defaults }: { group?: Group; defaults?: { pageId?: string; assigneeId?: string | null } }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.user!.id);
  const wsId = useStore((s) => s.wsId);
  const canEditHere = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role !== 'viewer');
  // A standalone task can go to any shown workspace the user may add to (the task list spans them).
  const canAddAnywhere = useCanAddTasks();
  const canEdit = defaults?.pageId ? canEditHere : canAddAnywhere;
  // Where a standalone task goes, and that workspace's Teams and people (a group's values carry over by name).
  const target = open && !defaults?.pageId ? defaultPlacement() : null;
  const targetPeople = useWsPeople(target?.workspaceId);
  if (!canEdit) return null;
  if (!open)
    return (
      <button className="inline-add" onClick={() => setOpen(true)}>
        <Plus size={15} /> Add task
      </button>
    );
  const submit = () => {
    const raw = value.trim();
    if (!raw) return setOpen(false);
    const p = parseQuickAdd(raw);
    const assignee = p.assignee ? resolveMember(p.assignee, members, me) : undefined;
    const input = {
      title: p.title || raw,
      dueDate: p.dueDate ?? group?.dueDate ?? null,
      dueTime: p.dueTime,
      priority: p.priority ?? 4,
      recurrence: p.recurrence,
      assigneeId: assignee ?? (group && 'assigneeId' in group ? group.assigneeId : defaults?.assigneeId ?? me),
      pageId: defaults?.pageId ?? null,
      ...(group?.teamId ? { teamId: group.teamId } : {}),
    };
    // A standalone task (unified workspaces) goes where new standalone tasks go (the last-used workspace), for the
    // audience last used there. The @mention and the group's assignee and Team are this workspace's people: in
    // another workspace only "me" (or nobody) carries over.
    const placed = defaults?.pageId ? null : defaultPlacement();
    if (placed && placed.workspaceId !== wsId && useUnified.getState().unified) {
      // Across workspaces: the group's Team by name in that workspace (or none), its assignee only if they're a member there.
      const people = placed.workspaceId === target?.workspaceId ? targetPeople : { members: [], teams: [] };
      const carried = carryGroupValues(
        { teamName: group?.teamName ?? null, assigneeId: input.assigneeId },
        { teams: people.teams, memberIds: [me, ...people.members.map((m) => m.id)] },
      );
      input.assigneeId = carried.assigneeId === undefined ? me : carried.assigneeId;
      if (carried.teamId) (input as { teamId?: string | null }).teamId = carried.teamId;
      else delete (input as { teamId?: string | null }).teamId;
    }
    void createTask(...placeStandalone(input, placed));
    setValue('');
  };
  return (
    <form
      className="inline-add-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <input
        autoFocus
        className="input"
        placeholder="Task name — try “tomorrow p2 @name”"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && (setOpen(false), setValue(''))}
        onBlur={() => !value && setOpen(false)}
      />
    </form>
  );
}

/** "+elders" → the team whose name (ignoring case and spaces) is or starts with the text. Subteams match by their own name. */
export function resolveTeam(text: string, teams: { id: string; name: string }[]): string | undefined {
  const q = text.toLowerCase();
  const key = (n: string) => n.toLowerCase().replace(/\s+/g, '');
  return (teams.find((t) => key(t.name) === q) ?? teams.find((t) => key(t.name).startsWith(q)))?.id;
}

/** Tag names from quick add → tag ids, creating tags that don't exist yet (anyone who can edit may). */
export async function resolveTags(names: string[], ensure: (name: string) => Promise<{ id: string } | null>): Promise<string[]> {
  const ids: string[] = [];
  for (const n of names) {
    const t = await ensure(n);
    if (t && !ids.includes(t.id)) ids.push(t.id);
  }
  return ids;
}

export function resolveMember(mention: string, members: { id: string; name: string; email: string }[], me: string) {
  const q = mention.toLowerCase();
  if (q === 'me') return me;
  const m =
    members.find((x) => x.name.toLowerCase().split(/\s+/)[0] === q) ??
    members.find((x) => x.name.toLowerCase().replace(/\s+/g, '').startsWith(q)) ??
    members.find((x) => x.email.toLowerCase().startsWith(q));
  return m?.id;
}

/** Collapsed groups of one list, remembered (no collapseKey: nothing collapses). */
function useCollapsed(collapseKey: string | undefined) {
  const [keys, setKeys] = useState<string[]>(() => (collapseKey ? readCollapsed(collapseKey) : []));
  useEffect(() => setKeys(collapseKey ? readCollapsed(collapseKey) : []), [collapseKey]);
  const toggle = (k: string) =>
    setKeys((prev) => {
      const next = toggleKey(prev, k);
      if (collapseKey) writeCollapsed(collapseKey, next);
      return next;
    });
  return { collapsed: new Set(keys), toggle };
}

export function TaskGroups({
  groups,
  emptyText,
  showSource,
  addable = true,
  hideEmptyGroups,
  selectable,
  collapseKey,
  onReorder,
}: {
  groups: Group[];
  emptyText: string;
  showSource?: boolean;
  addable?: boolean;
  hideEmptyGroups?: boolean;
  /** Rows and group headers get selection boxes (the task views). */
  selectable?: boolean;
  /** Group (and workspace) headers collapse, remembered on this device under this name. */
  collapseKey?: string;
  /** Rows can be moved up and down inside their group (a grip, Alt+↑/↓): a group's ids before and after a move. */
  onReorder?: (before: string[], after: string[]) => void;
}) {
  const total = groups.reduce((n, g) => n + g.tasks.length, 0);
  const shown = hideEmptyGroups ? groups.filter((g) => g.tasks.length || g.key === 'today') : groups;
  const selectedIds = useSelection((s) => s.ids);
  const selectMode = useSelection((s) => s.mode);
  const canEdit = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role !== 'viewer');
  const { collapsed, toggle } = useCollapsed(collapseKey);
  const wsCounts = new Map<string, number>();
  for (const g of shown) if (g.workspace) wsCounts.set(g.workspace.id, (wsCounts.get(g.workspace.id) ?? 0) + g.tasks.length);
  return (
    <div className={`task-groups ${selectable && (selectedIds.size || selectMode) ? 'is-selecting' : ''}`}>
      {shown.map((g, i) => {
        const allOn = g.tasks.length > 0 && g.tasks.every((t) => selectedIds.has(t.id));
        const ws = g.workspace;
        const wsHead = ws && shown[i - 1]?.workspace?.id !== ws.id;
        const wsKey = ws ? `ws:${ws.id}` : '';
        if (ws && collapsed.has(wsKey) && !wsHead) return null;
        const folded = collapsed.has(g.key);
        const Chevron = folded ? ChevronRight : ChevronDown;
        return (
          <Fragment key={g.key}>
            {wsHead && (
              <h2 className="group-workspace" data-workspace={ws.id}>
                {collapseKey ? (
                  <button type="button" className="group-fold" aria-expanded={!collapsed.has(wsKey)} onClick={() => toggle(wsKey)}>
                    {collapsed.has(wsKey) ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                    <span>{ws.label}</span>
                  </button>
                ) : (
                  <span>{ws.label}</span>
                )}
                <span className="group-count">{wsCounts.get(ws.id) || ''}</span>
              </h2>
            )}
            {!(ws && collapsed.has(wsKey)) && (
              <section className={`task-group ${ws ? 'in-workspace' : ''} ${folded ? 'is-folded' : ''}`} data-group={g.key}>
                {g.label && (
                  // Clicking the heading folds the group (the chevron button is the keyboard and screen reader way in).
                  <h3
                    className={`group-title ${g.tone === 'danger' ? 'danger' : ''} ${collapseKey ? 'is-foldable' : ''}`}
                    onClick={collapseKey ? (e) => !(e.target as HTMLElement).closest('button') && toggle(g.key) : undefined}
                  >
                    {selectable && canEdit && g.tasks.length > 0 && (
                      <button
                        type="button"
                        className={`task-select group-select ${allOn ? 'is-on' : ''}`}
                        aria-label={`Select every task in ${g.label}`}
                        aria-pressed={allOn}
                        onClick={() => selection.toggleMany(g.tasks.map((t) => t.id))}
                      >
                        {allOn && <Check size={12} strokeWidth={3} />}
                      </button>
                    )}
                    <span className="group-label">{g.label}</span>
                    <span className="group-count">{g.tasks.length || ''}</span>
                    {g.note && <span className={`group-note ${g.noteDanger ? 'has-overdue' : ''}`}>{g.note}</span>}
                    {collapseKey && (
                      <button
                        type="button"
                        className="group-fold group-chevron"
                        aria-expanded={!folded}
                        aria-label={`${g.label}: ${folded ? 'Show group' : 'Fold group'}`}
                        title={folded ? 'Show group' : 'Fold group'}
                        onClick={() => toggle(g.key)}
                      >
                        <Chevron size={14} />
                      </button>
                    )}
                  </h3>
                )}
                {!folded && <RowList tasks={g.tasks} showSource={showSource} selectable={selectable} onReorder={onReorder} />}
                {!folded && addable && g.key !== 'overdue' && g.key !== '!overdue' && <InlineAdd group={g} />}
              </section>
            )}
          </Fragment>
        );
      })}
      {total === 0 && !addable && <div className="empty">{emptyText}</div>}
    </div>
  );
}

const PAGE = 150;

/**
 * Renders task rows a page at a time, so views with thousands of tasks stay
 * fast. The rest appear behind a "Show more" button (keyboard reachable).
 */
export function RowList({
  tasks,
  showSource,
  selectable,
  onReorder,
}: {
  tasks: Task[];
  showSource?: boolean;
  selectable?: boolean;
  onReorder?: (before: string[], after: string[]) => void;
}) {
  const [limit, setLimit] = useState(PAGE);
  const shown = tasks.length > limit ? tasks.slice(0, limit) : tasks;
  const box = useRef<HTMLDivElement>(null);
  const all = tasks.map((t) => t.id);
  const ids = shown.map((t) => t.id);
  // The rows on screen were rearranged: the group's new order is those, then the ones behind "Show more".
  const move = (next: string[]) => onReorder?.(all, [...next, ...all.slice(next.length)]);
  const reorder = useListReorder(box, ids, move);
  const step = (id: string, dir: -1 | 1) => {
    const i = ids.indexOf(id);
    if (i < 0 || i + dir < 0 || i + dir >= ids.length) return;
    const next = moveToGap(ids, id, dir < 0 ? i - 1 : i + 2);
    if (next) move(next);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  // Alt+↑/↓ on a focused row (pages/tasks/commands.tsx) asks its list to move it.
  useEffect(() => {
    const el = box.current;
    if (!el || !onReorder) return;
    const onMove = (e: Event) => {
      const { id, dir } = (e as CustomEvent<{ id: string; dir: -1 | 1 }>).detail;
      stepRef.current(id, dir);
    };
    el.addEventListener(MOVE_TASK_EVENT, onMove);
    return () => el.removeEventListener(MOVE_TASK_EVENT, onMove);
  }, [onReorder]);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const menu = useContextMenu((close) => {
    const i = menuFor ? ids.indexOf(menuFor) : -1;
    const alt = isMac ? '⌥' : 'Alt';
    return (
      <div className="menu" role="menu">
        <MenuItem icon={<ArrowUp size={15} />} hint={keyLabel(alt, '↑')} disabled={i <= 0} onSelect={() => (close(), menuFor && step(menuFor, -1))}>
          {t('tasks.moveUp')}
        </MenuItem>
        <MenuItem icon={<ArrowDown size={15} />} hint={keyLabel(alt, '↓')} disabled={i < 0 || i >= ids.length - 1} onSelect={() => (close(), menuFor && step(menuFor, 1))}>
          {t('tasks.moveDown')}
        </MenuItem>
      </div>
    );
  });
  const rows = shown.map((t) => <TaskRow key={t.id} task={t} showSource={showSource} selectable={selectable} />);
  return (
    <>
      {onReorder ? (
        <div className="task-rows" ref={box}>
          <ReorderableCtx.Provider value={true}>
            <GripCtx.Provider value={{ reorder, openMenu: (id, x, y) => (setMenuFor(id), menu.openAt(x, y)) }}>{rows}</GripCtx.Provider>
          </ReorderableCtx.Provider>
          {reorder.indicator}
          {menu.menu}
        </div>
      ) : (
        rows
      )}
      {tasks.length > limit && (
        <button className="inline-add show-more" onClick={() => setLimit((n) => n + PAGE * 2)}>
          Show {Math.min(PAGE * 2, tasks.length - limit)} more of {tasks.length - limit}
        </button>
      )}
    </>
  );
}

/** The rows of this list can be moved by hand (stable: rows read it without re-rendering on every drag move). */
const ReorderableCtx = createContext(false);
/** The list's drag state and its Move up / Move down menu, for the rows' grips. */
const GripCtx = createContext<{ reorder: ListReorder; openMenu: (id: string, x: number, y: number) => void } | null>(null);

/**
 * A row's grip: drag it up or down (docs/design/drag-drop-rules.md, as for workspaces: useListReorder.tsx), Alt+↑/↓
 * on it, or click it for Move up / Move down. The view's sort becomes Manual (pages/tasks/viewOrder.ts).
 */
function ReorderGrip({ id, label }: { id: string; label: string }) {
  const ctx = useContext(GripCtx);
  const start = useRef({ x: 0, y: 0 });
  if (!ctx) return null;
  const props = ctx.reorder.gripProps(id, label) as Record<string, unknown> & {
    onPointerDown: (e: React.PointerEvent) => void;
    onKeyDown: (e: React.KeyboardEvent) => void;
  };
  const open = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    ctx.openMenu(id, r.left, r.bottom + 2);
  };
  return (
    <span
      {...props}
      className="list-reorder-grip task-reorder-grip"
      title={t('tasks.reorderGrip')}
      onPointerDown={(e) => {
        start.current = { x: e.clientX, y: e.clientY };
        props.onPointerDown(e);
      }}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        // The click that ends a drag doesn't open the menu.
        if (e.detail > 0 && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) >= 6) return;
        open(e.currentTarget);
      }}
      onKeyDown={(e) => {
        props.onKeyDown(e);
        if (e.defaultPrevented || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        e.stopPropagation();
        open(e.currentTarget);
      }}
    >
      <GripVertical size={14} />
    </span>
  );
}
