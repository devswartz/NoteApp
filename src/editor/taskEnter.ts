// Enter on a task line starts the next task with the same settings (docs/design/task-enter-copies-settings.md).
import type { Member, Tag, Task, TaskPatch, Team } from '../../shared/types.ts';

/**
 * The settings a new task inherits from `prev`: assignee, tags, team, priority, due date and time.
 * Never the title, done state, notes, checklists, subtasks, reminders, comments or recurrence.
 * An assignee who is no longer a member, and a tag or team that no longer exists, are left out
 * (unassigned / untagged / no team). A past due date is copied as it is. `prev` missing → nothing to copy.
 */
export function enterCopySettings(
  prev: Task | undefined | null,
  known: { members: Pick<Member, 'id'>[]; tags: Pick<Tag, 'id'>[]; teams: Pick<Team, 'id'>[] },
): TaskPatch {
  if (!prev) return {};
  const member = (id: string | null) => !!id && known.members.some((m) => m.id === id);
  const patch: TaskPatch = {
    assigneeId: member(prev.assigneeId) ? prev.assigneeId : null, // unassigned stays unassigned (not me)
    tagIds: prev.tagIds.filter((id) => known.tags.some((t) => t.id === id)),
    teamId: prev.teamId && known.teams.some((t) => t.id === prev.teamId) ? prev.teamId : null,
    priority: prev.priority,
    dueDate: prev.dueDate,
    dueTime: prev.dueTime,
  };
  return patch;
}
