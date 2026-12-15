// The suite modules this host can load. Each one shows only where the server says it is available: /api/health
// lists `module:<id>` in `features` (server/routes/health.ts, env SUITE_MODULES), and only in the web build.
// Contract: `@suite/contracts` (SuiteModule, ModuleProps). Type imports only: the host needs none of its run-time helpers.
import { lazy } from 'react';
import type { SuiteModule } from '@suite/contracts';

export const FILES_MODULE: SuiteModule = {
  // id, title and apiBase match `@suite-app/files-web`'s `manifest` (its icon is 'folder'; the rail draws lucide's
  // FolderOpen). They are literals on purpose: `import { manifest } from '@suite-app/files-web'` would pull the whole
  // module into the main chunk. The dynamic import below is the only reference, so the module is its own chunk.
  id: 'files',
  title: 'Files',
  icon: 'folder-open',
  apiBase: '/x/files',
  Routes: lazy(() => import('@suite-app/files-web')),
};

/** Every module this build knows. A route is registered for each in the web build; ModuleHost gates it. */
export const ALL_MODULES: readonly SuiteModule[] = [FILES_MODULE];

export type Shell = 'web' | 'tauri' | 'capacitor';

/** The /api/health feature that says a module's back end (/x/<id>/*) is there on this server. */
export const moduleFeature = (id: string) => `module:${id}`;

/**
 * Whether a module's back end is there, from /api/health's features: null while they are not known yet.
 * Native shells never: their bundle origin is not the web origin, so same-origin `/x/<app>` and the host-only
 * session cookie do not work there (plan A-N8).
 */
export function moduleAvailable(shell: Shell, features: readonly string[] | null, id: string): boolean | null {
  if (shell !== 'web') return false;
  if (features === null) return null;
  return features.includes(moduleFeature(id));
}

/** Modules to show in the navigation: available ones only (none while /api/health is not known). */
export function enabledModules(shell: Shell, features: readonly string[] | null, all: readonly SuiteModule[] = ALL_MODULES): SuiteModule[] {
  return all.filter((m) => moduleAvailable(shell, features, m.id) === true);
}

/** The modules this build registers routes for (web only); whether each shows is decided at run time. */
export function routedModules(shell: Shell): readonly SuiteModule[] {
  return shell === 'web' ? ALL_MODULES : [];
}

/** The path below `basePath` ('/', '/doc/1'), as ModuleProps.path wants it. */
export function modulePath(pathname: string, basePath: string): string {
  if (pathname === basePath) return '/';
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : '/';
}
