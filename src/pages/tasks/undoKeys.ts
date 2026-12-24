// Ctrl/Cmd+Z and Ctrl+Y / Ctrl/Cmd+Shift+Z in the Tasks views: take back and re-apply the batch edits made there
// (store/taskHistory.ts). On a page the page's own undo does it (editor/pageUndo.ts).
import { useEffect } from 'react';
import { taskHistory } from '../../store/taskHistory.ts';

const SCOPE = 'tasks';

export function useTaskUndoKeys() {
  useEffect(() => {
    taskHistory.scope = SCOPE;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      const redo = (k === 'z' && e.shiftKey) || (k === 'y' && !e.shiftKey);
      if (k !== 'z' && !redo) return;
      // Text being typed (and a dialog's) has its own undo.
      if ((e.target as HTMLElement | null)?.closest?.('.ProseMirror, input:not([type="checkbox"]), textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      if (redo ? taskHistory.redo(SCOPE) : taskHistory.undo(SCOPE)) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (taskHistory.scope === SCOPE) taskHistory.scope = '';
    };
  }, []);
}
