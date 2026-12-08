// Copy, cut and paste of task lines in a note (docs/design/task-model.md §3). One payload everywhere (src/lib/taskClip.ts,
// src/store/taskClipboard.ts):
//
//   Copy   the lines go on the clipboard with the payload (our type, the HTML's data-nv-clip, readable text and HTML for
//          other apps). Pasting makes copies (POST /tasks/duplicate): new ids, notes and subtasks copied.
//   Cut    Excel-style: the task lines STAY, faded with a dashed outline, until pasted; other text in the selection is cut
//          as usual. Pasting moves them (POST /tasks/move) with their notes, here or on another page. Esc cancels.
//   Link   "Copy link" (the line's menu, the bulk bar) pastes inline chips (TaskLink.tsx); no new task.
//
// Where a paste goes: into the notes of the (top-level) task the caret is in, as its subtasks; else into this box after
// the block the caret is in (before it when the caret is at its start or on an empty line). A paste with task lines but
// no payload (an old copy, another tab of an older version) keeps their notes and drops the lines' ids, so it can never
// make a second line for a task (one placement per task).
import { Extension, type Editor, type JSONContent } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Fragment, Slice, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import type { EditorView } from '@tiptap/pm/view';
import { blocksToHtml } from './clipboardOut.ts';
import { blocksText } from './boxClipboard.ts';
import { tasksAllowedOn } from './taskGate.ts';
import { storeReadyBox } from './canvasDoc.ts';
import { noteSelection } from './noteTaskSelection.ts';
import { lookupTask } from '../store/tasks.ts';
import { toast } from '../store/toasts.ts';
import { clipForms, fillClipboardEvent, pasteTasks, payloadFor, readClipboardEvent } from '../store/taskClipboard.ts';
import type { PlaceTo } from '../store/taskPlacement.ts';
import { hasContent, taskTextLine, withoutTaskLines, type TaskClipPayload } from '../lib/taskClip.ts';
import { sanitizeContent } from './urls.ts';

export interface TaskClipboardOptions {
  pageId: string;
  /** The page fragment this editor edits: 'default' or 'box:<id>'. */
  field: string;
}

const key = new PluginKey('taskClipboard');

/** Task lines wholly inside [from, to], outermost only (a subtask line inside a listed task's line goes with it). */
export function linesIn(doc: PMNode, from: number, to: number): { id: string; pos: number; node: PMNode }[] {
  const out: { id: string; pos: number; node: PMNode }[] = [];
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === 'taskRef') {
      if (pos >= from && pos + node.nodeSize <= to && node.attrs.taskId) {
        out.push({ id: node.attrs.taskId as string, pos, node });
        return false;
      }
      return true;
    }
    return !node.isTextblock;
  });
  return out;
}

/** The notes JSON of a line and of each subtask line inside it. */
function notesOf(lines: { id: string; node: PMNode }[]): Map<string, JSONContent[]> {
  const notes = new Map<string, JSONContent[]>();
  const visit = (id: string, node: PMNode) => {
    notes.set(id, (node.content.toJSON() as JSONContent[] | null) ?? []);
    node.descendants((n) => {
      if (n.type.name === 'taskRef' && n.attrs.taskId) {
        visit(n.attrs.taskId as string, n);
        return false;
      }
      return !n.isTextblock;
    });
  };
  for (const l of lines) visit(l.id, l.node);
  return notes;
}

const lineText = (id: string) => {
  const t = lookupTask(id);
  return t ? taskTextLine(t).replace(/^- /, '') : '[ ]';
};

/** Where a paste at the selection puts task lines (see the file comment). */
export function pasteTarget(state: EditorState, pageId: string, field: string): PlaceTo {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.name !== 'taskRef') continue;
    const id = n.attrs.taskId as string;
    const t = lookupTask(id);
    if (t && !t.parentId) return { parentTaskId: id, index: Math.min($from.index(d) + 1, n.childCount) };
    break;
  }
  const boxId = field.startsWith('box:') ? field.slice(4) : null;
  const top = $from.index(0);
  const block = state.doc.maybeChild(top);
  const atStart = $from.depth === 1 && $from.parentOffset === 0 && $from.parent.isTextblock;
  let index = top + 1;
  if (!block || (block.type.name === 'paragraph' && block.content.size === 0) || atStart) index = top;
  const before = index > 0 ? state.doc.maybeChild(index - 1) : null;
  if (before?.type.name === 'taskRef' && before.attrs.taskId) return { pageId, boxId, afterTaskId: before.attrs.taskId as string };
  return { pageId, boxId, index };
}

/** A slice with every task line replaced by its notes (a paste without our payload: never a second line for a task). */
export function unwrapTaskLines(fragment: Fragment): Fragment {
  const out: PMNode[] = [];
  fragment.forEach((n) => {
    if (n.type.name === 'taskRef') unwrapTaskLines(n.content).forEach((c) => out.push(c));
    else if (n.type.name === 'taskLink' || !n.content.size) out.push(n);
    else out.push(n.copy(unwrapTaskLines(n.content)));
  });
  return Fragment.fromArray(out);
}

const hasTaskLine = (f: Fragment) => {
  let found = false;
  f.descendants((n) => {
    if (n.type.name === 'taskRef') found = true;
    return !found;
  });
  return found;
};

function copyOrCut(view: EditorView, e: ClipboardEvent, cut: boolean, o: TaskClipboardOptions): boolean {
  const { state } = view;
  const { from, to, empty } = state.selection;
  if (empty || !e.clipboardData) return false;
  const lines = linesIn(state.doc, from, to);
  if (!lines.length) return false;
  const doCut = cut && view.editable;
  const fragment = (state.selection.content().content.toJSON() as JSONContent[] | null) ?? [];
  const p = payloadFor(
    lines.map((l) => l.id),
    doCut ? 'cut' : 'copy',
    { notes: notesOf(lines), from: { pageId: o.pageId, box: o.field }, fragment },
  );
  if (!p) return false; // tasks this device doesn't know: the editor's own copy
  const inner = blocksToHtml(fragment, state.schema);
  const forms = clipForms(p, inner || undefined);
  const rest = withoutTaskLines(fragment);
  if (hasContent(rest)) forms.text = blocksText(fragment, lineText);
  fillClipboardEvent(e.clipboardData, p, forms);
  e.preventDefault();
  noteSelection.clear();
  if (doCut) {
    // The task lines stay (faded) until pasted; the text around them is cut now.
    const keep = lines.map((l) => [l.pos, l.pos + l.node.nodeSize] as const).sort((a, b) => a[0] - b[0]);
    const gaps: [number, number][] = [];
    let at = from;
    for (const [a, b] of keep) {
      if (a > at) gaps.push([at, a]);
      at = Math.max(at, b);
    }
    if (to > at) gaps.push([at, to]);
    const tr = state.tr;
    for (const [a, b] of gaps.reverse()) if (state.doc.textBetween(a, b, '\n', '\n').trim() || hasLeafBlocks(state.doc, a, b)) tr.delete(a, b);
    if (tr.docChanged) view.dispatch(tr.setMeta('uiEvent', 'cut').scrollIntoView());
    toast(`${lines.length === 1 ? 'Task' : `${lines.length} tasks`} cut · paste to move ${lines.length === 1 ? 'it' : 'them'} (Esc cancels)`);
  }
  return true;
}

/** Images, files, rules: blocks without text that a cut should still take. */
function hasLeafBlocks(doc: PMNode, a: number, b: number): boolean {
  let found = false;
  doc.nodesBetween(a, b, (n, pos) => {
    if (found) return false;
    if (n.isBlock && n.isLeaf && pos >= a && pos + n.nodeSize <= b) found = true;
    return !found && !n.isTextblock;
  });
  return found;
}

/** Nodes for editor JSON (dropped when the schema refuses them). */
function nodesFrom(schema: Schema, json: JSONContent[]): PMNode[] {
  const out: PMNode[] = [];
  for (const j of json) {
    try {
      out.push(schema.nodeFromJSON(sanitizeContent(j)));
    } catch {
      // not in this editor's schema
    }
  }
  return out;
}

/** Paste a payload at the selection: link chips, or the tasks moved / duplicated here by the server. */
export function pastePayload(editor: Editor, p: TaskClipPayload, o: TaskClipboardOptions): boolean {
  const { view } = editor;
  if (!view.editable) return true;
  if (p.op === 'link') {
    editor.chain().focus().insertTaskLinks(p.tasks.map((t) => t.id)).run();
    return true;
  }
  if (!tasksAllowedOn(o.pageId)) {
    toast('Tasks can’t be added to this page');
    return true;
  }
  const to = pasteTarget(view.state, o.pageId, o.field);
  // The text around the task lines (a cut took it from its page; a copy brings a copy of it).
  const rest = p.fragment ? withoutTaskLines(p.fragment) : [];
  if (rest.length && hasContent(rest)) {
    const nodes = nodesFrom(view.state.schema, rest);
    if (nodes.length) view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes), 0, 0)).scrollIntoView());
  }
  // A blank page's offered first box is stored now; the server then needs a moment to have it.
  const fresh = storeReadyBox(o.pageId, o.field);
  void pasteTasks(p, to, { waitForBox: fresh || 'pageId' in to });
  return true;
}

export const TaskClipboard = Extension.create<TaskClipboardOptions>({
  name: 'taskClipboard',
  addOptions() {
    return { pageId: '', field: 'default' };
  },
  addProseMirrorPlugins() {
    const ext = this;
    return [
      new Plugin({
        key,
        props: {
          handleDOMEvents: {
            copy: (view, e) => copyOrCut(view, e as ClipboardEvent, false, ext.options),
            cut: (view, e) => copyOrCut(view, e as ClipboardEvent, true, ext.options),
          },
          handlePaste: (view, e, slice) => {
            const p = readClipboardEvent(e.clipboardData);
            if (p) return pastePayload(ext.editor, p, ext.options);
            if (!hasTaskLine(slice.content)) return false;
            // Task lines without our payload: their notes, not a second line for the same task.
            view.dispatch(view.state.tr.replaceSelection(new Slice(unwrapTaskLines(slice.content), slice.openStart, slice.openEnd)).scrollIntoView());
            return true;
          },
        },
      }),
    ];
  },
});

/** The clipboard options of an editor (its page and box), for pastes that start outside ProseMirror (a task's title). */
export function clipboardOptionsOf(editor: Editor): TaskClipboardOptions | null {
  const ext = editor.extensionManager.extensions.find((x) => x.name === 'taskClipboard');
  return ext ? (ext.options as TaskClipboardOptions) : null;
}
