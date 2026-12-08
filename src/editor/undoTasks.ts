// What happens to a task when its line leaves a note.
//
// Deleting a task's line from a note deletes the task (Devon, 2026-11-17: "Deleting them on the
// note should absolutely delete them from tasks"): a selection deleted, Backspace, Delete.
// The task goes to Trash on the server with where its line was (deleteTasksRemovedFromPage sends
// the line's anchor, server/taskTrash.ts), so Restore or the toast's Undo puts task and line back.
// Ctrl+Z, which brings the line back itself, brings the task back from Trash too: the task line's
// node view sees a task this tab deleted and restores it (restoreDeletedFromPage), whichever undo put
// it back (this editor's, the page's, or a text box's Undo). A redo that removes it again deletes it again.
//
// Not a delete: Cut (the line is on its way to be pasted, here or in another note; never pasted,
// the task becomes standalone when the note is saved, see syncPageTasks), a drag-and-drop move,
// an edit that only moves the line within the note, and a collaborator's edit (their editor
// deletes the task; this one only follows).
//
// Undoing a convert-to-task (or a "[] " task) shouldn't leave a task behind either: an undo that
// removes a taskRef this session created deletes the task (to Trash, quietly), and a redo restores it
// (UndoTaskTracker in taskRefIds.ts).
import { Extension } from '@tiptap/core';
import { ySyncPluginKey } from '@tiptap/y-tiptap';
import { deleteTask, useStore } from '../store.ts';
import { deleteTasksRemovedFromPage, restoreTrashedTask, wasRestoredFromPage } from '../store/tasks.ts';
import { UndoTaskTracker, taskLineAnchor, taskRefIds, taskRefsDeletedBy, undoRedoChanges, type TaskLineAnchor } from './taskRefIds.ts';

const tracker = new UndoTaskTracker();

/** Tasks created from this editor session (convert, "[] ", insert, Enter in a task). */
export function markCreatedHere(taskId: string) {
  tracker.created(taskId);
}

/** Transactions that take task lines out of the note without deleting them: they're being moved. */
const MOVES = new Set(['cut', 'drop']);

export const UndoTasks = Extension.create<{ field: string }>({
  name: 'undoTasks',
  addOptions() {
    return { field: 'default' }; // the page fragment this editor edits: where a deleted line was
  },
  onTransaction({ transaction: tr }) {
    if (!tr.docChanged) return;
    const meta = tr.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean; isChangeOrigin?: boolean } | undefined;
    if (!meta?.isUndoRedoOperation) {
      // A collaborator's change (or the server's): their editor deals with their tasks.
      if (meta?.isChangeOrigin) {
        if (tracker.hasEligible()) tracker.editRemoved(undoRedoChanges(tr.before, tr.doc).removed);
        return;
      }
      const deleted = taskRefsDeletedBy(tr);
      if (!deleted.size) return;
      // An ordinary edit that removes a taskRef ends its undo eligibility.
      tracker.editRemoved(deleted);
      if (MOVES.has(tr.getMeta('uiEvent') as string)) return;
      // Lines moved within the note (or put back by the same transaction) are still there.
      const still = taskRefIds(tr.doc);
      const gone = [...deleted].filter((id) => !still.has(id));
      if (gone.length && this.editor.isEditable) {
        const anchors = new Map<string, TaskLineAnchor>();
        for (const id of gone) {
          const a = taskLineAnchor(tr.before, id, this.options.field);
          if (a) anchors.set(id, a);
        }
        deleteTasksRemovedFromPage(gone, anchors);
      }
      return;
    }
    const changes = undoRedoChanges(tr.before, tr.doc);
    const { remove, recreate } = tracker.undoRedo(changes.removed, changes.added);
    for (const id of remove) {
      if (!useStore.getState().tasks[id]) continue;
      void deleteTask(id); // undoing its creation: to Trash, no toast; a redo restores it
    }
    // A redo of a deleted line: a task brought back with it by the undo goes again.
    const again = changes.removed.filter((id) => !remove.includes(id) && wasRestoredFromPage(id));
    if (again.length) deleteTasksRemovedFromPage(again);
    for (const id of recreate) void restoreTrashedTask(id, { placeLine: false, quiet: true });
  },
});
