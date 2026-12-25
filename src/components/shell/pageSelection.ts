// Which pages a move takes when it starts on one page of the page list (pure: tests/pageSelection.test.ts). The
// selection itself (Ctrl/Cmd-click, Shift-click) lives in treeDnd.ts.

/**
 * The pages to move for a drag of, or "Move to…" on, page `id`: every selected page when `id` is one of several
 * selected, top to bottom as the list shows them (`order`; selected pages not in it go last), else just `id`.
 */
export function pagesToMove(id: string, selected: readonly string[], order: readonly string[]): string[] {
  const ids = [...new Set(selected)];
  if (ids.length < 2 || !ids.includes(id)) return [id];
  const rank = (x: string) => (order.indexOf(x) < 0 ? Infinity : order.indexOf(x));
  // (Array.sort is stable: pages that are not in the list keep the order they were picked in.)
  return ids.sort((x, y) => (rank(x) === rank(y) ? 0 : rank(x) - rank(y)));
}
