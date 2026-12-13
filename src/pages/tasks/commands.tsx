// Dashboard keyboard workflow, registered in the central shortcut registry
// (src/hooks/useShortcuts.ts) so the `?` overlay and the palette list them and
// "G <letter>" sequences keep working. Row keys act on the focused task row.
import { toggleTask, updateTask, useStore } from '../../store.ts';
import { lookupTask } from '../../store/tasks.ts';
import { anyEditable, canEditTask } from './rights.ts';
import { roleCanEdit } from './scope.ts';

// Across workspaces the rights are per task (its own workspace's role), never the route's workspace.
const canEditSome = () => useStore.getState().workspaces.some((w) => roleCanEdit(w.role));
const focusedEditable = () => canEditTask(lookupTask(focusedId() ?? ''));
import { useCommands, type Command } from '../../hooks/useShortcuts.ts';
import type { Priority } from '../../../shared/types.ts';
import { actionTargets, selection, useSelection } from './selection.ts';
import { copyLinks, deleteTasks, indentUnderAbove, moveSelectedToPage, promoteSelected } from './taskActions.ts';

const GROUP = 'Task lists';
export const RENAME_EVENT = 'noteapp:rename-task';
/** Alt+↑/↓: the focused row asks its list (TaskRow.tsx RowList) to move it one place (the view's manual order). */
export const MOVE_TASK_EVENT = 'noteapp:move-task';
const moveFocused = (dir: -1 | 1) => {
  const row = focusedRow();
  if (row?.dataset.reorderId) row.dispatchEvent(new CustomEvent(MOVE_TASK_EVENT, { bubbles: true, detail: { id: row.dataset.reorderId, dir } }));
};

const rows = () => [...document.querySelectorAll<HTMLElement>('.tasks-page .task-row[data-task-id]')];
/** The task row that has keyboard focus, if any. */
const focusedRow = () => (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.tasks-page .task-row[data-task-id]') ?? null;
const focusedId = () => focusedRow()?.dataset.taskId ?? null;
const listFocused = () => !!(document.activeElement as HTMLElement | null)?.closest?.('.tasks-page');

function move(dir: 1 | -1) {
  const list = rows();
  if (!list.length) return;
  const i = list.indexOf(focusedRow()!);
  const next = list[i < 0 ? (dir > 0 ? 0 : list.length - 1) : Math.min(list.length - 1, Math.max(0, i + dir))];
  (next.querySelector<HTMLElement>('.task-title-btn') ?? next).focus();
  next.scrollIntoView({ block: 'nearest' });
}

/** Shift+↓/↑: select the focused row and the next one, moving focus there. */
function extend(dir: 1 | -1) {
  const from = focusedId();
  if (!from) return;
  if (!useSelection.getState().ids.has(from)) selection.toggle(from);
  move(dir);
  const to = focusedId();
  if (to && to !== from && !useSelection.getState().ids.has(to)) {
    useSelection.setState((s) => ({ ids: new Set([...s.ids, to]) }));
  }
}

/** Shift+G: select every row in the focused row's group. */
function selectGroup() {
  const group = focusedRow()?.closest('.task-group');
  if (!group) return;
  const ids = [...group.querySelectorAll<HTMLElement>('.task-row[data-task-id]')].map((el) => el.dataset.taskId!);
  selection.toggleMany(ids);
}

export function useTaskListCommands() {
  useCommands(() => {
    // Row commands only match while a row has focus, so they're hidden from the `?` overlay
    // (it lists enabled commands); the help-only entries below describe them instead.
    const onRow = (c: Omit<Command, 'when' | 'group'> & { edit?: boolean }): Command => ({
      group: GROUP,
      palette: false,
      help: false,
      ...c,
      when: () => !!focusedId() && (!c.edit || focusedEditable()),
    });
    // Selection keys: on the selection, else the focused row, while the list has focus (or something is selected).
    const onTargets = (c: Omit<Command, 'when' | 'group'> & { edit?: boolean }): Command => ({
      group: GROUP,
      palette: false,
      help: false,
      ...c,
      when: () => (!!focusedId() || (c.keys !== 'tab' && c.keys !== 'shift+tab' && useSelection.getState().ids.size > 0)) && actionTargets().length > 0 && (!c.edit || anyEditable(actionTargets())),
    });
    const help = (id: string, title: string, keys: string | string[]): Command => ({ id: `tasks.list.help.${id}`, title, keys, group: GROUP, palette: false });
    const priority = ([1, 2, 3, 4] as Priority[]).map((p) =>
      onRow({ id: `tasks.list.priority${p}`, title: `Set priority ${p}`, keys: String(p), edit: true, help: false, run: () => void updateTask(focusedId()!, { priority: p }) }),
    );
    return [
      { id: 'tasks.list.next', title: 'Next task', group: GROUP, keys: 'j', palette: false, when: () => rows().length > 0, run: () => move(1) },
      { id: 'tasks.list.prev', title: 'Previous task', group: GROUP, keys: 'k', palette: false, when: () => rows().length > 0, run: () => move(-1) },
      onRow({ id: 'tasks.list.down', title: 'Next task', keys: 'down', help: false, run: () => move(1) }),
      onRow({ id: 'tasks.list.up', title: 'Previous task', keys: 'up', help: false, run: () => move(-1) }),
      onRow({ id: 'tasks.list.moveUp', title: 'Move task up (manual order)', keys: 'alt+up', run: () => moveFocused(-1) }),
      onRow({ id: 'tasks.list.moveDown', title: 'Move task down (manual order)', keys: 'alt+down', run: () => moveFocused(1) }),
      onRow({ id: 'tasks.list.complete', title: 'Complete task', keys: ['x', 'space'], edit: true, run: () => toggleTask(focusedId()!) }),
      onRow({ id: 'tasks.list.date', title: 'Set due date', keys: 'd', edit: true, run: () => focusedRow()?.querySelector<HTMLButtonElement>('.task-meta .chip-due')?.click() }),
      onRow({ id: 'tasks.list.assign', title: 'Assign', keys: 'a', edit: true, run: () => focusedRow()?.querySelector<HTMLButtonElement>('.task-side .avatar-btn')?.click() }),
      onRow({ id: 'tasks.list.rename', title: 'Rename task', keys: ['r', 'f2'], edit: true, run: () => void focusedRow()?.dispatchEvent(new Event(RENAME_EVENT)) }),
      onRow({ id: 'tasks.list.select', title: 'Select task (bulk actions)', keys: 's', edit: true, run: () => selection.toggle(focusedId()!) }),
      onRow({ id: 'tasks.list.extendDown', title: 'Extend the selection down', keys: ['shift+down', 'shift+j'], edit: true, run: () => extend(1) }),
      onRow({ id: 'tasks.list.extendUp', title: 'Extend the selection up', keys: ['shift+up', 'shift+k'], edit: true, run: () => extend(-1) }),
      onRow({ id: 'tasks.list.selectGroup', title: 'Select the task’s group', keys: 'shift+g', edit: true, run: selectGroup }),
      onTargets({ id: 'tasks.list.delete', title: 'Move to Trash', keys: ['delete', 'backspace'], edit: true, run: () => deleteTasks(actionTargets()) }),
      onTargets({ id: 'tasks.list.move', title: 'Move to page…', keys: 'm', edit: true, run: () => moveSelectedToPage(actionTargets()) }),
      onTargets({ id: 'tasks.list.indent', title: 'Make subtask of the task above', keys: 'tab', edit: true, run: () => indentUnderAbove(actionTargets()) }),
      onTargets({ id: 'tasks.list.promote', title: 'Promote to a task of its own', keys: 'shift+tab', edit: true, run: () => promoteSelected(actionTargets()) }),
      onTargets({ id: 'tasks.list.copyLink', title: 'Copy link', keys: 'mod+shift+c', allowInInput: false, run: () => copyLinks(actionTargets()) }),
      ...priority,
      help('cut', 'Cut (paste to move)', 'mod+x'),
      help('copy', 'Copy (paste makes a copy)', 'mod+c'),
      help('paste', 'Paste', 'mod+v'),
      help('copyLink', 'Copy link', 'mod+shift+c'),
      help('move', 'Move to page…', 'm'),
      help('indent', 'Make subtask of the task above', 'tab'),
      help('promote', 'Promote a subtask', 'shift+tab'),
      help('complete', 'Complete focused task', ['x', 'space']),
      help('date', 'Set due date', 'd'),
      help('assign', 'Assign', 'a'),
      help('priority', 'Set priority', ['1', '2', '3', '4']),
      help('rename', 'Rename task', 'r'),
      help('select', 'Select task (bulk actions)', 's'),
      help('extend', 'Extend the selection', ['shift+down', 'shift+up']),
      help('selectGroup', 'Select the task’s group', 'shift+g'),
      help('delete', 'Move to Trash', 'delete'),
      help('open', 'Open task details', 'enter'),
      help('selectAll', 'Select all tasks', 'mod+a'),
      help('reorder', 'Move task up / down (manual order)', ['alt+up', 'alt+down']),
      help('clear', 'Clear selection', 'esc'),
      {
        id: 'tasks.list.selectAll',
        title: 'Select all tasks',
        group: GROUP,
        keys: 'mod+a',
        palette: false,
        // Only when the task list has focus (or a selection exists); otherwise ⌘A selects page text as usual.
        help: false,
        when: () => canEditSome() && (listFocused() || useSelection.getState().ids.size > 0),
        run: selection.selectAll,
      },
      {
        id: 'tasks.list.clearSelection',
        title: 'Clear selection',
        group: GROUP,
        keys: 'esc',
        palette: false,
        help: false,
        when: () => (useSelection.getState().ids.size > 0 || useSelection.getState().mode) && !useStore.getState().shortcutsOpen,
        run: () => (useSelection.getState().mode ? selection.end() : selection.clear()),
      },
      {
        id: 'tasks.list.selectMode',
        title: 'Select tasks',
        group: GROUP,
        when: () => canEditSome() && !useSelection.getState().mode,
        run: selection.startMode,
      },
    ];
  }, []);
}
