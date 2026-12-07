// Where a new standalone task goes and who sees it (unified workspaces, chunk D; design decision 2).
// Tasks on a page follow the page (its workspace, no audience). Standalone tasks go to newTaskWorkspace()
// (the one workspace the task chips show, else the last one used, else the default) and are seen by their
// creator and assignee unless widened to a Team or the whole workspace. On servers with unified workspaces the
// audience is ALWAYS sent: the server treats a missing one as 'workspace' (old clients).
import { newTaskAudience, newTaskWorkspace, rememberTaskWorkspace, useUnified, type TaskAudienceChoice } from '../../store.ts';
import { st } from '../../store/state.ts';
import type { TaskAudience, TaskPatch } from '../../../shared/types.ts';

export interface Placement {
  workspaceId: string;
  audience: TaskAudienceChoice;
}

/** The default placement of a standalone task created now (null without a workspace). */
export function defaultPlacement(): Placement | null {
  const ws = newTaskWorkspace();
  if (!ws) return null;
  return { workspaceId: ws, audience: newTaskAudience(ws) };
}

/** Server has unified workspaces (so `audience` exists)? */
export const unifiedServer = () => useUnified.getState().unified === true;

/**
 * The create input and options for a standalone task with this placement: the audience fields (when the server
 * knows them) and the workspace. Remembers the choice for next time.
 */
export function placeStandalone<T extends TaskPatch & { title: string }>(input: T, p: Placement | null): [T, { workspaceId?: string }] {
  if (!p || !unifiedServer()) return [input, {}];
  rememberTaskWorkspace(p.workspaceId, p.audience);
  const out: T = { ...input, audience: p.audience.audience };
  if (p.audience.audience === 'team' && p.audience.teamId) out.teamId = p.audience.teamId;
  return [out, p.workspaceId === st().wsId ? {} : { workspaceId: p.workspaceId }];
}

/** Words for an audience, as the pickers show it. */
export function audienceLabel(a: TaskAudience | undefined, o: { teamName?: string; workspaceName?: string } = {}): string {
  if (a === 'private') return 'Only you and the assignee';
  if (a === 'team') return o.teamName ? `Team ${o.teamName}` : 'A Team';
  return o.workspaceName ? `Everyone in ${o.workspaceName}` : 'Everyone in the workspace';
}

/** Short words for the new-task chip. */
export function audienceChipLabel(a: TaskAudienceChoice, o: { teamName?: string; workspaceName?: string } = {}): string {
  if (a.audience === 'private') return 'Only us';
  if (a.audience === 'team') return o.teamName ?? 'Team';
  return o.workspaceName ? `Everyone in ${o.workspaceName}` : 'Everyone';
}
