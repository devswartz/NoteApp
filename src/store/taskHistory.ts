// Undo history of task actions on several tasks (batch edits from the bulk bars, the ribbon's Task group, moves).
// Tasks live on the server, not in the page's Yjs doc, so Y.UndoManager can't hold them: each action records how to take
// itself back and re-apply itself. A page's undo (editor/pageUndo.ts) reads the steps of its page and orders them with
// its own by `seq`; the Tasks views use the 'tasks' scope (pages/TasksView.tsx).

/** One order for every undoable change on this device (the Yjs stack items are stamped from it too). */
let counter = 0;
export const nextSeq = () => ++counter;

export interface Step {
  undo: () => unknown;
  redo: () => unknown;
}
export interface Entry extends Step {
  seq: number;
  /** Where it was done: a page's id, or 'tasks'. */
  scope: string;
}
type Kind = 'undo' | 'redo';

const LIMIT = 100;

export class ActionHistory {
  /** The view the user is in: where the next recorded step belongs. */
  scope = '';
  private stacks: Record<Kind, Entry[]> = { undo: [], redo: [] };
  private listeners = new Set<(recorded: Entry | null) => void>();
  private pending = new Map<Entry, Promise<unknown>>();

  /** A new action: it goes on the undo stack, and nothing in its scope can be redone any more. */
  record(step: Step, scope = this.scope): Entry {
    const entry: Entry = { ...step, scope, seq: nextSeq() };
    this.stacks.redo = this.stacks.redo.filter((e) => e.scope !== scope);
    this.stacks.undo = [...this.stacks.undo, entry].slice(-LIMIT);
    this.emit(entry);
    return entry;
  }

  top(kind: Kind, scope: string): Entry | undefined {
    return this.stacks[kind].findLast((e) => e.scope === scope);
  }
  undo = (scope: string) => this.run('undo', this.top('undo', scope));
  redo = (scope: string) => this.run('redo', this.top('redo', scope));

  /** A toast's Undo: take back that step, wherever it is in the stack (nothing when it was undone already). */
  undoEntry(entry: Entry) {
    if (!this.stacks.undo.includes(entry)) return;
    if (this.top('undo', entry.scope) === entry) return void this.run('undo', entry);
    this.drop(entry);
    this.call(entry, entry.undo);
  }

  /** Forget a step (its action failed). */
  drop(entry: Entry) {
    this.stacks.undo = this.stacks.undo.filter((e) => e !== entry);
    this.stacks.redo = this.stacks.redo.filter((e) => e !== entry);
    this.emit(null);
  }

  clearRedo(scope: string) {
    if (!this.top('redo', scope)) return;
    this.stacks.redo = this.stacks.redo.filter((e) => e.scope !== scope);
    this.emit(null);
  }

  /** Forget a scope (its page closed), or everything. */
  clear(scope?: string) {
    for (const kind of ['undo', 'redo'] as const) this.stacks[kind] = scope === undefined ? [] : this.stacks[kind].filter((e) => e.scope !== scope);
    this.emit(null);
  }

  /** `recorded` is the new step when a new action was made, else null. */
  subscribe(fn: (recorded: Entry | null) => void) {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  private run(kind: Kind, entry: Entry | undefined): boolean {
    if (!entry) return false;
    const other: Kind = kind === 'undo' ? 'redo' : 'undo';
    this.stacks[kind] = this.stacks[kind].filter((e) => e !== entry);
    entry.seq = nextSeq();
    this.stacks[other] = [...this.stacks[other], entry];
    this.call(entry, kind === 'undo' ? entry.undo : entry.redo);
    this.emit(null);
    return true;
  }

  /** Run at once, or after this step's previous run when that is still going (undo then redo in quick succession). */
  private call(entry: Entry, fn: () => unknown) {
    const before = this.pending.get(entry);
    const result = before ? before.then(fn, fn) : fn();
    if (!(result instanceof Promise)) return;
    const done = result.catch(() => undefined).then(() => void (this.pending.get(entry) === done && this.pending.delete(entry)));
    this.pending.set(entry, done);
  }

  private emit(recorded: Entry | null) {
    for (const fn of [...this.listeners]) fn(recorded);
  }
}

export const taskHistory = new ActionHistory();
