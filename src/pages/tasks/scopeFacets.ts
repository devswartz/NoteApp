// The people, Teams, tags and notebooks of the workspaces the task list shows (docs/rewrite/tasks-workspaces-calendar.md
// §4): pickers, grouping and matching use these instead of the current workspace's. Members are one list by user id;
// tags and Teams are merged by name (./scope.ts). The current workspace's come from the main store; others are
// fetched once per session (./wsPeople.ts).
import { useEffect, useMemo } from 'react';
import { useStore } from '../../store.ts';
import { useUnified } from '../../store/unified.ts';
import type { Member, Tag, Team, Tree } from '../../../shared/types.ts';
import { useMyWorkspaces, useShowWorkspaces } from './WorkspaceChips.tsx';
import { loadWsPeople, useWsPeopleStore, type WsPeople } from './wsPeople.ts';
import { mergeByName, selectedWorkspaces, unionById, type MergedName } from './scope.ts';

export interface ScopeFacets {
  /** The selected workspaces, in the user's order (just the current one on servers without unified workspaces). */
  workspaces: string[];
  /** Several workspaces are shown. */
  across: boolean;
  /** Everyone in them, once each. */
  members: Member[];
  /** Every Team and tag in them (ids differ per workspace; see merged*). */
  teams: Team[];
  tags: Tag[];
  /** Tags and Teams by name: one entry per name with every id it has. */
  mergedTags: MergedName[];
  mergedTeams: MergedName[];
  /** Each selected workspace's own people, Teams and tags. */
  byWs: Record<string, WsPeople>;
  /** Notebooks, sections and pages of every workspace the user can see (ids are unique), for filters and grouping. */
  tree: Tree;
}

/** The workspaces the task list shows, in the user's order. */
export function useSelectedWorkspaces(): string[] {
  const all = useMyWorkspaces();
  const filter = useUnified((s) => s.taskWorkspaceFilter);
  const across = useShowWorkspaces();
  const current = useStore((s) => s.wsId);
  return useMemo(() => {
    if (!across) return current ? [current] : [];
    return selectedWorkspaces(filter, all.map((w) => w.id));
  }, [across, current, filter, all]);
}

/** The current workspace's tree plus every other workspace's notebooks, sections and pages (GET /tree). */
export function useAllTree(): Tree {
  const tree = useStore((s) => s.tree);
  const utree = useUnified((s) => s.tree);
  return useMemo(() => {
    if (!utree) return tree;
    const uniq = <T extends { id: string }>(a: readonly T[], b: readonly T[]) => unionById([a, b]);
    return {
      ...tree,
      notebooks: uniq(tree.notebooks, utree.workspaces.flatMap((w) => w.notebooks)),
      sections: uniq(tree.sections, utree.sections),
      pages: uniq(tree.pages, utree.pages),
    };
  }, [tree, utree]);
}

export function useScopeFacets(): ScopeFacets {
  const workspaces = useSelectedWorkspaces();
  const current = useStore((s) => s.wsId);
  const members = useStore((s) => s.members);
  const teams = useStore((s) => s.teams);
  const tags = useStore((s) => s.tags);
  const others = useWsPeopleStore();
  const tree = useAllTree();
  const key = workspaces.join(',');
  useEffect(() => {
    for (const w of workspaces) if (w !== current) void loadWsPeople(w);
  }, [key, current]);
  return useMemo(() => {
    const byWs: Record<string, WsPeople> = {};
    for (const w of workspaces) byWs[w] = w === current ? { members, teams, tags } : (others[w] ?? { members: [], teams: [], tags: [] });
    const lists = workspaces.map((w) => byWs[w]);
    return {
      workspaces,
      across: workspaces.length > 1,
      members: unionById(lists.map((l) => l.members)),
      teams: lists.flatMap((l) => l.teams),
      tags: lists.flatMap((l) => l.tags),
      mergedTags: mergeByName(workspaces.map((w) => ({ wsId: w, items: byWs[w].tags }))),
      mergedTeams: mergeByName(workspaces.map((w) => ({ wsId: w, items: byWs[w].teams }))),
      byWs,
      tree,
    };
  }, [key, current, members, teams, tags, others, tree]);
}

/** The people, Teams and tags of the given workspaces (e.g. the selected tasks'), loading those not loaded yet. */
export function usePeopleOf(wsIds: readonly string[]): Record<string, WsPeople> {
  const current = useStore((s) => s.wsId);
  const members = useStore((s) => s.members);
  const teams = useStore((s) => s.teams);
  const tags = useStore((s) => s.tags);
  const others = useWsPeopleStore();
  const key = [...new Set(wsIds)].sort().join(',');
  useEffect(() => {
    for (const w of key.split(',')) if (w && w !== current) void loadWsPeople(w);
  }, [key, current]);
  return useMemo(() => {
    const out: Record<string, WsPeople> = {};
    for (const w of key.split(',').filter(Boolean)) out[w] = w === current ? { members, teams, tags } : (others[w] ?? { members: [], teams: [], tags: [] });
    return out;
  }, [key, current, members, teams, tags, others]);
}
