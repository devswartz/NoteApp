// The note's bulk bar (docs/design/task-model.md §5): what to do with the task lines picked in this page
// (./noteTaskSelection.ts). Floats at the bottom centre on desktop, sits at the bottom edge on a phone. Every action is one
// request with one Undo: Complete/Reopen, Due, Assign, Priority, Move to page…, Cut, Copy, Delete (to Trash), and in ⋯
// Copy link and Break free from page. Keys while lines are picked: Esc clears, Delete/Backspace deletes, Ctrl/Cmd+X/C
// cut and copy them, Ctrl/Cmd+Shift+A picks every task line in the box you're in (again: the whole page).
// In selection mode from the Task menu's "Select tasks" the bar shows with nothing picked yet ("Tap tasks to select"),
// and Done (or Esc) ends the mode.
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, CheckCircle2, Copy, Flag, FolderInput, Link2, Link2Off, MoreHorizontal, RotateCcw, Scissors, Trash2, UserRound, X } from 'lucide-react';
import { useStore } from '../store.ts';
import { bulkDelete, bulkUpdate, lookupTask } from '../store/tasks.ts';
import { copyTaskLinks, copyTasks, cutTasks } from '../store/taskClipboard.ts';
import { detachTasks } from '../store/taskPlacement.ts';
import { openPlaceDialog } from '../components/TaskPlaceDialog.tsx';
import { AssigneeMenu, DueMenu, PriorityMenu } from '../components/TaskControls.tsx';
import { Dropdown, MenuItem, MOD, keyLabel, useIsMobile } from '../components/ui.tsx';
import { noteSelection, useNoteSelection } from './noteTaskSelection.ts';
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
        void bulkDelete(list);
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
      <div className={`bulk-bar note-bulk-bar is-empty ${isMobile ? 'is-phone' : ''}`} role="toolbar" aria-label="Selected tasks">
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
  const allDone = list.every((id) => lookupTask(id)?.status === 'done');
  const clear = () => noteSelection.clear();
  // After an action the lines are let go; "Select tasks" mode stays on for the next pick (Done or Esc ends it).
  const after = (fn: () => void) => () => {
    fn();
    if (sticky) noteSelection.set(pageId, []);
    else clear();
  };
  // On the page's own layer its colours would follow the page colour: the bar sits on the app's.
  return createPortal(
    <div className={`bulk-bar note-bulk-bar ${isMobile ? 'is-phone' : ''}`} role="toolbar" aria-label="Selected tasks">
      <span className="bulk-count">
        {list.length} task{list.length === 1 ? '' : 's'}
        {mode && (
          <button type="button" className="btn-ghost btn-sm note-bulk-all" onClick={() => noteSelection.selectAll(pageId)}>
            All
          </button>
        )}
      </span>
      {canEdit && (
        <>
          <button className="btn-ghost btn-sm" onClick={after(() => void bulkUpdate(list, { status: allDone ? 'open' : 'done' }, allDone ? 'Reopened' : 'Completed'))}>
            {allDone ? <RotateCcw size={15} /> : <CheckCircle2 size={15} />} <span className="bulk-label">{allDone ? 'Reopen' : 'Complete'}</span>
          </button>
          <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><CalendarDays size={15} /> <span className="bulk-label">Due</span></>} title="Due date" placement="top-start">
            <DueMenu value={null} onChange={(dueDate) => void bulkUpdate(list, { dueDate }, 'Rescheduled')} />
          </Dropdown>
          <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><UserRound size={15} /> <span className="bulk-label">Assign</span></>} title="Assign" placement="top-start">
            <AssigneeMenu value={null} onChange={(assigneeId) => void bulkUpdate(list, { assigneeId }, 'Reassigned')} />
          </Dropdown>
          {!isMobile && (
            <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><Flag size={15} /> <span className="bulk-label">Priority</span></>} title="Priority" placement="top-start">
              <PriorityMenu value={4} onChange={(priority) => void bulkUpdate(list, { priority }, 'Priority set')} />
            </Dropdown>
          )}
          <button className="btn-ghost btn-sm" title="Move to another page" onClick={after(() => openPlaceDialog(list, 'page'))}>
            <FolderInput size={15} /> <span className="bulk-label">Move…</span>
          </button>
          {!isMobile && (
            <button className="btn-ghost btn-sm" title={`Cut (${keyLabel(MOD, 'X')}): they stay faded until you paste`} onClick={after(() => cutTasks(list))}>
              <Scissors size={15} /> <span className="bulk-label">Cut</span>
            </button>
          )}
        </>
      )}
      {!isMobile && (
        <button className="btn-ghost btn-sm" title={`Copy (${keyLabel(MOD, 'C')}): pasting makes copies`} onClick={after(() => copyTasks(list))}>
          <Copy size={15} /> <span className="bulk-label">Copy</span>
        </button>
      )}
      <Dropdown buttonClass={`btn-ghost btn-sm bulk-more ${isMobile ? '' : 'icon-btn'}`} trigger={<><MoreHorizontal size={16} />{isMobile && <span className="bulk-label">More</span>}</>} title="More" placement="top-start">
        <div className="menu" role="menu" aria-label="More actions">
          {isMobile &&
            canEdit &&
            ([1, 2, 3, 4] as const).map((pr) => (
              <MenuItem key={pr} icon={<Flag size={15} />} onSelect={after(() => void bulkUpdate(list, { priority: pr }, 'Priority set'))}>
                {pr === 4 ? 'No priority' : `Priority ${pr}`}
              </MenuItem>
            ))}
          {isMobile && canEdit && (
            <MenuItem icon={<Scissors size={15} />} onSelect={after(() => cutTasks(list))}>
              Cut
            </MenuItem>
          )}
          {isMobile && (
            <MenuItem icon={<Copy size={15} />} onSelect={after(() => copyTasks(list))}>
              Copy
            </MenuItem>
          )}
          <MenuItem icon={<Link2 size={15} />} onSelect={after(() => copyTaskLinks(list))}>
            Copy link{list.length === 1 ? '' : 's'}
          </MenuItem>
          {canEdit && (
            <MenuItem icon={<Link2Off size={15} />} onSelect={after(() => void detachTasks(list))}>
              Break free from page
            </MenuItem>
          )}
          {isMobile && canEdit && (
            <MenuItem icon={<Trash2 size={15} />} danger onSelect={after(() => void bulkDelete(list))}>
              Delete
            </MenuItem>
          )}
        </div>
      </Dropdown>
      {canEdit && !isMobile && (
        <button className="btn-ghost btn-sm danger" title="Move to Trash (Delete)" onClick={after(() => void bulkDelete(list))}>
          <Trash2 size={15} /> <span className="bulk-label">Delete</span>
        </button>
      )}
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
