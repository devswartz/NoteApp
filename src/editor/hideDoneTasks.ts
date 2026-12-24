// "Show completed tasks" on a page (the Task menu, ./TaskMenu.tsx): off hides the page's completed task lines (and
// the notes under them), except one with an open task under it. Remembered per page on this device (platform.kv); everyone else sees the page as they chose.
import { create } from 'zustand';
import { platform } from '../platform/index.ts';

const KEY = 'noteapp.hideDoneTasks';
/** The most recent few hundred pages are plenty; older choices drop off the end. */
const MAX = 300;

const read = (): string[] => {
  try {
    const v = JSON.parse(platform.kv.get(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(-MAX) : [];
  } catch {
    return [];
  }
};

export const useHiddenDone = create<{ pages: string[] }>(() => ({ pages: read() }));

/** Are completed tasks hidden on this page? */
export const useHideDone = (pageId: string | null | undefined) => useHiddenDone((s) => !!pageId && s.pages.includes(pageId));

export function setHideDone(pageId: string, hide: boolean) {
  const pages = useHiddenDone.getState().pages.filter((p) => p !== pageId);
  if (hide) pages.push(pageId);
  const next = pages.slice(-MAX);
  useHiddenDone.setState({ pages: next });
  try {
    platform.kv.set(KEY, JSON.stringify(next));
  } catch {
    // storage unavailable: the choice lasts for this visit only
  }
}

/** Re-read after initPlatform() swaps in a shell's storage. */
export function syncHideDone() {
  useHiddenDone.setState({ pages: read() });
}
