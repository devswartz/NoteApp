// Pure helpers for a user-ordered list (workspace order, src/store/workspaceOrder.ts; drag in useListReorder.tsx).

/** `list` in the user's order: saved ids first (in that order), the rest after in their given order. */
export function sortWorkspaces<T extends { id: string }>(list: readonly T[], order: readonly string[]): T[] {
  if (!order.length) return [...list];
  const rank = new Map(order.map((id, i) => [id, i]));
  return list
    .map((w, i) => ({ w, i, r: rank.get(w.id) }))
    .sort((a, b) => (a.r ?? Infinity) - (b.r ?? Infinity) || a.i - b.i)
    .map((x) => x.w);
}

/** Move `id` to gap `gap` (0 = before the first, n = after the last) of `ids`; null when nothing changes. */
export function moveToGap(ids: readonly string[], id: string, gap: number): string[] | null {
  const from = ids.indexOf(id);
  if (from < 0) return null;
  const to = gap > from ? gap - 1 : gap;
  if (to === from) return null;
  const next = ids.filter((x) => x !== id);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, id);
  return next;
}

