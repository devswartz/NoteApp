// What the right-click Copy takes when the selection is part of one line (pure: no DOM or store, so
// tests/copySlice.test.ts runs it in node). The words go on the clipboard the way Ctrl+C puts them there: as an open
// slice, so a paste in the middle of another line adds them to that line. Copied as blocks (selectionBlocks) they
// would paste as a paragraph or a bullet of their own and split the line they land in.
import type { Slice } from '@tiptap/pm/model';
import type { Selection } from '@tiptap/pm/state';

/**
 * The selection as an open slice when it is text inside one line and not the whole line; null otherwise (whole lines,
 * several lines, selected nodes and table cells are copied as blocks, with their bullets and numbers).
 */
export function inlineCopySlice(sel: Selection): Slice | null {
  if (sel.empty || (sel.toJSON() as { type?: string }).type !== 'text') return null;
  const { $from, $to } = sel;
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null;
  if ($from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size) return null; // the whole line: a block
  return sel.content();
}
