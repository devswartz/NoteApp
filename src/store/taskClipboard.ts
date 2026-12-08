// The task clipboard in this tab (docs/design/task-model.md §3): what was last cut or copied, and which tasks are
// waiting, faded, for a cut's paste. Cut works like Excel: nothing changes until you paste; the lines and rows fade
// (class "is-cut") until then. Esc, a new copy or cut, or a copy of something else cancels it. Paste after a cut is a
// server move; paste after a copy is a duplicate; "Copy link" pastes chips in a note. The payload format and its text
// and HTML forms are in src/lib/taskClip.ts; the editor side is src/editor/taskClipboard.ts.
import { create } from 'zustand';
import type { JSONContent } from '@tiptap/core';
import { apiUrl } from '../api.ts';
import { st } from './state.ts';
import { toast } from './toasts.ts';
import { createTask, lookupTask } from './tasks.ts';
import { duplicateTasks, moveTasks, topLevel, type PlaceTo } from './taskPlacement.ts';
import { useUnified } from './unified.ts';
import {
  TASK_CLIP_MIME,
  makePayload,
  parsePayload,
  payloadFromHtml,
  payloadHtml,
  payloadText,
  topIds,
  type ClipTask,
  type TaskClipOp,
  type TaskClipPayload,
} from '../lib/taskClip.ts';
import type { Task } from '../../shared/types.ts';

interface ClipState {
  /** What was last cut, copied or link-copied here. */
  clip: TaskClipPayload | null;
  /** The text that went on the system clipboard with it (to recognise our own copy when the browser drops the rest). */
  text: string;
  /** Tasks cut and not pasted yet: shown faded with a dashed outline. */
  cut: Set<string>;
}

export const useTaskClip = create<ClipState>(() => ({ clip: null, text: '', cut: new Set() }));

/** Is this task waiting for a cut's paste? (a hook: faded lines and rows) */
export const useIsCut = (id: string) => useTaskClip((s) => s.cut.has(id));

const origin = (): TaskClipPayload['origin'] => ({
  server: apiUrl(''),
  accountId: st().user?.id ?? null,
  workspaceId: st().wsId ?? null,
});

/** One task for the payload, from this device's lists. */
function clipTask(t: Task, notes?: JSONContent[]): ClipTask {
  return { id: t.id, title: t.title, status: t.status, dueDate: t.dueDate, dueTime: t.dueTime, priority: t.priority, parentId: t.parentId, ...(notes ? { notes } : {}) };
}

/**
 * The payload for these tasks (top-level ones; their subtasks are listed after each, with parentId). `notes` gives the
 * notes JSON of lines read from a note.
 */
export function payloadFor(ids: string[], op: TaskClipOp, extra: { notes?: Map<string, JSONContent[]>; from?: TaskClipPayload['from']; fragment?: JSONContent[] } = {}): TaskClipPayload | null {
  const tasks: ClipTask[] = [];
  const seen = new Set<string>();
  const all = Object.values({ ...useUnified.getState().tasks, ...st().tasks });
  for (const id of op === 'link' ? ids : topLevel(ids)) {
    const t = lookupTask(id);
    if (!t || seen.has(id)) continue;
    seen.add(id);
    tasks.push(clipTask(t, extra.notes?.get(id)));
    if (op === 'link') continue;
    for (const k of all) if (k.parentId === id && !seen.has(k.id)) (seen.add(k.id), tasks.push(clipTask(k, extra.notes?.get(k.id))));
  }
  if (!tasks.length) return null;
  return makePayload(op, tasks, origin(), { ...(extra.from ? { from: extra.from } : {}), ...(extra.fragment ? { fragment: extra.fragment } : {}) });
}

/** Remember a cut or copy here (a cut fades its tasks until pasted). Replaces any earlier one. */
export function rememberClip(p: TaskClipPayload, text: string) {
  useTaskClip.setState({ clip: p, text: text.replace(/\r\n?/g, '\n'), cut: p.op === 'cut' ? new Set(p.tasks.map((t) => t.id)) : new Set() });
  // Until this copy or cut event has reached the document (listeners run one after another, microtasks in between).
  ownCopy = true;
  setTimeout(() => (ownCopy = false), 0);
}

/** Esc or a copy of something else: the cut is off, the lines stop fading (nothing has changed). */
export function cancelCut() {
  if (useTaskClip.getState().cut.size) useTaskClip.setState((s) => ({ cut: new Set(), clip: s.clip?.op === 'cut' ? null : s.clip }));
}

/** Set while our own copy/cut handler runs, so the document listener doesn't take it for "something else copied". */
let ownCopy = false;

if (typeof document !== 'undefined') {
  // A copy or cut of anything else in the app replaces the clipboard: a pending cut is off.
  const other = () => {
    if (!ownCopy) cancelCut();
  };
  document.addEventListener('copy', other);
  document.addEventListener('cut', other);
  // Esc cancels a cut (not while a menu or dialog is open: Esc closes that first).
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key !== 'Escape' || !useTaskClip.getState().cut.size) return;
      if (document.querySelector('[role="dialog"], .popover, .slash-menu')) return;
      cancelCut();
    },
    true,
  );
}

/** Text and HTML for a payload (other apps get readable lines; we get the payload back). */
export function clipForms(p: TaskClipPayload, inner?: string): { text: string; html: string; json: string } {
  return { text: payloadText(p), html: payloadHtml(p, { inner, base: typeof location !== 'undefined' ? location.origin : '' }), json: JSON.stringify(p) };
}

/** Fill a copy/cut event's clipboard (synchronous: every type, our own included). */
export function fillClipboardEvent(dt: DataTransfer, p: TaskClipPayload, forms = clipForms(p)) {
  dt.setData('text/plain', forms.text);
  dt.setData('text/html', forms.html);
  try {
    dt.setData(TASK_CLIP_MIME, forms.json);
  } catch {
    // a browser without custom types: the HTML carries the payload
  }
  rememberClip(p, forms.text);
}

/** Put a payload on the system clipboard from a button or key (no copy event): HTML + text, and our type where allowed. */
export async function writeClipboard(p: TaskClipPayload, forms = clipForms(p)): Promise<void> {
  rememberClip(p, forms.text);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const items: Record<string, Blob> = {
        'text/html': new Blob([forms.html], { type: 'text/html' }),
        'text/plain': new Blob([forms.text], { type: 'text/plain' }),
      };
      const web = `web ${TASK_CLIP_MIME}`;
      if ((ClipboardItem as unknown as { supports?: (t: string) => boolean }).supports?.(web)) items[web] = new Blob([forms.json], { type: TASK_CLIP_MIME });
      await navigator.clipboard.write([new ClipboardItem(items)]);
      return;
    }
    await navigator.clipboard?.writeText(forms.text);
  } catch {
    // The browser refused (no focus, no permission): the copy still works inside Notivelo (this tab's clipboard).
  }
}

/**
 * The tasks on a paste: our own type, the payload in the HTML, or (when the browser dropped both) this tab's last copy
 * if the text matches. Null for anything else.
 */
export function readClipboardEvent(dt: DataTransfer | null | undefined): TaskClipPayload | null {
  if (!dt) return null;
  let p: TaskClipPayload | null = null;
  try {
    p = parsePayload(dt.getData(TASK_CLIP_MIME));
  } catch {
    p = null;
  }
  p ??= payloadFromHtml(dt.getData('text/html'));
  if (p) return p;
  const { clip, text } = useTaskClip.getState();
  const plain = dt.getData('text/plain').replace(/\r\n?/g, '\n');
  return clip && text && plain === text ? clip : null;
}

/** Cut tasks (Tasks page, bulk bar, task menu): they fade until pasted. */
export function cutTasks(ids: string[], extra?: Parameters<typeof payloadFor>[2]) {
  const p = payloadFor(ids, 'cut', extra);
  if (!p) return;
  void writeClipboard(p);
  toast(`${p.tasks.length === 1 ? 'Task' : `${topIds(p).length} tasks`} cut · paste to move ${topIds(p).length === 1 ? 'it' : 'them'} (Esc cancels)`);
}

/** Copy tasks: pasting makes copies. */
export function copyTasks(ids: string[], extra?: Parameters<typeof payloadFor>[2]) {
  const p = payloadFor(ids, 'copy', extra);
  if (!p) return;
  void writeClipboard(p);
  toast(`Copied ${topIds(p).length === 1 ? 'a task' : `${topIds(p).length} tasks`}`);
}

/** Copy link: pasting into a note makes link chips (no new task); other apps get a link to each task. */
export function copyTaskLinks(ids: string[]) {
  const p = payloadFor(ids, 'link');
  if (!p) return;
  void writeClipboard(p);
  toast(p.tasks.length === 1 ? 'Link copied' : `${p.tasks.length} links copied`);
}

/** Is there something to paste here (the ribbon's Paste)? */
export const useCanPaste = () => useTaskClip((s) => !!s.clip && s.clip.op !== 'link');

/**
 * Paste tasks at a destination: a cut moves them (one request; the clipboard is then empty, as in Excel), a copy makes
 * duplicates. A cut whose tasks are gone (deleted since, or from another account) becomes a copy made from the payload.
 * `link` payloads are for notes (the editor inserts chips); here they say so.
 */
export async function pasteTasks(p: TaskClipPayload | null = useTaskClip.getState().clip, to: PlaceTo, opts: { waitForBox?: boolean } = {}): Promise<boolean> {
  if (!p) return false;
  if (p.op === 'link') {
    toast('Paste a task link into a note');
    return false;
  }
  const mine = p.origin.accountId === (st().user?.id ?? null);
  const ids = topIds(p).filter((id) => mine && lookupTask(id));
  if (p.op === 'cut') {
    if (ids.length) {
      const moved = await moveTasks(ids, to, { label: ids.length === 1 ? 'Task moved' : `${ids.length} tasks moved`, waitForBox: opts.waitForBox });
      if (!moved) return false;
      // A cut moves once (Excel): the clipboard is spent and the fading stops.
      useTaskClip.setState((s) => (s.clip === p || s.clip?.op === 'cut' ? { clip: null, text: '', cut: new Set() } : s));
      return true;
    }
  } else if (ids.length) {
    return !!(await duplicateTasks(ids, to, { waitForBox: opts.waitForBox }));
  }
  // Nothing of it here (another account, or deleted since): make new tasks from what was copied.
  return recreate(p, to);
}

/** New tasks from a payload's fields, then put where the paste was: the fallback when the originals aren't here. */
async function recreate(p: TaskClipPayload, to: PlaceTo): Promise<boolean> {
  const tops = p.tasks.filter((t) => !t.parentId || !p.tasks.some((x) => x.id === t.parentId));
  if (!tops.length) return false;
  const ws = 'workspaceId' in to ? to.workspaceId : undefined;
  const made: string[] = [];
  for (const t of tops) {
    const n = await createTask({ title: t.title, dueDate: t.dueDate ?? null, dueTime: t.dueTime ?? null, priority: (t.priority as 1 | 2 | 3 | 4) ?? 4 }, ws ? { workspaceId: ws } : {});
    if (n) made.push(n.id);
  }
  if (!made.length) return false;
  if (!('workspaceId' in to)) await moveTasks(made, to, { quiet: true });
  toast(`Pasted ${made.length === 1 ? 'a new task' : `${made.length} new tasks`} (the originals aren’t in this account)`);
  return true;
}
