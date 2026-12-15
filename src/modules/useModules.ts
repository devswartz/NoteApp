// The module gating as React hooks, live with /api/health's features (src/store/unified.ts loads them once per
// session). Kept apart from registry.ts so the rules there stay plain functions that node tests can import.
import type { HostModule } from './registry.ts';
import { useUnified } from '../store/unified.ts';
import { detectPlatform } from '../platform/index.ts';
import { enabledModules, moduleAvailable } from './registry.ts';

const SHELL = detectPlatform();
const NONE: HostModule[] = [];
let memoFor: readonly string[] | null = null;
let memo: HostModule[] = NONE;

/** The modules for the navigation (the sidebar, ModuleNav.tsx). None until /api/health is known, or when it lists none. */
export function useEnabledModules(): HostModule[] {
  const features = useUnified((s) => s.features);
  if (features !== memoFor) {
    memoFor = features;
    const list = enabledModules(SHELL, features);
    memo = list.length ? list : NONE;
  }
  return memo;
}

/** Whether one module is available here: null while /api/health is not known yet. */
export function useModuleAvailable(id: string): boolean | null {
  const features = useUnified((s) => s.features);
  return moduleAvailable(SHELL, features, id);
}
