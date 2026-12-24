// The note's bulk bar (docs/design/task-model.md §5): what to do with the task lines picked in this page
// (./noteTaskSelection.ts). Floats at the bottom centre on desktop, sits at the bottom edge on a phone. Its actions are the
// Tasks list's bar's (src/pages/tasks/BulkActions.tsx: same items, order and labels). Keys while lines are picked: Esc clears, Delete/Backspace deletes, Ctrl/Cmd+X/C
// cut and copy them, Ctrl/Cmd+Shift+A picks every task line in the box you're in (again: the whole page).
// In selection mode from the Task menu's "Select tasks" the bar shows with nothing picked yet ("Tap tasks to select"),
// and Done (or Esc) ends the mode.
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useStore } from '../store.ts';
import { bulkDelete } from '../store/tasks.ts';
import { copyTasks, cutTasks } from '../store/taskClipboard.ts';
import { useIsMobile } from '../components/ui.tsx';
import { BulkActions } from '../pages/tasks/BulkActions.tsx';
import { noteSelection, useNoteSelection } from './noteTaskSelection.ts';
import { toastClearance } from '../pages/tasks/toastClearance.ts';
import '../styles/tasks.css'; // .bulk-bar

const inField = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('input, textarea, select, [role="dialog"], [role="menu"]');

export function NoteBulkBar({ pageId, canEdit }: { pageId: string; canEdit: boolean }) {
  const ids = useNoteSelection((s) => (s.pageId === pageId ? s.ids : null));
  const mode = useNoteSelection((s) => s.pageId === pageId && s.mode);
  const sticky = useNoteSelection((s) => s.pageId === pageId && s.mode && s.sticky);
  const tasks = useStore((s) => s.tasks);
  const isMobile = useIsMobile();

  // A new page: nothing picked. Lines that leave the page drop out.
  useEffect(() => () => noteSelection.clear(), [pageId]);
  useEffect(() => {
    const t = setTimeout(() => noteSelection.prune(), 0);
    return () => clearTimeout(t);
  }, [tasks]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // Ctrl/Cmd+Shift+A: every task line in the box the caret is in (pressed again: the whole page).
      if (mod && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a') {
        const box = (document.activeElement as HTMLElement | null)?.closest?.('.canvas-box, .editor-wrap') ?? null;
        e.preventDefault();
        if (!noteSelection.selectAll(pageId, box)) noteSelection.clear();
        (document.activeElement as HTMLElement | null)?.blur?.();
        return;
      }
      const s = useNoteSelection.getState();
      if (s.pageId !== pageId || !(s.ids.size || s.mode) || e.defaultPrevented) return;
      const list = noteSelection.ordered();
      if (e.key === 'Escape') {
        if (document.querySelector('[role="dialog"], .popover')) return; // Esc closes that first
        noteSelection.clear();
        return;
      }
      if (!s.ids.size) return;
      if (inField(e.target)) return;
      // The caret in the note's text: its keys are the editor's, except copy and cut with no text selected.
      if ((e.target as HTMLElement | null)?.closest?.('.ProseMirror') && !(mod && ['c', 'x'].includes(e.key.toLowerCase()) && window.getSelection()?.isCollapsed)) return;
      if (canEdit && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        void bulkDelete(list, { history: true });
        noteSelection.clear();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        copyTasks(list);
        noteSelection.clear();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === 'x' && canEdit) {
        e.preventDefault();
        cutTasks(list);
        noteSelection.clear();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pageId, canEdit]);

  if (!ids?.size && !sticky) return null;
  const list = [...(ids ?? [])];
  if (!list.length)
    return createPortal(
      <div ref={toastClearance} className={`bulk-bar note-bulk-bar is-empty ${isMobile ? 'is-phone' : ''}`} role="toolbar" aria-label="Selected tasks">
        <span className="bulk-count">{isMobile ? 'Tap tasks to select' : 'Click tasks to select them'}</span>
        <button type="button" className="btn-ghost btn-sm note-bulk-all" onClick={() => noteSelection.selectAll(pageId)}>
          Select all
        </button>
        <button type="button" className="btn btn-primary btn-sm note-bulk-done" title="End selecting (Esc)" onClick={() => noteSelection.clear()}>
          Done
        </button>
      </div>,
      document.body,
    );
  const clear = () => noteSelection.clear();
  // After an action the lines are let go; "Select tasks" mode stays on for the next pick (Done or Esc ends it).
  const after = () => {
    if (sticky) noteSelection.set(pageId, []);
    else clear();
  };
  // On the page's own layer its colours would follow the page colour: the bar sits on the app's.
  return createPortal(
    <div ref={toastClearance} className={`bulk-bar note-bulk-bar ${isMobile ? 'is-phone' : ''}`} role="toolbar" aria-label="Selected tasks">
      <span className="bulk-count">
        {list.length} task{list.length === 1 ? '' : 's'}
        {mode && (
          <button type="button" className="btn-ghost btn-sm note-bulk-all" onClick={() => noteSelection.selectAll(pageId)}>
            All
          </button>
        )}
      </span>
      <BulkActions list={list} canEdit={canEdit} done={after} letGo={after} keyHints={false} />
      {sticky ? (
        <button type="button" className="btn btn-primary btn-sm note-bulk-done" title="End selecting (Esc)" onClick={clear}>
          Done
        </button>
      ) : (
        <button className="btn-ghost icon-btn" title="Clear selection (Esc)" aria-label="Clear selection" onClick={clear}>
          <X size={16} />
        </button>
      )}
    </div>,
    document.body,
  );
}
