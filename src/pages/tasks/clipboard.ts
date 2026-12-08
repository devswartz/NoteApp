// Ctrl/Cmd+X, C and V in the task list (docs/design/tasks-page.md §5): the browser's own clipboard events, so the
// payload goes on the system clipboard synchronously (a note in another tab can paste it) and a paste can read one
// that came from a note. Cut fades the rows until pasted (Excel); paste in the list takes a cut task off its page and
// makes a copy a task of its own (src/store/taskClipboard.ts).
import { useEffect } from 'react';
import { canEditWorkspace } from '../../store.ts';
import { fillClipboardEvent, payloadFor, pasteTasks, readClipboardEvent, useTaskClip } from '../../store/taskClipboard.ts';
import { toast } from '../../store/toasts.ts';
import { actionTargets, selection } from './selection.ts';
import { pasteTarget } from './taskActions.ts';

const typing = (el: Element | null) => !!el && ((el as HTMLElement).isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
/** The list has the keyboard (a row or the page itself, not a field, a dialog or a menu). */
function listHasFocus(): boolean {
  const a = document.activeElement;
  if (typing(a) || a?.closest('[role="dialog"], [role="menu"], .popover')) return false;
  return !!document.querySelector('.tasks-page') && (!a || a === document.body || !!a.closest('.tasks-page, .bulk-bar'));
}
/** Text picked on the page: the browser copies that, not tasks. */
const textPicked = () => !!window.getSelection()?.toString();

export function useListClipboard() {
  useEffect(() => {
    const onCopy = (op: 'cut' | 'copy') => (e: ClipboardEvent) => {
      if (e.defaultPrevented || !e.clipboardData || !listHasFocus() || textPicked()) return;
      const ids = actionTargets();
      if (!ids.length || (op === 'cut' && !canEditWorkspace())) return;
      const p = payloadFor(ids, op);
      if (!p) return;
      e.preventDefault();
      fillClipboardEvent(e.clipboardData, p);
      const n = p.tasks.filter((t) => !t.parentId || !p.tasks.some((x) => x.id === t.parentId)).length;
      toast(op === 'cut' ? `${n === 1 ? 'Task' : `${n} tasks`} cut · paste to move (Esc cancels)` : `Copied ${n === 1 ? 'a task' : `${n} tasks`}`);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented || !listHasFocus() || !canEditWorkspace()) return;
      const p = readClipboardEvent(e.clipboardData) ?? (e.clipboardData?.getData('text/plain') ? null : useTaskClip.getState().clip);
      const to = pasteTarget();
      if (!p || !to) return;
      e.preventDefault();
      void pasteTasks(p, to).then((ok) => ok && selection.clear());
    };
    const cut = onCopy('cut');
    const copy = onCopy('copy');
    document.addEventListener('cut', cut);
    document.addEventListener('copy', copy);
    document.addEventListener('paste', onPaste);
    return () => {
      document.removeEventListener('cut', cut);
      document.removeEventListener('copy', copy);
      document.removeEventListener('paste', onPaste);
    };
  }, []);
}
