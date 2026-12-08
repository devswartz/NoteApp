// Pure parts of the task views' manual order (./manualOrder.ts).

/** At most this many ids are kept (a saved view's query is size-limited on the server). */
export const MAX_ORDER = 1500;

/** `tasks` in `order`: ranked ids first, in that order; the rest after, as they were. */
export function applyOrder<T extends { id: string }>(tasks: readonly T[], order: readonly string[]): T[] {
  if (!order.length) return [...tasks];
  const rank = new Map(order.map((id, i) => [id, i]));
  return tasks
    .map((t, i) => ({ t, i, r: rank.get(t.id) }))
    .sort((a, b) => (a.r ?? Infinity) - (b.r ?? Infinity) || a.i - b.i)
    .map((x) => x.t);
}

/**
 * The new stored order after one group's rows were rearranged on screen.
 * `prev`: the stored order; `shown`: every row on screen, in order; `before`/`after`: that group's ids before and after
 * the move. Ids in `prev` that aren't on screen (filtered out, in a folded group, done) keep their place after the
 * row that preceded them.
 */
export function nextOrder(prev: readonly string[], shown: readonly string[], before: readonly string[], after: readonly string[]): string[] {
  const moved = new Set(before);
  let k = 0;
  const onScreen = shown.map((id) => (moved.has(id) ? after[k++] ?? id : id));
  const shownSet = new Set(shown);
  const tail = new Map<string | null, string[]>();
  let last: string | null = null;
  for (const id of prev) {
    if (shownSet.has(id)) last = id;
    else tail.set(last, [...(tail.get(last) ?? []), id]);
  }
  const out = [...(tail.get(null) ?? [])];
  for (const id of onScreen) out.push(id, ...(tail.get(id) ?? []));
  return [...new Set(out)].slice(0, MAX_ORDER);
}

/** The order's key: a saved view by id, a built-in view by workspace and base. */
export const orderKey = (wsId: string, base: string, savedId: string | null) => (savedId ? `view:${savedId}` : `base:${wsId}:${base}`);

/** Stored query field → order (ids only, at most MAX_ORDER). */
export function orderOf(query: unknown): string[] | undefined {
  const o = query && typeof query === 'object' ? (query as { order?: unknown }).order : undefined;
  return Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string').slice(0, MAX_ORDER) : undefined;
}
