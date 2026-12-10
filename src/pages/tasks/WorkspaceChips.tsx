// Workspace chips for the task list and search (unified workspaces, chunk D): "All workspaces" plus one chip per
// workspace. A chip toggles that workspace in or out (several can be on); "All" clears the choice. The task list's
// choice is remembered on this device (setTaskWorkspaceFilter); search keeps its own (CommandPalette).
// Shown only on servers with unified workspaces and only to people in more than one workspace.
import { useMemo } from 'react';
import { Check } from 'lucide-react';
import { setTaskWorkspaceFilter, useStore, useUnified } from '../../store.ts';
import type { Workspace } from '../../../shared/types.ts';
import { sortWorkspaces, useWorkspaceOrder } from '../../store/workspaceOrder.ts';
import { WorkspaceIcon } from '../../components/WorkspaceIcon.tsx';
import './WorkspaceChips.css';

/** The user's workspaces in their own order (/tree when loaded, else GET /workspaces; workspaceOrder.ts). */
export function useMyWorkspaces(): Pick<Workspace, 'id' | 'name' | 'icon' | 'iconColor'>[] {
  const tree = useUnified((s) => s.tree);
  const list = useStore((s) => s.workspaces);
  const order = useWorkspaceOrder((s) => s.order);
  return useMemo(
    () => sortWorkspaces(tree ? tree.workspaces : list, order).map((w) => ({ id: w.id, name: w.name, icon: w.icon ?? null, iconColor: w.iconColor ?? null })),
    [tree, list, order],
  );
}

/** Show workspace chips and per-row workspace labels? Only with unified workspaces and more than one workspace. */
export function useShowWorkspaces(): boolean {
  const unified = useUnified((s) => s.unified === true);
  const n = useMyWorkspaces().length;
  return unified && n > 1;
}

/** Several workspaces are in the list (no filter, or more than one picked): rows name their workspace. */
export function useRowsNameWorkspace(): boolean {
  const show = useShowWorkspaces();
  const filter = useUnified((s) => s.taskWorkspaceFilter);
  return show && filter.length !== 1;
}

/** A workspace's icon and colour (/tree when loaded, else GET /workspaces). */
export function useWorkspaceLook(wsId: string): Pick<Workspace, 'icon' | 'iconColor'> {
  const fromTree = useUnified((s) => s.tree?.workspaces.find((w) => w.id === wsId));
  const fromList = useStore((s) => s.workspaces.find((w) => w.id === wsId));
  const w = fromTree ?? fromList;
  return { icon: w?.icon ?? null, iconColor: w?.iconColor ?? null };
}

/** The name of a workspace, for row labels. */
export function useWorkspaceName(wsId: string): string | undefined {
  const fromTree = useUnified((s) => s.tree?.workspaces.find((w) => w.id === wsId)?.name);
  const fromList = useStore((s) => s.workspaces.find((w) => w.id === wsId)?.name);
  return fromTree ?? fromList;
}

export function WorkspaceChips({
  value,
  onChange,
  label = 'Workspaces',
  className = '',
}: {
  /** Picked workspace ids; [] = all. */
  value: string[];
  onChange: (ids: string[]) => void;
  label?: string;
  className?: string;
}) {
  const workspaces = useMyWorkspaces();
  const show = useShowWorkspaces();
  if (!show) return null;
  const ids = new Set(workspaces.map((w) => w.id));
  const picked = value.filter((id) => ids.has(id));
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    // Every workspace picked is the same as all of them.
    onChange(next.length === workspaces.length ? [] : next);
  };
  return (
    <div className={`ws-chips ${className}`} role="group" aria-label={label} data-testid="ws-chips">
      <button
        type="button"
        className={`chip chip-btn ws-chip ${picked.length ? '' : 'chip-active'}`}
        aria-pressed={!picked.length}
        onClick={() => onChange([])}
      >
        {!picked.length && <Check size={12} aria-hidden />}
        All workspaces
      </button>
      {workspaces.map((w) => {
        const on = picked.includes(w.id);
        return (
          <button
            key={w.id}
            type="button"
            className={`chip chip-btn ws-chip ${on ? 'chip-active' : ''}`}
            aria-pressed={on}
            data-ws-id={w.id}
            onClick={() => toggle(w.id)}
            title={w.name}
          >
            {on ? <Check size={12} aria-hidden /> : <WorkspaceIcon ws={w} size={16} />}
            <span className="ws-chip-name">{w.name}</span>
          </button>
        );
      })}
    </div>
  );
}

/** The task list's chips: bound to the remembered task workspace filter. */
export function TaskWorkspaceChips({ className }: { className?: string }) {
  const value = useUnified((s) => s.taskWorkspaceFilter);
  return <WorkspaceChips value={value} onChange={setTaskWorkspaceFilter} label="Show tasks from" className={className} />;
}

/** A task row's small workspace label, when the list shows more than one workspace. */
export function TaskWorkspaceLabel({ wsId }: { wsId: string }) {
  const show = useRowsNameWorkspace();
  const name = useWorkspaceName(wsId);
  const look = useWorkspaceLook(wsId);
  if (!show || !name) return null;
  return (
    <span className="chip ws-label" title={`In ${name}`} data-testid="task-ws-label">
      <WorkspaceIcon ws={look} size={13} />
      <span className="ws-label-name">{name}</span>
    </span>
  );
}
