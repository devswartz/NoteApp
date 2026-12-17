// Which tag chips a task line on a page shows: the first few, then "+N" (the full list is in its tooltip).
import type { Tag } from '../../shared/types.ts';

export const LINE_TAGS_MAX = 3;

export interface LineTags {
  shown: Tag[];
  /** How many more tags than are shown (0: none). */
  more: number;
  /** Every tag name, comma separated: the tooltip of the "+N" chip. */
  title: string;
}

/** Tag ids → known tags (an id with no tag, e.g. just deleted, is skipped), split into shown chips and a "+N" rest. */
export function lineTags(tagIds: readonly string[] | undefined, tags: readonly Tag[], max = LINE_TAGS_MAX): LineTags {
  const own = (tagIds ?? []).map((id) => tags.find((t) => t.id === id)).filter((t): t is Tag => !!t);
  return { shown: own.slice(0, max), more: Math.max(0, own.length - max), title: own.map((t) => t.name).join(', ') };
}
