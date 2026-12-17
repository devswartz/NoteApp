// The workspace picker inside a suite module: what the host passes as ModuleProps.workspaces / onSelectWorkspace,
// and where Notivelo's own workspace switcher goes while a module is open. Plain functions, no React or store imports,
// so node tests can run them.
//
// ModuleProps itself is defined in `@suite/contracts` (devswartz/suite, packages/contracts/src/module.ts, 0.1.0), not here.
// MODULE_PROPS_VERSION documents the host-side shape: 2 = `workspaces` and `onSelectWorkspace` added (optional for modules).
export const MODULE_PROPS_VERSION = 2;

/** One entry of ModuleProps.workspaces. `id` is Notivelo's workspace id, `coreOrgId` is what a module keys its data on. */
export interface ModuleWorkspace {
  id: string;
  coreOrgId: string | null;
  name: string;
  kind: 'personal' | 'team';
  current: boolean;
}

/** ModuleProps as the host passes them: contracts 0.1.0's plus the picker props, until `@suite/contracts` declares them. */
export type HostModuleProps = import('@suite/contracts').ModuleProps & {
  workspaces?: ModuleWorkspace[];
  onSelectWorkspace?: (id: string) => void;
};

/** The part of the host's Workspace this file needs. */
export interface WorkspaceLike {
  id: string;
  name: string;
  orgId?: string | null;
  kind?: 'team' | 'personal';
}

/** Every workspace the user can see, in the store's order (the order of Notivelo's own switcher). */
export function moduleWorkspaces(list: readonly WorkspaceLike[], currentId: string): ModuleWorkspace[] {
  return list.map((w) => ({ id: w.id, coreOrgId: w.orgId ?? null, name: w.name, kind: w.kind === 'personal' ? 'personal' : 'team', current: w.id === currentId }));
}

export type WorkspaceTarget = { to: string; module: boolean };

/** Where a switch to `target` goes: the same module when it is available and the workspace has a core org, else the workspace home. */
export function workspaceTarget(target: WorkspaceLike | undefined, moduleId: string | null, available: boolean | null, fallbackId: string): WorkspaceTarget {
  if (!target) return { to: `/w/${fallbackId}`, module: false };
  if (moduleId && available === true && target.orgId) return { to: `/w/${target.id}/${moduleId}`, module: true };
  return { to: `/w/${target.id}`, module: false };
}
