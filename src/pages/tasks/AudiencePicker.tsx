// Pickers for a new standalone task: which workspace it goes to, and who sees it (unified workspaces, chunk D).
import { Lock, Users } from 'lucide-react';
import { useStore } from '../../store.ts';
import { Dropdown, MenuItem, MenuLabel, MenuSeparator } from '../../components/ui.tsx';
import { LabelDot } from '../../components/Labels.tsx';
import { orderedTeams, teamLabel } from '../../lib/taskViews.ts';
import type { TaskAudienceChoice } from '../../store.ts';
import { useMyWorkspaces, useWorkspaceLook, useWorkspaceName } from './WorkspaceChips.tsx';
import { useWsPeople } from './wsPeople.ts';
import { audienceChipLabel, audienceLabel } from './newTask.ts';
import { WorkspaceIcon } from '../../components/WorkspaceIcon.tsx';
import './WorkspaceChips.css';

/** Workspaces a task can be created in (not where I'm a viewer). */
function useWritableWorkspaces() {
  const all = useMyWorkspaces();
  const roles = useStore((s) => s.workspaces);
  return all.filter((w) => roles.find((r) => r.id === w.id)?.role !== 'viewer');
}

export function WorkspacePicker({ value, onChange, choices }: { value: string; onChange: (id: string) => void; choices?: string[] }) {
  // `choices`: only these (the shown workspaces the user can add to).
  const writable = useWritableWorkspaces();
  const list = choices ? writable.filter((w) => choices.includes(w.id)) : writable;
  const name = useWorkspaceName(value);
  const look = useWorkspaceLook(value);
  return (
    <Dropdown
      buttonClass="chip chip-btn qa-ws"
      title="Workspace"
      trigger={
        <>
          <WorkspaceIcon ws={look} size={15} />
          <span data-testid="qa-ws-name">{name ?? 'Workspace'}</span>
        </>
      }
    >
      <div className="menu" aria-label="Workspace">
        <MenuLabel>Add to workspace</MenuLabel>
        {list.map((w) => (
          <MenuItem key={w.id} icon={<WorkspaceIcon ws={w} size={18} />} checked={w.id === value} onSelect={() => onChange(w.id)}>
            {w.name}
          </MenuItem>
        ))}
      </div>
    </Dropdown>
  );
}

export function AudiencePicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string;
  value: TaskAudienceChoice;
  onChange: (a: TaskAudienceChoice) => void;
}) {
  const { teams } = useWsPeople(workspaceId);
  const wsName = useWorkspaceName(workspaceId);
  const team = value.audience === 'team' ? teams.find((t) => t.id === value.teamId) : undefined;
  const label = audienceChipLabel(value, {
    teamName: team ? teamLabel(team, teams) : undefined,
    workspaceName: wsName,
  });
  return (
    <Dropdown
      buttonClass={`chip chip-btn qa-audience ${value.audience === 'private' ? '' : 'chip-active'}`}
      title="Who sees this task"
      trigger={
        <>
          {value.audience === 'private' ? <Lock size={13} /> : <Users size={13} />}
          <span data-testid="qa-audience">{label}</span>
        </>
      }
    >
      <AudienceMenu workspaceId={workspaceId} value={value} onChange={onChange} />
    </Dropdown>
  );
}

/** The audience choices: Only us, one per Team of the workspace, Everyone in <workspace>. */
export function AudienceMenu({ workspaceId, value, onChange }: { workspaceId: string; value: TaskAudienceChoice; onChange: (a: TaskAudienceChoice) => void }) {
  const { teams } = useWsPeople(workspaceId);
  const wsName = useWorkspaceName(workspaceId);
  return (
    <div className="menu" aria-label="Who sees this task">
      <MenuLabel>Who sees this task</MenuLabel>
      <MenuItem icon={<Lock size={15} />} checked={value.audience === 'private'} onSelect={() => onChange({ audience: 'private' })} hint="you + assignee">
        Only us
      </MenuItem>
      {teams.length > 0 && (
        <>
          <MenuSeparator />
          <MenuLabel>Teams</MenuLabel>
          {orderedTeams(teams).map((t) => (
            <MenuItem
              key={t.id}
              icon={<LabelDot color={t.color} />}
              checked={value.audience === 'team' && value.teamId === t.id}
              onSelect={() => onChange({ audience: 'team', teamId: t.id })}
            >
              {teamLabel(t, teams)}
            </MenuItem>
          ))}
        </>
      )}
      <MenuSeparator />
      <MenuItem icon={<Users size={15} />} checked={value.audience === 'workspace'} onSelect={() => onChange({ audience: 'workspace' })}>
        Everyone in {wsName ?? 'the workspace'}
      </MenuItem>
    </div>
  );
}

/** Words for a task's audience in its details (Teams by name). */
export function useAudienceText(task: { workspaceId: string; audience?: TaskAudienceChoice['audience']; teamId: string | null }): string {
  const { teams } = useWsPeople(task.workspaceId);
  const wsName = useWorkspaceName(task.workspaceId);
  const team = task.audience === 'team' ? teams.find((t) => t.id === task.teamId) : undefined;
  return audienceLabel(task.audience ?? 'workspace', {
    teamName: team ? teamLabel(team, teams) : undefined,
    workspaceName: wsName,
  });
}
