// Members, Teams and tags of a workspace other than the current one (unified workspaces, chunk D):
// tasks from every workspace share one list, and their rows and pickers need the task's own
// workspace's people. The current workspace's come from the main store as before; others are
// fetched once per session (and cached for offline) when a task from there is shown.
import { create } from 'zustand';
import { useEffect, useMemo } from 'react';
import { cached } from '../../store/cache.ts';
import { useStore } from '../../store.ts';
import type { Member, Tag, Team } from '../../../shared/types.ts';

export interface WsPeople {
  members: Member[];
  teams: Team[];
  tags: Tag[];
}

const EMPTY: WsPeople = { members: [], teams: [], tags: [] };

export const useWsPeopleStore = create<Record<string, WsPeople>>(() => ({}));
const loading = new Set<string>();

/** Fetch another workspace's members, Teams and tags (once per session). */
export function loadWsPeople(wsId: string, force = false): Promise<void> {
  if (!force && (loading.has(wsId) || useWsPeopleStore.getState()[wsId])) return Promise.resolve();
  loading.add(wsId);
  return Promise.all([
    cached<{ members: Member[] }>(`members:${wsId}`, `/workspaces/${wsId}/members`)
      .then((r) => r.members)
      .catch(() => [] as Member[]),
    cached<Team[]>(`teams:${wsId}`, `/workspaces/${wsId}/teams`).catch(() => [] as Team[]),
    cached<Tag[]>(`tags:${wsId}`, `/workspaces/${wsId}/tags`).catch(() => [] as Tag[]),
  ])
    .then(([members, teams, tags]) => useWsPeopleStore.setState({ [wsId]: { members, teams, tags } }))
    .finally(() => loading.delete(wsId));
}

/** Forget the cache (sign-out). */
export function resetWsPeople() {
  useWsPeopleStore.setState({}, true);
}

/** The people of a workspace: the main store's for the current one, else fetched on first use. */
export function useWsPeople(wsId: string | null | undefined): WsPeople {
  const current = useStore((s) => s.wsId);
  const isCurrent = !wsId || wsId === current;
  const members = useStore((s) => s.members);
  const teams = useStore((s) => s.teams);
  const tags = useStore((s) => s.tags);
  const other = useWsPeopleStore((s) => (isCurrent ? undefined : s[wsId!]));
  useEffect(() => {
    if (!isCurrent && wsId) void loadWsPeople(wsId);
  }, [isCurrent, wsId]);
  const mine = useMemo(() => ({ members, teams, tags }), [members, teams, tags]);
  return isCurrent ? mine : (other ?? EMPTY);
}
