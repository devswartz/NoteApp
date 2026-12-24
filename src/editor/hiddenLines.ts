// Which task lines the page hides now ("Show completed tasks" off, ./hideDoneTasks.ts). The rule itself is CSS
// (editor.css: a completed line, unless an open task is under it); this asks the screen, so keys and drags that act on
// "the line above" always agree with what is shown.
import type { EditorView } from '@tiptap/pm/view';
import type { IsHidden } from './taskChildren.ts';

/** Is this task line, or a task it is under, hidden? (A line under a folded task doesn't count as hidden.) */
export function isHiddenLine(line: Element): boolean {
  for (let el: Element | null | undefined = line; el; el = el.parentElement?.closest('.task-ref')) {
    if (el.classList.contains('is-done') && getComputedStyle(el).display === 'none') return true;
  }
  return false;
}

/** For the functions in ./taskChildren.ts: the lines hidden in this editor. */
export const hiddenIn =
  (view: EditorView): IsHidden =>
  (node, pos) => {
    if (node.type.name !== 'taskRef') return false;
    const dom = view.nodeDOM(pos);
    if (!(dom instanceof HTMLElement)) return false;
    const line = dom.matches('.task-ref') ? dom : dom.querySelector('.task-ref');
    return !!line && isHiddenLine(line);
  };
