// Which task groups are folded, per view and per grouping, remembered on this device (localStorage). The Mac app folds
// a group from its heading's chevron (TaskViewUI.swift groupHeading); the web does the same and also remembers it.
// A group is open by default; a key is stored only while its group is folded.

/** One localStorage entry: view name → folded group keys. */
export const COLLAPSED_STORAGE_KEY = 'notivelo.tasks.collapsed';

/** What the folded groups are remembered under: the open view (a saved view's id, else the built-in view) and its grouping. */
export const collapseName = (view: { savedId: string | null; base: string }, group: string): string => `${view.savedId ?? view.base}:${group}`;

/** The folded group keys of one view (none when nothing is stored or the storage is unreadable). */
export function readCollapsed(name: string): string[] {
  try {
    const all = JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    return Array.isArray(all[name]) ? (all[name] as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function writeCollapsed(name: string, keys: string[]): void {
  try {
    const all = (JSON.parse(localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? '{}') ?? {}) as Record<string, unknown>;
    if (keys.length) all[name] = keys.slice(-500);
    else delete all[name];
    localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify(all));
  } catch {
    /* storage full or off: folding still works for this visit */
  }
}

/** The keys with `key` folded if it was open, open if it was folded. */
export const toggleKey = (keys: readonly string[], key: string): string[] => (keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]);
