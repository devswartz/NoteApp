// The task clipboard payload (docs/design/task-model.md §3): one format on every platform, so a cut or copy in a note,
// the Tasks page or the task pane can be pasted anywhere, in this tab, another tab or another app.
//
//   { v: 1, op: 'cut' | 'copy' | 'link', origin: { server, accountId, workspaceId }, tasks: [...], fragment? }
//
// It travels three ways at once:
//   - a custom clipboard type (TASK_CLIP_MIME) where the browser keeps one (copy events in Chromium, Firefox, Safari);
//   - a `data-nv-clip` attribute on the HTML's first element, which survives the async clipboard API and other tabs;
//   - plain text "- [ ] Title (due 12 Dec)" with the notes indented, and HTML lines, for other apps (Word, mail).
// Pure: no DOM beyond strings, no store. Unit-tested in tests/taskClip.test.ts.
import type { JSONContent } from '@tiptap/core';

export const TASK_CLIP_MIME = 'application/x-notivelo+json';
export const TASK_CLIP_ATTR = 'data-nv-clip';

export type TaskClipOp = 'cut' | 'copy' | 'link';

/** One task as it was copied (enough for another app's text, and for a paste that can't reach the source). */
export interface ClipTask {
  id: string;
  title: string;
  status: 'open' | 'done';
  dueDate?: string | null;
  dueTime?: string | null;
  priority?: number;
  /** Its parent, when it was copied as a subtask. */
  parentId?: string | null;
  /** Its notes as ProseMirror JSON (the children of its line), when known. */
  notes?: JSONContent[];
}

export interface TaskClipPayload {
  v: 1;
  op: TaskClipOp;
  origin: { server: string; accountId: string | null; workspaceId: string | null };
  /** Top-level tasks first, in order; subtasks of a listed task go with it and are not listed again. */
  tasks: ClipTask[];
  /** Where they were cut or copied from (a page), for the paste's toast and Undo. */
  from?: { pageId: string | null; box?: string | null };
  /** Editor JSON of the whole copied range (task lines and the text around them), when copied from a note. */
  fragment?: JSONContent[];
}

export function makePayload(op: TaskClipOp, tasks: ClipTask[], origin: TaskClipPayload['origin'], extra: Pick<TaskClipPayload, 'from' | 'fragment'> = {}): TaskClipPayload {
  return { v: 1, op, origin, tasks, ...extra };
}

/** The payload as JSON text, or null when it isn't one of ours. */
export function parsePayload(text: string | null | undefined): TaskClipPayload | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<TaskClipPayload>;
    if (!v || v.v !== 1 || !['cut', 'copy', 'link'].includes(v.op as string) || !Array.isArray(v.tasks)) return null;
    const tasks = v.tasks.filter((t): t is ClipTask => !!t && typeof t.id === 'string' && !!t.id && t.id.length <= 100);
    if (!tasks.length) return null;
    return {
      v: 1,
      op: v.op as TaskClipOp,
      origin: { server: String(v.origin?.server ?? ''), accountId: v.origin?.accountId ?? null, workspaceId: v.origin?.workspaceId ?? null },
      tasks: tasks.map((t) => ({ ...t, title: String(t.title ?? ''), status: t.status === 'done' ? 'done' : 'open' })),
      ...(v.from && typeof v.from === 'object' ? { from: { pageId: v.from.pageId ?? null, box: v.from.box ?? null } } : {}),
      ...(Array.isArray(v.fragment) ? { fragment: v.fragment } : {}),
    };
  } catch {
    return null;
  }
}

/** The payload hidden in copied HTML (the data-nv-clip attribute), or null. */
export function payloadFromHtml(html: string | null | undefined): TaskClipPayload | null {
  if (!html || !html.includes(TASK_CLIP_ATTR)) return null;
  const m = new RegExp(`${TASK_CLIP_ATTR}="([^"]*)"`).exec(html) ?? new RegExp(`${TASK_CLIP_ATTR}='([^']*)'`).exec(html);
  if (!m) return null;
  return parsePayload(unescapeAttr(m[1]));
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeAttr = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#x27;/g, "'").replace(/&amp;/g, '&');
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "12 Dec" / "12 Dec 14:30" for a due date (YYYY-MM-DD), '' without one. */
export function dueLabel(date?: string | null, time?: string | null): string {
  const m = date ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(date) : null;
  if (!m) return '';
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]}${time ? ` ${time}` : ''}`;
}

/** One task's line in plain text: "- [ ] Title (due 12 Dec)". */
export function taskTextLine(t: Pick<ClipTask, 'title' | 'status' | 'dueDate' | 'dueTime'>): string {
  const due = dueLabel(t.dueDate, t.dueTime);
  return `- [${t.status === 'done' ? 'x' : ' '}] ${t.title || 'Untitled task'}${due ? ` (due ${due})` : ''}`;
}

/** Plain text of some notes JSON, one line per block, list points with "- ". */
function notesText(nodes: JSONContent[], depth: number, out: string[], taskLine: (id: string) => string | null) {
  const inline = (n: JSONContent): string => (n.type === 'hardBreak' ? ' ' : typeof n.text === 'string' ? n.text : (n.content ?? []).map(inline).join(''));
  const pad = '  '.repeat(depth);
  for (const n of nodes) {
    if (n.type === 'taskRef') {
      const line = taskLine(String(n.attrs?.taskId ?? ''));
      if (line) out.push(pad + line);
      notesText(n.content ?? [], depth + 1, out, taskLine);
    } else if (n.type === 'bulletList' || n.type === 'orderedList' || n.type === 'taskList') {
      (n.content ?? []).forEach((item, i) => {
        const [lead, ...rest] = item.content ?? [];
        const marker = n.type === 'orderedList' ? `${i + 1}.` : n.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}]` : '-';
        out.push(`${pad}${marker} ${lead ? inline(lead) : ''}`);
        notesText(rest, depth + 1, out, taskLine);
      });
    } else if (n.content?.some((c) => c.type && c.type !== 'text' && c.type !== 'hardBreak' && Array.isArray(c.content) && c.content.some((x) => x.type && x.type !== 'text')))
      notesText(n.content, depth, out, taskLine);
    else {
      const s = inline(n);
      if (s.trim()) out.push(pad + s);
    }
  }
}

/** Plain text for other apps: each task's line, its notes indented under it (subtasks as task lines). */
export function payloadText(p: TaskClipPayload): string {
  const byId = new Map(p.tasks.map((t) => [t.id, t]));
  const out: string[] = [];
  const lineOf = (id: string) => {
    const t = byId.get(id);
    return t ? taskTextLine(t) : null;
  };
  for (const t of p.tasks) {
    if (t.parentId && byId.has(t.parentId)) continue; // listed under its parent
    out.push(taskTextLine(t));
    if (t.notes?.length) notesText(t.notes, 1, out, (id) => lineOf(id) ?? '- [ ] (subtask)');
    for (const sub of p.tasks) if (sub.parentId === t.id && !t.notes?.some((n) => n.attrs?.taskId === sub.id)) out.push(`  ${taskTextLine(sub)}`);
  }
  return out.join('\n');
}

/** A task's app link: `${base}/w/<ws>/tasks/all?task=<id>` opens it in the Tasks page. */
export const taskUrl = (base: string, workspaceId: string | null, id: string) =>
  `${base.replace(/\/$/, '')}/w/${encodeURIComponent(workspaceId ?? '_')}/tasks/all?task=${encodeURIComponent(id)}`;

/**
 * HTML for other apps and for our own paste: the tasks as a list of lines (title, due) with the payload on the first
 * element. `inner` replaces the lines (a note's own serialisation of the copied range) when given.
 */
export function payloadHtml(p: TaskClipPayload, opts: { inner?: string; base?: string } = {}): string {
  const attr = `${TASK_CLIP_ATTR}="${escapeAttr(JSON.stringify(p))}"`;
  if (opts.inner) return `<div ${attr}>${opts.inner}</div>`;
  const items = p.tasks
    .filter((t) => !(t.parentId && p.tasks.some((x) => x.id === t.parentId)))
    .map((t) => {
      const due = dueLabel(t.dueDate, t.dueTime);
      const title = escapeHtml(t.title || 'Untitled task');
      const body = p.op === 'link' && opts.base ? `<a href="${escapeAttr(taskUrl(opts.base, p.origin.workspaceId, t.id))}">${title}</a>` : title;
      return `<li>${t.status === 'done' ? '☑' : '☐'} ${body}${due ? ` <em>(due ${escapeHtml(due)})</em>` : ''}</li>`;
    })
    .join('');
  return `<ul ${attr}>${items}</ul>`;
}

/** Ids of the top-level tasks of a payload (a subtask whose parent is listed goes with it). */
export function topIds(p: TaskClipPayload): string[] {
  const ids = new Set(p.tasks.map((t) => t.id));
  return p.tasks.filter((t) => !(t.parentId && ids.has(t.parentId))).map((t) => t.id);
}

/** taskRef ids anywhere in some editor JSON, top-level lines first (in order), without nested subtasks. */
export function fragmentTaskIds(nodes: JSONContent[] | undefined): { top: string[]; all: string[] } {
  const top: string[] = [];
  const all: string[] = [];
  const walk = (ns: JSONContent[], inTask: boolean) => {
    for (const n of ns) {
      if (n.type === 'taskRef' && typeof n.attrs?.taskId === 'string') {
        all.push(n.attrs.taskId);
        if (!inTask) top.push(n.attrs.taskId);
        walk(n.content ?? [], true);
      } else if (n.content) walk(n.content, inTask);
    }
  };
  walk(nodes ?? [], false);
  return { top, all };
}

/** The editor JSON without its task lines (the text around them), dropping lists left empty. */
export function withoutTaskLines(nodes: JSONContent[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const n of nodes) {
    if (n.type === 'taskRef') continue;
    if (n.content) {
      const kids = withoutTaskLines(n.content);
      if (!kids.length && n.content.length && n.type !== 'paragraph' && n.type !== 'heading') continue;
      out.push({ ...n, content: kids });
    } else out.push(n);
  }
  return out;
}

/** Is there anything but empty paragraphs in some editor JSON? */
export function hasContent(nodes: JSONContent[]): boolean {
  return nodes.some((n) => n.type !== 'paragraph' || (n.content ?? []).some((c) => c.type !== 'text' || (c.text ?? '').trim()));
}
