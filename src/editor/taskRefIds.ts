// taskRef bookkeeping on ProseMirror documents (pure, unit-tested).
import type { Node as PMNode } from '@tiptap/pm/model';

export function taskRefIds(doc: PMNode): Set<string> {
  const ids = new Set<string>();
  doc.descendants((node) => {
    if (node.type.name === 'taskRef' && node.attrs.taskId) ids.add(node.attrs.taskId as string);
    return !node.isTextblock;
  });
  return ids;
}

/** Which tasks an undo/redo transaction removed and re-added. Pure, for tests. */
export function undoRedoChanges(before: PMNode, after: PMNode) {
  const a = taskRefIds(before);
  const b = taskRefIds(after);
  return { removed: [...a].filter((id) => !b.has(id)), added: [...b].filter((id) => !a.has(id)) };
}

/**
 * Decides what undo/redo does to tasks created in this session (see undoTasks.ts).
 *
 * A task is *eligible* while its taskRef has only ever been added or removed by its own
 * convert (and undo/redo of that convert). Once an ordinary edit removes the taskRef
 * (deleting the line, cutting it, a collaborator's change), the task is no longer
 * eligible: from then on removals follow the normal rule, so the task becomes
 * standalone, even if a later redo re-removes the taskRef.
 */
export class UndoTaskTracker {
  private eligible = new Set<string>();
  /** Deleted by an undo; a redo that brings the taskRef back recreates it. */
  private deleted = new Set<string>();

  created(id: string) {
    this.eligible.add(id);
  }

  hasEligible() {
    return this.eligible.size > 0;
  }

  /** An ordinary (non undo/redo) edit removed these taskRefs. */
  editRemoved(ids: Iterable<string>) {
    for (const id of ids) this.eligible.delete(id);
  }

  /** An undo/redo transaction removed and added these taskRefs. */
  undoRedo(removed: string[], added: string[]): { remove: string[]; recreate: string[] } {
    const remove = removed.filter((id) => this.eligible.has(id) && !this.deleted.has(id));
    const recreate = added.filter((id) => this.deleted.has(id));
    remove.forEach((id) => this.deleted.add(id));
    recreate.forEach((id) => this.deleted.delete(id));
    return { remove, recreate };
  }
}

/** taskRef ids that a transaction's steps deleted (scans only the deleted ranges, so it's cheap per keystroke). */
export function taskRefsDeletedBy(tr: { steps: { getMap(): { forEach(f: (oldStart: number, oldEnd: number) => void): void } }[]; docs: PMNode[] }): Set<string> {
  const out = new Set<string>();
  tr.steps.forEach((step, i) => {
    const doc = tr.docs[i];
    step.getMap().forEach((oldStart, oldEnd) => {
      if (oldEnd <= oldStart) return;
      const end = Math.min(oldEnd, doc.content.size);
      doc.nodesBetween(oldStart, end, (node, pos) => {
        // Only tasks wholly inside the deleted range: typing in the notes under a task changes that task's
        // content, it doesn't remove the task.
        if (node.type.name === 'taskRef' && node.attrs.taskId && pos >= oldStart && pos + node.nodeSize <= end) out.add(node.attrs.taskId as string);
        return !node.isTextblock;
      });
    });
  });
  return out;
}

/** Where a task's line is in an editor's document, as the server takes it with a delete (server/taskTrash.ts ClientAnchor). */
export interface TaskLineAnchor {
  /** The page fragment the editor edits ('default' or 'box:<id>'). */
  box: string;
  /** Child indexes from the document down to the line. */
  path: number[];
  /** The task whose notes the line is in, if any. */
  parentTaskId: string | null;
  /** The line with its notes, as ProseMirror JSON. */
  node: Record<string, unknown>;
}

/** The anchor of task `id`'s line in `doc` (the document before the line was deleted), or null if it isn't there. */
export function taskLineAnchor(doc: PMNode, id: string, box: string): TaskLineAnchor | null {
  const walk = (node: PMNode, path: number[], parentTaskId: string | null): TaskLineAnchor | null => {
    if (node.isTextblock) return null;
    for (let i = 0; i < node.childCount; i++) {
      const child = node.child(i);
      if (child.type.name === 'taskRef' && child.attrs.taskId === id) return { box, path: [...path, i], parentTaskId, node: child.toJSON() as Record<string, unknown> };
      const hit = walk(child, [...path, i], child.type.name === 'taskRef' && child.attrs.taskId ? (child.attrs.taskId as string) : parentTaskId);
      if (hit) return hit;
    }
    return null;
  };
  return walk(doc, [], null);
}
