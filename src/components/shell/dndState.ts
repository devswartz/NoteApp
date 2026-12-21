// Drag-and-drop state of the sidebar tree and the highlight safety net (no store/router imports: unit-tested in
// tests/dndHighlight.test.ts). The moves and handlers are in treeDnd.ts.
import { create } from 'zustand';

export type DragKind = 'page' | 'section' | 'notebook' | 'favorite' | 'view';
export type Where = 'before' | 'after' | 'inside';

export interface DndState {
  /** `ids`: the whole multi-page selection, in display order, when a selected page is dragged. */
  drag: { kind: DragKind; id: string; ids?: string[]; /** A notebook drag: the workspace it comes from (the switcher's groups). */ wsId?: string } | null;
  drop: { kind: DragKind | 'favorites' | 'workspace'; id: string; where: Where } | null;
}

export const useDnd = create<DndState>(() => ({ drag: null, drop: null }));

/**
 * Drag highlights must never outlive the drag. Row handlers alone can't guarantee that: `dragend` fires on the dragged
 * row, which is gone when a drop moved it elsewhere; a refused drop or a release over a gap fires no `dragleave` we see;
 * Esc only ends the drag on the source. This safety net sits on the window (installed once, `target` is injectable for tests):
 *   - dragend / drop (after the row handlers ran) / Esc  → everything cleared
 *   - dragover that no target accepted (not default-prevented) → the old highlight is cleared
 *   - dragleave out of the window (no relatedTarget) → highlight cleared
 */
export const clearDnd = () => {
  const s = useDnd.getState();
  if (s.drag || s.drop) useDnd.setState({ drag: null, drop: null });
};
export function installDndSafetyNet(target: EventTarget): () => void {
  const later = () => void setTimeout(clearDnd, 0);
  const ons: [string, (e: Event) => void][] = [
    ['dragend', clearDnd],
    ['drop', later],
    ['keydown', (e) => (e as KeyboardEvent).key === 'Escape' && clearDnd()],
    ['dragover', (e) => !e.defaultPrevented && useDnd.getState().drop && useDnd.setState({ drop: null })],
    ['dragleave', (e) => !(e as { relatedTarget?: unknown }).relatedTarget && useDnd.getState().drop && useDnd.setState({ drop: null })],
  ];
  for (const [n, f] of ons) target.addEventListener(n, f);
  return () => ons.forEach(([n, f]) => target.removeEventListener(n, f));
}
if (typeof window !== 'undefined') installDndSafetyNet(window);

/**
 * The Notes panes follow the open page's section. When the open page is the one moved to another section, keep the panes
 * on the section it came from (the user is organising that one); the page stays open. Cleared by navigating elsewhere.
 */
export const usePanePin = create<{ pin: { pageId: string; sectionId: string } | null }>(() => ({ pin: null }));
export const clearPanePin = () => {
  if (usePanePin.getState().pin) usePanePin.setState({ pin: null });
};
