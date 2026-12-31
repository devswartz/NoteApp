// Which pages a move takes when it starts on one page of the page list (pure: tests/pageSelection.test.ts). The
// selection itself (Ctrl/Cmd-click, Shift-click) lives in treeDnd.ts.

/**
 * The pages to move for a drag of, or "Move to…" on, page `id`: every selected page when `id` is one of several
 * selected, top to bottom as the list shows them (`order`), else just `id`. Only pages in the list on screen are
 * taken: a selected page that is not in `order` (another section's, or one that is gone) is left out, so the number
 * always equals the highlighted rows.
 */
export function pagesToMove(id: string, selected: readonly string[], order: readonly string[]): string[] {
  const picked = new Set(selected);
  if (!picked.has(id)) return [id];
  const ids = order.filter((x, i) => picked.has(x) && order.indexOf(x) === i);
  return ids.length < 2 || !ids.includes(id) ? [id] : ids;
}

/** The selected pages that are still in the list on screen (`order`), in the order they were picked. */
export const selectedOnScreen = (selected: readonly string[], order: readonly string[]): string[] => selected.filter((x) => order.includes(x));
