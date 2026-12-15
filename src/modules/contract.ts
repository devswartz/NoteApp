// TEMPORARY LOCAL STUB of the suite module contract (combined-app plan §1.1, step S1).
// Suite S1 will publish the real `SuiteModule` / `ModuleProps` in `@suite/contracts`.
// SWAP: delete this file and import those types from the package instead; nothing else here should change.
import type { ComponentType, LazyExoticComponent } from 'react';
import type { User } from '../../shared/types.ts';

export type ModuleId = 'files';

export interface ModuleProps {
  /** Core org id (`org_workspaces.org_id`); Phase 1 mounts modules only in workspaces that have one (plan A-N6). */
  workspaceId: string;
  user: User;
  navigate: (to: string) => void;
  notify: (message: string, tone?: 'error') => void;
}

export interface SuiteModule {
  id: ModuleId;
  title: string;
  /** Same-origin base of the module's backend, from host config: `/x/<app>`. */
  apiBase: string;
  Routes: LazyExoticComponent<ComponentType<ModuleProps>>;
}
