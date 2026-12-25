// "taskRef" — a block node that embeds a live task inside a note.
// The node stores only the task id; the task itself lives in the database and
// the app store, so it stays in sync with the Tasks dashboard everywhere.
import { Extension, Node, mergeAttributes, type Editor, type JSONContent } from '@tiptap/core';
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { NodeSelection, Selection, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import type { Node as PMNode } from '@tiptap/pm/model';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Copy,
  CornerDownRight,
  GripVertical,
  Link2,
  Link2Off,
  ListChecks,
  ListPlus,
  ListTree,
  Maximize2,
  FileX2,
  Flag,
  MoreHorizontal,
  Scissors,
  Tag as TagIcon,
  SquareCheck,
  SquareCheckBig,
  Trash2,
  ArrowUpLeft,
} from 'lucide-react';
import { canRestoreDeletedFromPage, restoreDeletedFromPage } from '../store/tasks.ts';
import { deleteTask, newTaskId, toggleTask, ui, updateTask, useStore, createTask, toast as toastLocal } from '../store.ts';
import { useAnyTask } from '../components/sharing/sharedPages.ts';
import { AssigneeChip, DueChip, PRIORITY_COLORS, PriorityMenu, TaskCheckbox } from '../components/TaskControls.tsx';
import { TaskLineTags, TaskTagsPopover } from '../components/Labels.tsx';
import { t as tr } from '../i18n/index.ts';
import { Dropdown, MenuItem, MOD, SHIFT, keyLabel } from '../components/ui.tsx';
import { useIsCut, readClipboardEvent, cutTasks, copyTasks, copyTaskLinks, pasteTasks } from '../store/taskClipboard.ts';
import { detachTasks, promoteTasks } from '../store/taskPlacement.ts';
import { deleteTasksWithUndo } from '../store/tasks.ts';
import { noteSelection, startDragSelect, useIsPicked, useNoteSelection } from './noteTaskSelection.ts';
import { clipboardOptionsOf } from './taskClipboard.ts';
import { parseQuickAdd } from '../../shared/quickadd.ts';
import { resolveMember } from '../components/TaskRow.tsx';
import type { Priority, Task, TaskPatch } from '../../shared/types.ts';
import type { TaskClipPayload } from '../lib/taskClip.ts';
import { markCreatedHere } from './undoTasks.ts';
import { canInsertTask, pageIdOf, tasksAllowedOn } from './taskGate.ts';
import { listItemAt } from './smartLists.ts';
import { hiddenIn } from './hiddenLines.ts';
import {
  addChecklistToTask,
  convertTransaction,
  exitEmptyLastChild,
  shownSelection,
  shownSibling,
  firstLineOfTask,
  indentIntoTask,
  liftOutOfTask,
  indentTask,
  outdentTask,
  shiftTabBlock,
  tabBlock,
  unwrapTask,
} from './taskChildren.ts';

import { enterCopySettings } from './taskEnter.ts';

export interface TaskRefOptions {
  pageId: string;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    taskRef: {
      /** Insert a new task (optionally with a title) at the selection. */
      insertTask: (title?: string, patch?: TaskPatch) => ReturnType;
      /** Turn the current line into a task. */
      convertBlockToTask: () => ReturnType;
      /**
       * Turn the current line, or every line in the selection, into tasks.
       * Lines in bullet/numbered/check lists are flattened; checked items become done tasks;
       * images, tables, code and other non-text blocks in the selection are kept as they are.
       * Use `convertToTasks(editor)` to also get the new task ids.
       */
      convertToTask: () => ReturnType;
    };
  }
}

/** Task ids that should grab focus when their node view mounts. */
let pendingFocus: string | null = null;
/** Tasks created empty in this session: natural-language parsing applies to their first title. */
const freshTasks = new Set<string>();

function newTask(pageId: string, title = '', patch: TaskPatch = {}): string {
  const id = newTaskId();
  markCreatedHere(id);
  const me = useStore.getState().user?.id ?? null;
  if (!title) freshTasks.add(id);
  const { status, ...rest } = patch;
  const created = createTask({ id, title, pageId, assigneeId: me, ...rest });
  // Creation always starts open; a checked checklist item becomes a completed task.
  if (status === 'done') void created.then((t) => t && toggleTask(id));
  return id;
}

/**
 * A new task like `taskId` (same title, assignee, dates, priority, tags and status), for a box pasted
 * onto `pageId`. Null when the task isn't known here (the reference is kept as it was).
 */
export function cloneTask(pageId: string, taskId: string): string | null {
  const src = useStore.getState().tasks[taskId];
  if (!src) return null;
  const { title, description, status, priority, dueDate, dueTime, recurrence, assigneeId, teamId, tagIds } = src;
  return newTask(pageId, title, { description, status, priority, dueDate, dueTime, recurrence, assigneeId, teamId, tagIds });
}

export const TaskRef = Node.create<TaskRefOptions>({
  name: 'taskRef',
  group: 'block',
  // The task's notes: bullets, numbered lists, paragraphs and nested task blocks (its subtasks), indented under it
  // like the lines under a OneNote To Do tag (./taskChildren.ts). Optional, so a page saved before notes existed
  // loads as it was; an older app that doesn't know about them keeps them in the shared doc (it only hides them).
  content: 'block*',
  // Typing, Backspace and Delete never merge a line into or out of a task by accident: Tab / Shift+Tab move lines.
  isolating: true,
  draggable: true,
  selectable: true,

  addOptions() {
    return { pageId: '' };
  },

  addAttributes() {
    return {
      taskId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-task-id'),
        renderHTML: (attrs) => ({ 'data-task-id': attrs.taskId }),
      },
    };
  },

  parseHTML() {
    // The notes are in their own element; anything else inside (a copied task's "[ ] title" line) is not content.
    return [
      {
        tag: 'div[data-type="task-ref"]',
        contentElement: (dom: HTMLElement) => dom.querySelector(':scope > [data-task-children]') ?? dom.ownerDocument.createElement('div'),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-type': 'task-ref' }), ['div', { 'data-task-children': '' }, 0]];
  },

  // Markdown export: a checklist line with the live task's state, due date and priority; its notes indented under it.
  renderMarkdown(node, h) {
    const t = useStore.getState().tasks[node.attrs?.taskId as string];
    const kids = (node.content ?? []).map((c) => h.renderChildren([c])).join('\n').trim();
    if (!t) return kids; // never lose the notes, even when the task can't be shown
    const extras = [t.dueDate ? `📅 ${t.dueDate}${t.dueTime ? ` ${t.dueTime}` : ''}` : '', t.priority < 4 ? `p${t.priority}` : ''].filter(Boolean).join(' ');
    const line = `- [${t.status === 'done' ? 'x' : ' '}] ${t.title}${extras ? ` ${extras}` : ''}`;
    return kids ? `${line}\n${kids.replace(/^(?=.)/gm, '  ')}` : line;
  },

  // Plain-text clipboard / export: the task's line (when the range starts at or before it), then its notes in the range.
  renderText(props) {
    // Tiptap passes the range being serialised (getTextBetween), though its type doesn't say so.
    const { node, pos, range } = props as typeof props & { range?: { from: number; to: number } };
    return taskText(node, pos, range);
  },

  addNodeView() {
    return ReactNodeViewRenderer(TaskRefView, {
      // The task line's own inputs and buttons handle their events; the notes under it are ordinary editor content.
      stopEvent: ({ event }) => {
        const el = event.target as HTMLElement | null;
        if (!el || event.type === 'dragstart') return false;
        if (el.closest('.popover')) return true;
        const row = el.closest('.task-ref-inner');
        if (!row) return false;
        // A plain press anywhere on the task's row (beside or under its title) is the row's own (TaskRefView puts the
        // caret in the title): the editor must not make it a node selection. The grip still drags the line.
        if (event.type === 'mousedown' && isPlainPress(event as MouseEvent) && !el.closest('.drag-handle') && row.querySelector(':scope > .task-ref-title')) return true;
        return !!el.closest('input, textarea, button, a');
      },
    });
  },

  addCommands() {
    return {
      insertTask:
        (title = '', patch = {}) =>
        ({ chain }) => {
          if (!tasksAllowedOn(this.options.pageId)) return false;
          const id = newTask(this.options.pageId, title, patch);
          pendingFocus = id;
          return chain().insertContent({ type: this.name, attrs: { taskId: id } }).run();
        },
      // Both run after the current transaction (they create tasks and may lift list items,
      // which takes several steps); see convertToTasks() for a synchronous version.
      convertToTask:
        () =>
        ({ editor, dispatch }) => {
          if (!canConvert(editor)) return false;
          if (dispatch) queueMicrotask(() => convertToTasks(editor));
          return true;
        },
      convertBlockToTask:
        () =>
        ({ editor, dispatch }) => {
          if (!canConvert(editor)) return false;
          if (dispatch) queueMicrotask(() => convertLine(editor));
          return true;
        },
    };
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () => convertToTasks(this.editor).length > 0 || canConvert(this.editor),
    };
  },

  addExtensions() {
    return [TaskChildrenKeys];
  },
});

/** "[ ] title" / "[x] title" of a task id, from the live task. */
const taskLineText = (id: string) => {
  const t = useStore.getState().tasks[id];
  return `[${t?.status === 'done' ? 'x' : ' '}] ${t?.title ?? ''}`;
};

/** Plain text of a task block within `range` (document positions; the whole block without one): its line, then its notes. */
export function taskText(node: PMNode, pos: number, range?: { from: number; to: number }): string {
  const from = range ? range.from : pos;
  const to = range ? range.to : pos + node.nodeSize;
  const lines: string[] = [];
  const walk = (n: PMNode, at: number, depth: number) => {
    if (at + n.nodeSize <= from || at >= to) return;
    if (n.type.name === 'taskRef') {
      if (from <= at) lines.push('  '.repeat(depth) + taskLineText(n.attrs.taskId as string));
      n.forEach((c, offset) => walk(c, at + 1 + offset, depth + 1));
    } else if (n.isTextblock) {
      const start = Math.max(0, Math.max(from, at + 1) - (at + 1));
      const end = Math.max(start, Math.min(to, at + n.nodeSize - 1) - (at + 1));
      lines.push('  '.repeat(depth) + n.textBetween(start, end, '\n', (leaf) => (leaf.type.name === 'hardBreak' ? '\n' : '')));
    } else if (!n.isLeaf) n.forEach((c, offset) => walk(c, at + 1 + offset, depth));
  };
  walk(node, pos, 0);
  return lines.join('\n');
}

/** Focus a task's title (caret at the end), e.g. going up out of its first note line. */
export function focusTaskTitle(view: EditorView, taskPos: number): boolean {
  const dom = view.nodeDOM(taskPos) as HTMLElement | null;
  const input = dom?.querySelector<HTMLTextAreaElement>('textarea.task-ref-title');
  if (!input) return false;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  return true;
}

/** After its line moved (Tab, Shift+Tab, Backspace at its start): the caret back in the task's title, where it was. */
function refocusTitle(view: EditorView, taskId: string, caret: number) {
  const place = () => {
    const input = view.dom.querySelector<HTMLTextAreaElement>(`[data-task-id="${CSS.escape(taskId)}"] textarea.task-ref-title`);
    if (!input) return false;
    input.focus();
    input.setSelectionRange(caret, caret);
    return true;
  };
  // The moved line's view is drawn again by React: once it is there, the title gets the caret.
  let tries = 0;
  const again = () => {
    if (!place() || (document.activeElement?.closest('[data-task-id]') as HTMLElement | null)?.dataset.taskId !== taskId) {
      if (++tries < 10) requestAnimationFrame(again);
    }
  };
  requestAnimationFrame(again);
}

/**
 * Backspace (-1) at a line's start or Delete (1) at its end, with a hidden completed task next to the line. Left to the
 * editor, the key selects that task and the next press deletes it: a task nobody can see. Here the key acts on the lines
 * on screen: Backspace takes an empty line away and goes to the shown line above (the title, for a task's note line with
 * only hidden lines above it); otherwise it does nothing.
 */
function besideHiddenTask(editor: Editor, dir: -1 | 1): boolean {
  const { state, view } = editor;
  const { $from, empty } = state.selection;
  if (!empty || !editor.isEditable || !$from.parent.isTextblock || $from.depth < 1) return false;
  if ($from.parentOffset !== (dir === -1 ? 0 : $from.parent.content.size)) return false;
  const hidden = hiddenIn(view);
  const $line = state.doc.resolve($from.before());
  const i = $line.index() + dir;
  if (i < 0 || i >= $line.parent.childCount) return false;
  const next = $line.parent.child(i);
  if (!hidden(next, dir === -1 ? $line.pos - next.nodeSize : $from.after())) return false;
  if (dir === 1 || $from.parent.content.size || $from.parent.type.name !== 'paragraph') return true;
  const above = shownSibling($line, -1, hidden);
  const inTask = $line.parent.type.name === 'taskRef';
  if (!above && !inTask) return true;
  const tr = state.tr.delete($from.before(), $from.after());
  if (above) {
    const sel =
      !above.node.isTextblock && NodeSelection.isSelectable(above.node)
        ? NodeSelection.create(tr.doc, above.pos)
        : Selection.near(tr.doc.resolve(above.pos + above.node.nodeSize), -1);
    view.dispatch(tr.setSelection(sel).scrollIntoView());
  } else {
    view.dispatch(tr);
    focusTaskTitle(view, $line.before());
  }
  return true;
}

/**
 * Keys for the notes under tasks (./taskChildren.ts). Ahead of smartLists (priority 200), which keeps Tab and
 * Shift+Tab inside lists: Tab on the first line of a list right below a task moves the list in.
 */
const TaskChildrenKeys = Extension.create({
  name: 'taskChildrenKeys',
  priority: 300,
  addKeyboardShortcuts() {
    const run = (fn: (state: EditorState, dispatch: (tr: Transaction) => void) => boolean) => () =>
      this.editor.isEditable && fn(this.editor.state, this.editor.view.dispatch);
    return {
      Tab: () => this.editor.isEditable && indentLineIntoTask(this.editor),
      'Shift-Tab': run((state, dispatch) => !listItemAt(this.editor) && liftOutOfTask(state, shiftTabBlock(state), dispatch)),
      Enter: run((state, dispatch) => exitEmptyLastChild(state, dispatch, hiddenIn(this.editor.view))),
      // Backspace at the start of a task's first note line: an empty line goes; either way the caret goes up to the title.
      Backspace: () => {
        if (besideHiddenTask(this.editor, -1)) return true;
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || !this.editor.isEditable || $from.parentOffset !== 0 || $from.depth < 2) return false;
        const t = $from.depth - 1;
        if ($from.node(t).type.name !== 'taskRef' || $from.index(t) !== 0) return false;
        const taskPos = $from.before(t);
        if (!$from.parent.content.size && $from.parent.type.name === 'paragraph') view.dispatch(state.tr.delete($from.before(), $from.after()));
        focusTaskTitle(view, taskPos);
        return true;
      },
      Delete: () => besideHiddenTask(this.editor, 1),
      ArrowUp: () => {
        const { state, view } = this.editor;
        const { $from, empty } = state.selection;
        if (!empty || !$from.parent.isTextblock || !view.endOfTextblock('up')) return false;
        const t = firstLineOfTask($from);
        return t > 0 && focusTaskTitle(view, $from.before(t));
      },
    };
  },
});

/** A left press without modifiers (a Ctrl/Cmd or Shift press on a task line keeps its own meaning). */
const isPlainPress = (e: MouseEvent) => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey;

type CaretApi = {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: unknown; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/**
 * The caret offset in a textarea's text for a press at (x, y), which may be outside the textarea: right of it is the
 * end; otherwise the point is brought inside its text box and measured on a copy of the text laid out the same way.
 */
function caretOffsetAt(ta: HTMLTextAreaElement, x: number, y: number): number {
  const len = ta.value.length;
  const r = ta.getBoundingClientRect();
  if (!len || x >= r.right) return len;
  const cs = getComputedStyle(ta);
  const px = (v: string) => parseFloat(v) || 0;
  const left = r.left + px(cs.borderLeftWidth) + px(cs.paddingLeft);
  const right = r.right - px(cs.borderRightWidth) - px(cs.paddingRight);
  const top = r.top + px(cs.borderTopWidth) + px(cs.paddingTop);
  const bottom = r.bottom - px(cs.borderBottomWidth) - px(cs.paddingBottom);
  const cx = Math.min(Math.max(x, left + 1), right - 1);
  const cy = Math.min(Math.max(y, top + 1), bottom - 1);
  const mirror = document.createElement('div');
  const copied = [
    'boxSizing', 'fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariant', 'letterSpacing', 'wordSpacing', 'lineHeight',
    'textTransform', 'textIndent', 'tabSize', 'whiteSpace', 'overflowWrap', 'wordBreak',
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
  ] as const;
  for (const k of copied) mirror.style[k] = cs[k];
  Object.assign(mirror.style, {
    position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`,
    margin: '0', borderStyle: 'solid', borderColor: 'transparent', overflow: 'hidden', opacity: '0', zIndex: '2147483647',
  });
  const text = document.createTextNode(ta.value);
  mirror.appendChild(text);
  document.body.appendChild(mirror);
  let at: number | undefined;
  try {
    const d = document as unknown as CaretApi;
    const p = d.caretPositionFromPoint?.(cx, cy);
    if (p && p.offsetNode === text) at = p.offset;
    else {
      const rg = d.caretRangeFromPoint?.(cx, cy);
      if (rg && rg.startContainer === text) at = rg.startOffset;
    }
  } finally {
    mirror.remove();
  }
  return Math.min(at ?? (x <= left ? 0 : len), len);
}

function TaskRefView({ node, editor, getPos, selected }: ReactNodeViewProps) {
  const id = node.attrs.taskId as string;
  const task = useAnyTask(id); // own workspace, or a page shared from another one (#98)
  const loaded = useStore((s) => s.tasksLoaded);
  const members = useStore((s) => s.members);
  const me = useStore((s) => s.user?.id ?? '');
  // Tasks are edited by members (not viewers) of the task's workspace: someone editing the page
  // through a page share from outside the workspace sees its tasks read-only (#98).
  const taskRole = useStore((s) => (task ? s.workspaces.find((w) => w.id === task.workspaceId)?.role : undefined));
  // A task living on this very page is the page's content: whoever may edit the page may edit it,
  // through a page share from outside the workspace too (#98 follow-up). Tasks living elsewhere
  // and only referenced here need membership of their workspace.
  const editable = editor.isEditable && ((!!taskRole && taskRole !== 'viewer') || (!!task?.pageId && task.pageId === pageIdOf(editor)));
  const metaRef = useRef<HTMLDivElement>(null);
  const [tagsOpen, setTagsOpen] = useState(false);
  const sameWs = useStore((s) => !!task && s.wsId === task.workspaceId);
  const [title, setTitleState] = useState(task?.title ?? '');
  // The latest title, readable synchronously: Escape/arrows commit and then blur the input
  // in the same tick, and the blur's commit must see the cleaned-up title, not the raw text
  // from this render's closure (BUG-5).
  const titleRef = useRef(title);
  const setTitle = (v: string) => {
    titleRef.current = v;
    setTitleState(v);
  };
  const inputRef = useRef<HTMLTextAreaElement>(null);
  useAutoHeight(inputRef, title);
  const focused = useRef(false);

  useEffect(() => {
    if (task && !focused.current) setTitle(task.title);
  }, [task?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (pendingFocus === id && inputRef.current) {
      pendingFocus = null;
      inputRef.current.focus();
    }
  });

  // Debounced save while typing so collaborators see the title evolve.
  useEffect(() => {
    if (!task || !focused.current || title === task.title || freshTasks.has(id)) return;
    const t = setTimeout(() => void updateTask(id, { title }, { silent: true }), 600);
    return () => clearTimeout(t);
  }, [title]); // eslint-disable-line react-hooks/exhaustive-deps

  const [collapsed, setCollapsedState] = useState(() => isCollapsed(id));
  const setCollapsed = (v: boolean) => {
    setCollapsedState(v);
    rememberCollapsed(id, v);
  };
  useEffect(() => {
    const onUnfold = (e: Event) => (e as CustomEvent<string>).detail === id && setCollapsedState(false);
    window.addEventListener(UNFOLD_EVENT, onUnfold);
    return () => window.removeEventListener(UNFOLD_EVENT, onUnfold);
  }, [id]);
  const hasNotes = node.childCount > 0;
  // Task model phase 3: a cut line fades until pasted; bulk selection of lines (./noteTaskSelection.ts).
  const pageHere = pageIdOf(editor);
  const cut = useIsCut(id);
  const picked = useIsPicked(id);
  const selecting = useNoteSelection((s) => s.pageId === pageHere && (s.ids.size > 0 || s.mode));
  const selectMode = useNoteSelection((s) => s.pageId === pageHere && s.mode);
  const subIds = subtaskIdsOf(node);
  const subsDone = useStore((s) => subIds.filter((x) => s.tasks[x]?.status === 'done').length);
  const press = useRef<{ timer: number; fired: boolean } | null>(null);

  // A task deleted anywhere else takes its line off the page itself (on the server, server/taskTrash.ts). A line
  // left for a task this user can't see (or an old client's leftover) can be removed by hand; its notes stay.
  const removeLine = () => {
    const p = (typeof getPos === 'function' ? getPos() : undefined);
    if (p === undefined || !editor.isEditable || editor.state.doc.nodeAt(p)?.attrs.taskId !== id) return;
    editor.view.dispatch(unwrapTask(editor.state.tr, p, []));
  };
  // Its line was deleted (which moved the task to Trash) and has come back (Ctrl+Z, a text box's Undo): so does the task.
  useEffect(() => {
    if (!task && editor.isEditable && canRestoreDeletedFromPage(id)) restoreDeletedFromPage(id);
  }, [task, id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!task) {
    return (
      <NodeViewWrapper className={`task-ref is-missing ${selected ? 'is-selected' : ''}`} data-task-id={id}>
        <div contentEditable={false} className="task-ref-inner">
          <span className="drag-handle" data-drag-handle>
            <GripVertical size={14} />
          </span>
          <FileX2 size={15} className="muted" />
          <span className="muted small">{loaded ? 'This task was deleted or is not visible to you.' : 'Loading task…'}</span>
          {loaded && editor.isEditable && (
            <button type="button" className="btn-ghost btn-sm" onClick={removeLine} title={hasNotes ? 'The notes under it stay on the page' : undefined}>
              Remove from page
            </button>
          )}
        </div>
        <NodeViewContent className="task-ref-children" />
      </NodeViewWrapper>
    );
  }

  const pos = () => (typeof getPos === 'function' ? getPos() : undefined);

  /** The (empty) task becomes an ordinary empty line in its place; the notes under it stay, below that line. */
  const toPlainLine = (p: number) => {
    void deleteTask(id);
    const tr = unwrapTask(editor.state.tr, p, [editor.state.schema.nodes.paragraph.create()]);
    tr.setSelection(TextSelection.create(tr.doc, p + 1));
    editor.view.dispatch(tr.scrollIntoView());
    editor.view.focus();
  };

  const commit = () => {
    const trimmed = titleRef.current.trim();
    if (freshTasks.has(id) && trimmed) {
      freshTasks.delete(id);
      const p = parseQuickAdd(trimmed);
      const patch: TaskPatch = { title: p.title || trimmed };
      if (p.dueDate) patch.dueDate = p.dueDate;
      if (p.dueTime) patch.dueTime = p.dueTime;
      if (p.priority) patch.priority = p.priority;
      if (p.recurrence) patch.recurrence = p.recurrence;
      const a = p.assignee ? resolveMember(p.assignee, members, me) : undefined;
      if (a) patch.assigneeId = a;
      else if (p.assignee) patch.title = trimmed.replace(/\s+/g, ' ');
      setTitle(patch.title!);
      void updateTask(id, patch, { silent: true });
    } else if (trimmed !== task.title) {
      void updateTask(id, { title: trimmed }, { silent: true });
    }
  };

  const focusEditorAt = (dir: 1 | -1) => {
    const p = pos();
    if (p === undefined) return;
    // Down goes to the first note line under the task (when they show), else past it.
    const target = dir === 1 ? (hasNotes && !collapsed ? p + 1 : p + node.nodeSize) : p;
    const { state, view } = editor;
    const sel = shownSelection(state.doc, target, dir, hiddenIn(view));
    view.dispatch(state.tr.setSelection(sel).scrollIntoView());
    view.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!editable && (e.key === 'Enter' || e.key === 'Backspace')) return; // they'd create or delete tasks
    const p = pos();
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      commit();
      if (p === undefined) return;
      if (!title.trim()) {
        // Empty task + Enter = leave task mode (like a checklist); its notes stay, under the new line.
        toPlainLine(p);
        return;
      }
      if (hasNotes) {
        // A task with notes: Enter starts a new first note line (a new point when they start with a list).
        if (collapsed) setCollapsed(false);
        const first = node.firstChild!;
        const { schema } = editor.state;
        const tr = editor.state.tr;
        if ((first.type.name === 'bulletList' || first.type.name === 'orderedList') && schema.nodes.listItem) {
          tr.insert(p + 2, schema.nodes.listItem.create(null, schema.nodes.paragraph.create()));
          tr.setSelection(TextSelection.create(tr.doc, p + 4));
        } else {
          tr.insert(p + 1, schema.nodes.paragraph.create());
          tr.setSelection(TextSelection.create(tr.doc, p + 2));
        }
        editor.view.dispatch(tr.scrollIntoView());
        editor.view.focus();
        return;
      }
      // The new task inherits this one's assignee, tags, team, priority and due date/time (in the same create call).
      const { members, tags, teams, tasks } = useStore.getState();
      const newId = newTask(
        editor.extensionManager.extensions.find((x) => x.name === 'taskRef')!.options.pageId,
        '',
        enterCopySettings(tasks[id], { members, tags, teams }),
      );
      pendingFocus = newId;
      editor.chain().insertContentAt(p + node.nodeSize, { type: 'taskRef', attrs: { taskId: newId } }).run();
    } else if (e.key === 'Backspace' && p !== undefined && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0 && outdentTask(editor.state, p)) {
      // Backspace at the start of a nested task's title: one level out (never deletes it), like Shift+Tab.
      e.preventDefault();
      commit();
      outdentTask(editor.state, p, editor.view.dispatch, hiddenIn(editor.view));
      refocusTitle(editor.view, id, 0);
    } else if (e.key === 'Backspace' && !title && p !== undefined) {
      e.preventDefault();
      // Backspace in an empty task turns it into an ordinary empty line in its place (like a
      // checklist item), so you can switch between tasks and text without leaving the spot.
      toPlainLine(p);
    } else if (e.key === 'Tab' && editable && p !== undefined && !e.altKey && !e.ctrlKey && !e.metaKey) {
      // Tab: one level in, under the line above (a subtask of the task just above it; under a bullet list's last
      // item). Shift+Tab: one level out (out of a task's notes or a bullet's item). Same from a task nested in a bullet.
      const { state } = editor;
      const move = e.shiftKey ? outdentTask : indentTask;
      const hidden = hiddenIn(editor.view);
      e.preventDefault(); // stays in the title even when there's nothing to do (no jump out of the page)
      if (!move(state, p, undefined, hidden)) return;
      commit();
      const caret = e.currentTarget.selectionStart ?? 0;
      if (!e.shiftKey) unfoldAbove(editor, p);
      move(state, p, editor.view.dispatch, hidden);
      refocusTitle(editor.view, id, caret);
    } else if (e.key === 'ArrowDown' || (e.key === 'Escape' && !e.defaultPrevented)) {
      e.preventDefault();
      commit();
      focusEditorAt(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      commit();
      focusEditorAt(-1);
    } else if (e.key === 'ArrowLeft' && e.currentTarget.selectionStart === 0 && e.currentTarget.selectionEnd === 0) {
      e.preventDefault();
      commit();
      focusEditorAt(-1);
    } else if (e.key === 'ArrowRight' && e.currentTarget.selectionStart === title.length) {
      e.preventDefault();
      commit();
      focusEditorAt(1);
    }
  };

  const done = task.status === 'done';
  /** This line's notes and place, for a cut or copy from its menu. */
  const lineClip = () => lineClipOf(editor, node, id);
  const toChecklistItem = () => {
    const p = pos();
    if (p !== undefined) makeChecklistItemAt(editor, p);
  };
  return (
    <NodeViewWrapper
      className={`task-ref ${done ? 'is-done' : ''} ${selected ? 'is-selected' : ''} ${hasNotes ? 'has-notes' : ''} ${hasNotes && collapsed ? 'is-collapsed' : ''} ${cut ? 'is-cut' : ''} ${picked ? 'is-picked' : ''} ${selecting ? 'is-selecting' : ''} ${task.parentId ? 'is-subtask' : ''} ${selectMode ? 'is-select-mode' : ''}`}
      data-task-id={id}
    >
      <div
        contentEditable={false}
        className="task-ref-inner"
        role="group"
        aria-label={`Task: ${task.title || 'untitled'}${done ? ', done' : ''}${cut ? ', cut' : ''}${picked ? ', selected' : ''}`}
        onMouseDown={(e) => {
          // A plain press on the row beside, above or under the title (its gutter, the gaps, the strip below a short
          // title): the caret goes in the title at that point, in one click. Controls keep their own presses.
          const el = e.target as HTMLElement;
          const ta = inputRef.current;
          if (!ta || !editable || selectMode || !isPlainPress(e.nativeEvent) || el === ta) return;
          if (el.closest('.task-check, button, a, input, textarea, select, .drag-handle, .task-ref-meta, .popover, .task-ref-pick')) return;
          e.preventDefault();
          const at = caretOffsetAt(ta, e.clientX, e.clientY);
          ta.focus({ preventScroll: true });
          ta.setSelectionRange(at, at);
        }}
        onPointerDownCapture={(e) => {
          // Ctrl/Cmd or Shift on the tick box selects instead of completing; dragging from there selects the lines passed over.
          const el = e.target as HTMLElement;
          if (e.button === 0 && el.closest('.task-check') && (e.ctrlKey || e.metaKey || e.shiftKey)) startDragSelect(pageHere, id, e);
        }}
        onClickCapture={(e) => {
          const el = e.target as HTMLElement;
          if (el.closest('.task-ref-pick, .popover')) return;
          if (press.current?.fired) {
            press.current = null;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          const onTick = !!el.closest('.task-check');
          if ((onTick && (e.ctrlKey || e.metaKey || e.shiftKey)) || selectMode) {
            e.preventDefault();
            e.stopPropagation();
            if (e.shiftKey) noteSelection.extendTo(pageHere, id);
            else noteSelection.toggle(pageHere, id);
          }
        }}
        onTouchStart={(e) => {
          // Phone: long-press a line to start selecting lines (round checks; taps toggle).
          if (e.touches.length !== 1 || (e.target as HTMLElement).closest('.task-ref-meta')) return;
          const timer = window.setTimeout(() => {
            if (!press.current) return;
            press.current.fired = true;
            (document.activeElement as HTMLElement | null)?.blur?.();
            navigator.vibrate?.(10);
            if (!selectMode) noteSelection.enterMode(pageHere, id);
          }, 480);
          press.current = { timer, fired: false };
        }}
        onTouchMove={() => {
          if (press.current && !press.current.fired) {
            clearTimeout(press.current.timer);
            press.current = null;
          }
        }}
        onTouchEnd={(e) => {
          if (!press.current) return;
          clearTimeout(press.current.timer);
          if (press.current.fired) e.preventDefault(); // no click, no keyboard: the line is selected
          else press.current = null;
        }}
      >
        {editable && (
          <span className="drag-handle" data-drag-handle title="Drag to move" aria-hidden="true">
            <GripVertical size={14} />
          </span>
        )}
        {hasNotes && (
          // Fold the notes away, OneNote style: left of the circle, in the margin, so the line stays aligned with
          // tasks without notes. Remembered in this browser; collaborators keep their own view.
          <button
            type="button"
            className="icon-btn btn-ghost task-ref-fold"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Show the notes under this task' : 'Hide the notes under this task'}
            title={collapsed ? 'Show notes' : 'Hide notes'}
            onClick={() => setCollapsed(!collapsed)}
          >
            {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
          </button>
        )}
        {/* Select mode ("Select tasks", a long-press): no box; the whole line is the target and a picked line shows the
            accent wash, with its round tick left as it is. A Ctrl/Shift selection outside the mode keeps the box. */}
        {selecting && !selectMode && (
          <button
            type="button"
            role="checkbox"
            aria-checked={picked}
            aria-label={picked ? 'Unselect task' : 'Select task'}
            title="Select (Shift-click for a range, drag down for more)"
            className={`task-ref-pick ${picked ? 'is-on' : ''}`}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.stopPropagation();
              if (e.shiftKey) noteSelection.extendTo(pageHere, id);
              else noteSelection.toggle(pageHere, id);
              if (!picked) startDragSelect(pageHere, id, e);
            }}
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden>
              <path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
        <TaskCheckbox task={task} onToggle={() => toggleTask(id)} disabled={!editable} />
        <textarea
          ref={inputRef}
          rows={1}
          className="task-ref-title"
          data-value={title} // textareas have no value attribute; tests and styles can match the title here
          aria-label="Task title"
          value={title}
          placeholder="Task name — e.g. “Draft agenda tomorrow p2 @sam”"
          readOnly={!editable || selectMode}
          // Selection mode: a press on the title picks the line (the click handler above), it doesn't start typing.
          onMouseDown={(e) => selectMode && e.preventDefault()}
          onChange={(e) => setTitle(e.target.value)}
          onFocus={() => (focused.current = true)}
          onBlur={() => {
            focused.current = false;
            commit();
          }}
          onKeyDown={onKeyDown}
          onPaste={(e) => {
            // Tasks cut or copied (ours): they go right after this line (moved or copied), not into the title.
            const clip = readClipboardEvent(e.clipboardData);
            if (clip && clip.op !== 'link' && editable && pasteAfterLine(editor, task, clip)) {
              e.preventDefault();
              return;
            }
            // Pasting several lines: the first goes here, each other line becomes a task below.
            const lines = e.clipboardData.getData('text/plain').split(/\r?\n/).map((l) => l.replace(/^\s*([-*•]|\[[ x]?\]|\d+[.)])\s+/i, '').trim()).filter(Boolean);
            const p = pos();
            if (lines.length < 2 || p === undefined) return;
            e.preventDefault();
            const input = e.currentTarget;
            const next = title.slice(0, input.selectionStart ?? title.length) + lines[0] + title.slice(input.selectionEnd ?? title.length);
            setTitle(next);
            void updateTask(id, { title: next.trim() }, { silent: true });
            freshTasks.delete(id);
            const pageId = editor.extensionManager.extensions.find((x) => x.name === 'taskRef')!.options.pageId as string;
            const nodes = lines.slice(1).map((l) => ({ type: 'taskRef', attrs: { taskId: newTask(pageId, l) } }));
            editor.chain().insertContentAt(p + node.nodeSize, nodes).run();
          }}
        />
        <div className="task-ref-meta" ref={metaRef}>
          {hasNotes && collapsed && (
            <button type="button" className="chip chip-btn task-ref-fold-count" title="Show notes" onClick={() => setCollapsed(false)}>
              {noteCount(node)}
            </button>
          )}
          {subIds.length > 0 && (
            <span className={`chip task-ref-subs ${subsDone === subIds.length ? 'is-complete' : ''}`} title={`${subsDone} of ${subIds.length} subtasks done`} aria-label={`Subtasks ${subsDone} of ${subIds.length} done`}>
              <CornerDownRight size={12} aria-hidden="true" />
              {subsDone}/{subIds.length}
            </span>
          )}
          {(() => {
            const c = checklistCount(node);
            return c.total > 0 ? (
              <span className={`chip task-ref-checks ${c.done === c.total ? 'is-complete' : ''}`} title={`${c.done} of ${c.total} checklist items ticked`} aria-label={`Checklist ${c.done} of ${c.total} ticked`}>
                <SquareCheck size={12} aria-hidden="true" />
                {c.done}/{c.total}
              </span>
            ) : null;
          })()}
          {/* On a phone the line keeps the due date and the counts; the rest is in the task panel. */}
          <span className="task-ref-wide">
            <PriorityChip task={task} readOnly={!editable} onChange={(priority) => void updateTask(id, { priority })} />
          </span>
          <DueChip task={task} readOnly={!editable} onChange={(dueDate) => void updateTask(id, { dueDate })} />
          <span className="task-ref-wide">
            <AssigneeChip task={task} readOnly={!editable} onChange={(assigneeId) => void updateTask(id, { assigneeId })} />
          </span>
          <span className="task-ref-wide">
            <TaskLineTags task={task} editable={editable} />
          </span>
          {editable && (
            <button
              type="button"
              className="icon-btn btn-ghost task-ref-open task-ref-add-checklist"
              title="Add checklist (its items are not tasks)"
              aria-label="Add checklist under this task"
              onClick={() => {
                const p = pos();
                if (p === undefined) return;
                if (collapsed) setCollapsed(false);
                addChecklistAt(editor, p);
              }}
            >
              <ListPlus size={13} aria-hidden="true" />
              <span className="task-ref-add-label">Add checklist</span>
            </button>
          )}
          {editable && !task.parentId && (
            <button
              type="button"
              className="icon-btn btn-ghost task-ref-open task-ref-add-subtask"
              title="Add subtask (a task of its own, with a due date and assignee)"
              aria-label="Add subtask under this task"
              onClick={() => {
                const p = pos();
                if (p === undefined) return;
                if (collapsed) setCollapsed(false);
                addSubtaskAt(editor, p);
              }}
            >
              <ListTree size={13} aria-hidden="true" />
            </button>
          )}
          <button className="icon-btn btn-ghost task-ref-open" title="Open task details" aria-label="Open task details" onClick={() => ui.openTask(id)}>
            <Maximize2 size={13} />
          </button>
          <Dropdown trigger={<MoreHorizontal size={14} />} buttonClass="icon-btn btn-ghost task-ref-open task-ref-more" title="More: cut, copy, link, select, break free…" placement="bottom-end">
            <div className="menu" role="menu" aria-label="Task line">
              {editable && (
                <MenuItem icon={<Scissors size={15} />} hint={keyLabel(MOD, 'X')} onSelect={() => cutTasks([id], lineClip())}>
                  Cut
                </MenuItem>
              )}
              <MenuItem icon={<Copy size={15} />} hint={keyLabel(MOD, 'C')} onSelect={() => copyTasks([id], lineClip())}>
                Copy
              </MenuItem>
              <MenuItem icon={<Link2 size={15} />} onSelect={() => copyTaskLinks([id])}>
                Copy link
              </MenuItem>
              <MenuItem icon={<SquareCheckBig size={15} />} hint={keyLabel(MOD, SHIFT, 'A')} onSelect={() => noteSelection.toggle(pageHere, id)}>
                Select
              </MenuItem>
              {editable && sameWs && (
                <MenuItem icon={<TagIcon size={15} />} onSelect={() => setTagsOpen(true)}>
                  {tr('tags.menu')}
                </MenuItem>
              )}
              {editable && (
                <MenuItem icon={<Link2Off size={15} />} onSelect={() => void detachTasks([id])}>
                  Break free from page
                </MenuItem>
              )}
              {editable && task.parentId && (
                <MenuItem icon={<ArrowUpLeft size={15} />} onSelect={() => void promoteTasks([id])}>
                  Promote to a task
                </MenuItem>
              )}
              {editable && task.parentId && (
                <MenuItem icon={<ListChecks size={15} />} onSelect={toChecklistItem}>
                  Make checklist item
                </MenuItem>
              )}
              {editable && (
                <MenuItem icon={<Trash2 size={15} />} danger onSelect={() => void deleteTasksWithUndo([id])}>
                  Delete
                </MenuItem>
              )}
            </div>
          </Dropdown>
        </div>
      </div>
      <TaskTagsPopover task={task} open={tagsOpen} onClose={() => setTagsOpen(false)} anchor={metaRef} />
      <NodeViewContent className="task-ref-children" />
    </NodeViewWrapper>
  );
}

/** The subtask lines in a task's notes (direct ones: a subtask's own notes hold no tasks). */
export function subtaskIdsOf(node: PMNode): string[] {
  const out: string[] = [];
  node.forEach(function visit(c: PMNode) {
    if (c.type.name === 'taskRef') {
      if (c.attrs.taskId) out.push(c.attrs.taskId as string);
      return;
    }
    if (!c.isTextblock) c.forEach(visit);
  });
  return out;
}

/** Ticked / all checklist items (plain checklists, not tasks) in a task's own notes (not in its subtasks' notes). */
export function checklistCount(node: PMNode): { done: number; total: number } {
  let done = 0;
  let total = 0;
  node.forEach(function visit(c: PMNode) {
    if (c.type.name === 'taskRef') return;
    if (c.type.name === 'taskItem') {
      total++;
      if (c.attrs.checked) done++;
    }
    if (!c.isTextblock) c.forEach(visit);
  });
  return { done, total };
}

/** "6 notes · 1 subtask": what a folded task hides. Notes are its own lines; subtasks (and what's under them) count apart. */
export function noteCount(node: PMNode): string {
  let notes = 0;
  let subtasks = 0;
  node.forEach(function visit(c: PMNode) {
    if (c.type.name === 'taskRef') {
      subtasks++;
      return;
    }
    if (c.isTextblock || (c.isLeaf && c.isBlock)) notes++;
    else c.forEach(visit);
  });
  const part = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
  return [part(notes, 'note'), part(subtasks, 'subtask')].filter(Boolean).join(' · ');
}

/** Which tasks' notes are folded away: per browser (like a section's open/closed state), not shared with collaborators. */
const COLLAPSED_KEY = 'notivelo.taskNotesCollapsed';
function collapsedIds(): Set<string> {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]') as unknown;
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}
const isCollapsed = (id: string) => collapsedIds().has(id);
function rememberCollapsed(id: string, collapsed: boolean) {
  const ids = collapsedIds();
  if (collapsed) ids.add(id);
  else ids.delete(id);
  try {
    // The most recent few hundred are plenty; a folded task that's gone simply drops off the end.
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...ids].slice(-500)));
  } catch {
    // storage full or blocked: folding just isn't remembered
  }
}

// ── Line actions, shared by a line's own buttons and ⋯ menu and the ribbon's Task menu (./TaskMenu.tsx) ──

/** Sent on window (detail: task id) to unfold a task's notes from outside its line (the Task menu adds under it). */
const UNFOLD_EVENT = 'noteapp:task-unfold';
const unfold = (id: string) => {
  rememberCollapsed(id, false);
  window.dispatchEvent(new CustomEvent(UNFOLD_EVENT, { detail: id }));
};

/** The task on screen just above the block at `pos` shows its notes: that block is about to move into them (Tab). */
function unfoldAbove(editor: Editor, pos: number) {
  const above = shownSibling(editor.state.doc.resolve(pos), -1, hiddenIn(editor.view))?.node;
  const id = above?.type.name === 'taskRef' ? (above.attrs.taskId as string) : null;
  if (id && isCollapsed(id)) unfold(id);
}

/** Tab (and the ribbon's Increase indent) on a line below a task: into that task's notes. False when it can't go there. */
export function indentLineIntoTask(editor: Editor): boolean {
  const { state, view } = editor;
  const block = tabBlock(state);
  const hidden = hiddenIn(view);
  if (!block || !indentIntoTask(state, block, undefined, hidden)) return false;
  unfoldAbove(editor, block.pos);
  return indentIntoTask(state, block, view.dispatch, hidden);
}

/** A task line's notes and place, for a cut or copy of it. */
export function lineClipOf(editor: Editor, node: PMNode, id: string) {
  const o = clipboardOptionsOf(editor);
  const notes = new Map<string, JSONContent[]>([[id, (node.content.toJSON() as JSONContent[] | null) ?? []]]);
  return { notes, from: { pageId: pageIdOf(editor), box: o?.field ?? null } };
}

/** A new, focused subtask at the end of the notes of the task line at `pos`. */
export function addSubtaskAt(editor: Editor, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'taskRef' || !editor.isEditable) return false;
  unfold(node.attrs.taskId as string);
  const sub = newTask(pageIdOf(editor));
  pendingFocus = sub;
  return editor.chain().insertContentAt(pos + node.nodeSize - 1, { type: 'taskRef', attrs: { taskId: sub } }).run();
}

/** A checklist (light lines, not tasks) under the task line at `pos`, with the caret in its first item. */
export function addChecklistAt(editor: Editor, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  if (!node || node.type.name !== 'taskRef' || !editor.isEditable) return false;
  unfold(node.attrs.taskId as string);
  const tr = editor.state.tr;
  const ok = addChecklistToTask(tr, pos);
  if (ok) editor.view.dispatch(tr.scrollIntoView());
  editor.view.focus();
  return ok;
}

/** A subtask line becomes a light checklist line in its parent's notes (its row goes to Trash; its notes stay below it). */
export function makeChecklistItemAt(editor: Editor, pos: number): boolean {
  const node = editor.state.doc.nodeAt(pos);
  const { schema } = editor.state;
  if (!node || node.type.name !== 'taskRef' || !schema.nodes.taskList || !schema.nodes.taskItem) return false;
  const id = node.attrs.taskId as string;
  const task = useStore.getState().tasks[id];
  const title = task?.title ?? '';
  const item = schema.nodes.taskItem.create({ checked: task?.status === 'done' }, schema.nodes.paragraph.create(null, title ? schema.text(title) : null));
  const blocks: PMNode[] = [schema.nodes.taskList.create(null, item)];
  node.forEach((c) => blocks.push(c));
  const tr = editor.state.tr.replaceWith(pos, pos + node.nodeSize, blocks).setMeta('uiEvent', 'drop');
  editor.view.dispatch(tr.scrollIntoView());
  void deleteTask(id);
  toastLocal('Now a checklist item (not a task)');
  return true;
}

/** Paste cut or copied tasks right after a task's line (as subtasks after it, for a subtask). False: not here. */
export function pasteAfterLine(editor: Editor, task: Pick<Task, 'id' | 'parentId'>, clip: TaskClipPayload | null): boolean {
  const o = clipboardOptionsOf(editor);
  if (!clip || clip.op === 'link' || !o) return false;
  void pasteTasks(clip, task.parentId ? { parentTaskId: task.parentId, afterTaskId: task.id } : { pageId: o.pageId, boxId: o.field.startsWith('box:') ? o.field.slice(4) : null, afterTaskId: task.id });
  return true;
}

/** Append a new, focused task at the end of the note. */
export function insertTaskAtEnd(editor: Editor, pageId: string) {
  if (!tasksAllowedOn(pageId)) return;
  const id = newTask(pageId);
  pendingFocus = id;
  editor.chain().insertContentAt(editor.state.doc.content.size, { type: 'taskRef', attrs: { taskId: id } }).run();
}

/** Can the selection be converted to tasks? (for enabling menu items) */
export function canConvert(editor: Editor): boolean {
  const { $from, empty } = editor.state.selection;
  if (!editor.isEditable || !canInsertTask(editor)) return false;
  if (empty || $from.sameParent(editor.state.selection.$to)) return $from.parent.isTextblock && $from.parent.type.name !== 'codeBlock';
  return true;
}

/** Turn the line at the cursor into a task, keeping the points nested under it as the task's notes. Returns the new task id. */
export function convertLine(editor: Editor): string | null {
  const sel = editor.state.selection;
  if (!sel.empty && !sel.$from.sameParent(sel.$to)) return null;
  return convertToTasks(editor)[0] ?? null;
}

/**
 * Convert the current line or the selected lines to tasks (see the `convertToTask` command and
 * convertTransaction in ./taskChildren.ts): a line's sub-points stay under its task, and a line inside a task's
 * notes becomes a subtask of that task where it is (the server sets the parent on save).
 * Returns the ids of the tasks created, in document order. For agents/other areas:
 *   import { convertToTasks } from '../editor/TaskRef.tsx';
 *   const ids = convertToTasks(editor);
 */
export function convertToTasks(editor: Editor): string[] {
  if (!canConvert(editor) || !editor.state.schema.nodes.taskRef) return [];
  const pageId = pageIdOf(editor);
  let empty: string | null = null;
  const res = convertTransaction(editor.state, (title, done) => {
    const id = newTask(pageId, title, done ? { status: 'done' } : {});
    if (!title) empty = id;
    return id;
  });
  if (!res) return [];
  if (empty) pendingFocus = empty;
  editor.view.dispatch(res.tr);
  return res.ids;
}

/** Priority flag: shown when set (p1–p3), and on hover to set one. */
function PriorityChip({ task, onChange, readOnly }: { task: Task; onChange: (p: Priority) => void; readOnly?: boolean }) {
  const set = task.priority < 4;
  const flag = <Flag size={13} color={PRIORITY_COLORS[task.priority]} fill={set ? PRIORITY_COLORS[task.priority] : 'none'} />;
  if (readOnly) return set ? <span className="chip" title={`Priority ${task.priority}`}>{flag}</span> : null;
  return (
    <Dropdown trigger={flag} buttonClass={`chip chip-btn ${set ? '' : 'chip-empty'}`} title={set ? `Priority ${task.priority}` : 'Set priority'} placement="bottom-end">
      {(close) => (
        <PriorityMenu
          value={task.priority}
          onChange={(p) => {
            onChange(p);
            close();
          }}
        />
      )}
    </Dropdown>
  );
}

/** Sent on window when a page's text metrics change without a resize (rule lines on/off). */
export const RELAYOUT_EVENT = 'noteapp:relayout';

/** Grow a one-row textarea to fit its text, so long task titles wrap instead of scrolling sideways. */
function useAutoHeight(ref: React.RefObject<HTMLTextAreaElement | null>, value: string) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    // The width changes with the window and the side panels, and so does the number of lines.
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return; // our own height change, not a new width
      width = el.clientWidth;
      fit();
    });
    ro.observe(el);
    // Rule lines turned on or off: the line height changes, not the width.
    window.addEventListener(RELAYOUT_EVENT, fit);
    return () => {
      ro.disconnect();
      window.removeEventListener(RELAYOUT_EVENT, fit);
    };
  }, [ref, value]);
}
