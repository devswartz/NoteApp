// The Task menu: the arrow beside the ribbon's Task button (desktop and tablet), and the Tasks part of the page's ⋯
// menu on phones. One list of items for both (docs/design/notes-task-dropdown.md, which the native apps follow):
//
//   1  Make task (Mod+Enter) · New task · Plain checkbox
//   2  Select tasks (selection mode: select boxes on every line, the bulk bar, Done or Esc ends it) · Select all tasks
//      on page (Mod+Shift+A)
//   3  Add subtask · Add checklist (a subtask: Make checklist item), for the current task
//   4  Cut (Mod+X) · Copy (Mod+C) · Paste task (Mod+V) · Copy link: the picked lines, else the current task
//   5  Break free from page · Move to page…
//   6  Show completed tasks (a toggle, per page, on this device)
//   7  Open in Tasks (All tasks filtered to this page)
//
// Every item runs a command that already exists (the line's ⋯ menu and buttons in ./TaskRef.tsx, the task clipboard,
// the note's bulk selection, task placement); nothing here has its own logic. "The current task" is the line whose
// title has focus (or had it last, when a phone's menu took the focus), else the task the caret is in.
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import {
  CheckCheck,
  CircleCheck,
  ClipboardPaste,
  Copy,
  Eye,
  FolderInput,
  Link2,
  Link2Off,
  ListChecks,
  ListPlus,
  ListTodo,
  ListTree,
  Plus,
  Scissors,
  SquareCheck,
  SquareCheckBig,
} from 'lucide-react';
import { useStore } from '../store.ts';
import { lookupTask } from '../store/tasks.ts';
import { copyTaskLinks, copyTasks, cutTasks, useCanPaste, useTaskClip } from '../store/taskClipboard.ts';
import { detachTasks } from '../store/taskPlacement.ts';
import { openPlaceDialog } from '../components/TaskPlaceDialog.tsx';
import { ENTER, MOD, MenuItem, MenuSeparator, SHIFT, keyLabel } from '../components/ui.tsx';
import { addChecklistAt, addSubtaskAt, canConvert, convertToTasks, lineClipOf, makeChecklistItemAt, pasteAfterLine } from './TaskRef.tsx';
import { clipboardOptionsOf, pastePayload } from './taskClipboard.ts';
import { lineIds, noteSelection, useNoteSelection } from './noteTaskSelection.ts';
import { canInsertTask } from './taskGate.ts';
import { setHideDone, useHideDone } from './hideDoneTasks.ts';

/** A task's line on the open page: the text box (editor) showing it, its position there and its node. */
export interface TaskLine {
  id: string;
  editor: Editor;
  pos: number;
  node: PMNode;
}

/** The line of a task on the page, found through the DOM (any text box of the page). */
export function lineOf(id: string): TaskLine | null {
  const el = document.querySelector<HTMLElement>(`.ProseMirror .task-ref[data-task-id="${CSS.escape(id)}"]`);
  const editor = (el?.closest('.ProseMirror') as (HTMLElement & { editor?: Editor }) | null)?.editor;
  if (!editor || editor.isDestroyed) return null;
  let found: TaskLine | null = null;
  editor.state.doc.descendants((node, pos) => {
    if (found) return false;
    if (node.type.name === 'taskRef' && node.attrs.taskId === id) {
      found = { id, editor, pos, node };
      return false;
    }
    return true;
  });
  return found;
}

/** The task title that last had focus (cleared when the caret goes into the text): phones' menus take the focus. */
let lastTitle: string | null = null;
if (typeof document !== 'undefined')
  document.addEventListener('focusin', (e) => {
    const el = e.target as HTMLElement | null;
    if (el?.closest?.('.task-ref-title')) lastTitle = el.closest<HTMLElement>('.task-ref[data-task-id]')?.dataset.taskId ?? null;
    else if (el?.closest?.('.ProseMirror')) lastTitle = null;
  });

/** The current task: its title has focus (or had it last), else the caret (or a node selection) is in its line. */
export function currentTaskLine(editor: Editor | null): TaskLine | null {
  const focused = (document.activeElement as HTMLElement | null)?.closest?.<HTMLElement>('.task-ref[data-task-id]')?.dataset.taskId;
  const byTitle = focused ?? lastTitle;
  if (byTitle) {
    const line = lineOf(byTitle);
    if (line) return line;
  }
  if (!editor || editor.isDestroyed) return null;
  const sel = editor.state.selection;
  if (sel instanceof NodeSelection && sel.node.type.name === 'taskRef') return lineOf(sel.node.attrs.taskId as string);
  const { $from } = sel;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.name === 'taskRef') return lineOf($from.node(d).attrs.taskId as string);
  return null;
}

export interface TaskMenuItem {
  key: string;
  /** Items of one group sit together, a separator between groups. */
  group: number;
  label: string;
  icon: ReactNode;
  /** The keyboard shortcut, as the platform writes it. */
  hint?: string;
  /** Why it can't be used now (shown, not hidden). */
  disabled?: string | false;
  /** A toggle's state. */
  checked?: boolean;
  run: () => void;
}

/**
 * The Task menu's items for the open page. Call it when the menu opens (its component mounts then): the current task
 * is read once, before the menu takes the focus.
 */
export function useTaskMenu(editor: Editor | null, pageId: string | null, canEdit: boolean): TaskMenuItem[] {
  const [line] = useState(() => currentTaskLine(editor));
  const picked = useNoteSelection((s) => (pageId && s.pageId === pageId ? s.ids.size : 0));
  const selectMode = useNoteSelection((s) => !!pageId && s.pageId === pageId && s.mode && s.sticky);
  const canPaste = useCanPaste();
  const hideDone = useHideDone(pageId);
  const wsId = useStore((s) => s.wsId);
  const navigate = useNavigate();
  const task = line ? lookupTask(line.id) : undefined;
  const ed = editor && !editor.isDestroyed && editor.isEditable ? editor : null;
  const linesHere = pageId ? lineIds().length : 0;

  /** The picked lines, else the current task. */
  const targets = (): string[] => (picked ? noteSelection.ordered() : line ? [line.id] : []);
  const none = picked || line ? false : 'Click in a task, or select tasks first';
  const readOnly = canEdit ? false : 'You can’t edit this page';
  const done = (fn: () => void) => () => {
    fn();
    if (picked) noteSelection.clear();
  };
  const noLine = line ? false : 'Click in a task first';
  const subtask = !!task?.parentId;

  return [
    {
      key: 'make',
      group: 1,
      label: 'Make task',
      icon: <CircleCheck size={16} />,
      hint: keyLabel(MOD, ENTER),
      disabled: !ed || !canConvert(ed) ? 'Click in a line of text first' : false,
      run: () => {
        if (!ed) return;
        ed.commands.focus();
        convertToTasks(ed);
      },
    },
    {
      key: 'new',
      group: 1,
      label: 'New task',
      icon: <Plus size={16} />,
      disabled: !ed || !canInsertTask(ed) ? 'Click in the page where the task should go' : false,
      run: () => ed?.chain().focus().insertTask().run(),
    },
    {
      key: 'checkbox',
      group: 1,
      label: 'Plain checkbox',
      icon: <SquareCheck size={16} />,
      disabled: !ed ? 'Click in the page first' : false,
      run: () => ed?.chain().focus().toggleTaskList().run(),
    },
    {
      key: 'select',
      group: 2,
      label: selectMode ? 'Done selecting' : 'Select tasks',
      icon: <SquareCheckBig size={16} />,
      hint: selectMode ? 'Esc' : undefined,
      disabled: !pageId || (!linesHere && !selectMode) ? 'No tasks on this page' : false,
      run: () => (selectMode ? noteSelection.clear() : pageId && noteSelection.startSelectMode(pageId)),
    },
    {
      key: 'selectAll',
      group: 2,
      label: 'Select all tasks on page',
      icon: <CheckCheck size={16} />,
      hint: keyLabel(MOD, SHIFT, 'A'),
      disabled: !pageId || !linesHere ? 'No tasks on this page' : false,
      run: () => {
        if (pageId) noteSelection.selectAll(pageId);
      },
    },
    {
      key: 'subtask',
      group: 3,
      label: 'Add subtask',
      icon: <ListTree size={16} />,
      disabled: readOnly || noLine || (subtask ? 'A subtask can’t have subtasks' : false),
      run: () => line && addSubtaskAt(line.editor, line.pos),
    },
    {
      key: 'checklist',
      group: 3,
      label: subtask ? 'Make checklist item' : 'Add checklist',
      icon: subtask ? <ListChecks size={16} /> : <ListPlus size={16} />,
      disabled: readOnly || noLine,
      run: () => line && (subtask ? makeChecklistItemAt(line.editor, line.pos) : addChecklistAt(line.editor, line.pos)),
    },
    {
      key: 'cut',
      group: 4,
      label: 'Cut',
      icon: <Scissors size={16} />,
      hint: keyLabel(MOD, 'X'),
      disabled: readOnly || none,
      run: done(() => (picked || !line ? cutTasks(targets()) : cutTasks([line.id], lineClipOf(line.editor, line.node, line.id)))),
    },
    {
      key: 'copy',
      group: 4,
      label: 'Copy',
      icon: <Copy size={16} />,
      hint: keyLabel(MOD, 'C'),
      disabled: none,
      run: done(() => (picked || !line ? copyTasks(targets()) : copyTasks([line.id], lineClipOf(line.editor, line.node, line.id)))),
    },
    {
      key: 'paste',
      group: 4,
      label: 'Paste task',
      icon: <ClipboardPaste size={16} />,
      hint: keyLabel(MOD, 'V'),
      disabled: readOnly || (!canPaste ? 'Cut or copy a task first' : !line && !ed ? 'Click in the page where it should go' : false),
      run: () => {
        const clip = useTaskClip.getState().clip;
        if (!clip) return;
        if (line && task) pasteAfterLine(line.editor, task, clip);
        else if (ed) {
          const o = clipboardOptionsOf(ed);
          if (o) pastePayload(ed, clip, o);
        }
      },
    },
    {
      key: 'link',
      group: 4,
      label: picked > 1 ? 'Copy links' : 'Copy link',
      icon: <Link2 size={16} />,
      disabled: none,
      run: done(() => copyTaskLinks(targets())),
    },
    {
      key: 'free',
      group: 5,
      label: 'Break free from page',
      icon: <Link2Off size={16} />,
      disabled: readOnly || none,
      run: done(() => void detachTasks(targets())),
    },
    {
      key: 'move',
      group: 5,
      label: 'Move to page…',
      icon: <FolderInput size={16} />,
      disabled: readOnly || none,
      run: done(() => openPlaceDialog(targets(), 'page')),
    },
    {
      key: 'completed',
      group: 6,
      label: 'Show completed tasks',
      icon: <Eye size={16} />,
      checked: !hideDone,
      disabled: pageId ? false : 'Open a page first',
      run: () => pageId && setHideDone(pageId, !hideDone),
    },
    {
      key: 'open',
      group: 7,
      label: 'Open in Tasks',
      icon: <ListTodo size={16} />,
      disabled: pageId && wsId ? false : 'Open a page first',
      run: () => pageId && wsId && navigate(`/w/${wsId}/tasks/all?page=${encodeURIComponent(pageId)}`),
    },
  ];
}

/** Separators between groups. */
function withSeparators<T>(items: TaskMenuItem[], item: (i: TaskMenuItem) => T, sep: (key: string) => T): T[] {
  const out: T[] = [];
  items.forEach((i, n) => {
    if (n && items[n - 1].group !== i.group) out.push(sep(`sep-${i.key}`));
    out.push(item(i));
  });
  return out;
}

/** The ribbon's Task menu (inside its ToolbarMenu: presses keep the editor's selection). */
export function RibbonTaskMenu({ editor, pageId, canEdit, close }: { editor: Editor | null; pageId: string | null; canEdit: boolean; close: () => void }) {
  const items = useTaskMenu(editor, pageId, canEdit);
  return (
    <div className="rb-task-menu" role="menu" aria-label="Task">
      {withSeparators(
        items,
        (i) => (
          <button
            key={i.key}
            type="button"
            role={i.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={i.checked}
            className={`tb-pop-item rb-task-item rb-task-${i.key}`}
            aria-disabled={i.disabled ? true : undefined}
            title={i.disabled || undefined}
            onClick={() => {
              if (i.disabled) return;
              close();
              i.run();
            }}
          >
            <span className="tb-pop-icon" aria-hidden>
              {i.icon}
            </span>
            <span className="tb-pop-text">{i.label}</span>
            {i.checked !== undefined && <span className={`rb-task-check ${i.checked ? 'is-on' : ''}`} aria-hidden>✓</span>}
            {i.hint && (
              <kbd className="tb-pop-key" aria-hidden>
                {i.hint}
              </kbd>
            )}
          </button>
        ),
        (key) => <div key={key} className="tb-pop-sep" role="separator" />,
      )}
    </div>
  );
}

/** The same items in a phone's menu (the page's ⋯ menu): no shortcuts on a phone. */
export function TaskMenuItems({ editor, pageId, canEdit, heading }: { editor: Editor | null; pageId: string; canEdit: boolean; heading?: ReactNode }) {
  const items = useTaskMenu(editor, pageId, canEdit);
  return (
    <div role="group" aria-label="Tasks" className="task-menu-items">
      {heading}
      {withSeparators(
        items,
        (i) => (
          <MenuItem key={i.key} icon={i.icon} checked={i.checked} disabled={!!i.disabled} onSelect={i.run}>
            {i.label}
          </MenuItem>
        ),
        (key) => <MenuSeparator key={key} />,
      )}
    </div>
  );
}
