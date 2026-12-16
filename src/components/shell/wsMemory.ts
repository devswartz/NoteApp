// The place last visited in each workspace, per user, on this device (pure rules; tests/wsMemory.test.ts).
// Switching from workspace A to B and back reopens A where you were: its view (Notes or Tasks), and in Notes the
// page, falling back to that page's section, then its notebook. Spec: docs/design/remember-page-per-workspace.md.
import type { RailView } from './sidebarState.ts';

/** What is remembered for one workspace. `notes` / `tasks` are the last paths (with query) visited in that view. */
export interface WsMemory {
  view?: RailView;
  notes?: string;
  tasks?: string;
  /** The notebook / section the last Notes page was in, for when that page is gone. */
  nb?: string;
  sec?: string;
}

/** Storage key: one entry per signed-in user and workspace, so two accounts on a device keep their own places. */
export const wsKey = (userId: string | undefined, wsId: string) => `${userId ?? ''}:${wsId}`;

export interface Existence {
  page(id: string): boolean;
  section(id: string): boolean;
  notebook(id: string): boolean;
}

export type NotesTarget = { kind: 'path'; path: string } | { kind: 'section'; id: string } | { kind: 'notebook'; id: string };

/**
 * Where Notes reopens in a workspace: the remembered path while its page / section / notebook still exists, else the
 * remembered section, else the remembered notebook, else undefined (the caller uses today's default). Never throws.
 */
export function resolveNotes(mem: WsMemory | undefined, wsId: string, has: Existence): NotesTarget | undefined {
  if (!mem) return undefined;
  const path = mem.notes;
  if (path && path.startsWith(`/w/${wsId}/`)) {
    const page = path.match(/\/p\/([^/?#]+)/)?.[1];
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    const sec = q.get('sec');
    const nb = q.get('nb');
    const alive = page ? has.page(page) : sec ? has.section(sec) : nb ? has.notebook(nb) : true;
    if (alive) return { kind: 'path', path };
  }
  if (mem.sec && has.section(mem.sec)) return { kind: 'section', id: mem.sec };
  if (mem.nb && has.notebook(mem.nb)) return { kind: 'notebook', id: mem.nb };
  return undefined;
}

/** The view a workspace reopens in: its own remembered one, else the device-wide last view. */
export const viewFor = (mem: WsMemory | undefined, lastView: RailView | undefined): RailView | undefined => mem?.view ?? lastView;

/** Merge a change into one workspace's memory; returns the same object when nothing changed. */
export function patchMemory(all: Record<string, WsMemory>, key: string, patch: Partial<WsMemory>): Record<string, WsMemory> {
  const cur = all[key] ?? {};
  if ((Object.keys(patch) as (keyof WsMemory)[]).every((k) => cur[k] === patch[k])) return all;
  return { ...all, [key]: { ...cur, ...patch } };
}
