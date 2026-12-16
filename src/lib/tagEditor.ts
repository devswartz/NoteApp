// Rules for the tag editor in Settings → Workspaces → Tags (docs/design/tag-editor.md). Pure, so the unit tests and the UI share them.
import type { Tag } from '../../shared/types.ts';

export const TAG_NAME_MAX = 40;

/** The name as the server stores it: a leading `#` dropped, trimmed. */
export const cleanTagName = (raw: string) => raw.trim().replace(/^#+/, '').trim();

/** Why `raw` can't be a tag's name, or null. `exceptId`: the tag being renamed (its own name is fine). Case-insensitive, like the server. */
export function tagNameProblem(raw: string, tags: readonly Tag[], exceptId?: string): 'empty' | 'tooLong' | 'duplicate' | null {
  const name = cleanTagName(raw);
  if (!name) return 'empty';
  if (name.length > TAG_NAME_MAX) return 'tooLong';
  const key = name.toLowerCase();
  return tags.some((t) => t.id !== exceptId && t.name.toLowerCase() === key) ? 'duplicate' : null;
}

/** Catalogue key for "No tasks" / "1 task" / "{n} tasks". */
export const tagUsageKey = (n: number | undefined) => (!n ? 'tagEditor.usedNone' : n === 1 ? 'tagEditor.usedOne' : 'tagEditor.usedMany');
