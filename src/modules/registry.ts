// The suite modules this host can load. Each sits behind a flag (src/lib/flags.ts), off by default.
// Contract: `@suite/contracts` (SuiteModule, ModuleProps). Type imports only: the host needs none of its run-time helpers.
import { lazy } from 'react';
import type { SuiteModule } from '@suite/contracts';
import { flag } from '../lib/flags.ts';

export const FILES_MODULE: SuiteModule = {
  // SWAP (plan F1): once `@suite-app/files-web` is installed, take id, title, icon and apiBase from its `manifest`
  // (`import { manifest } from '@suite-app/files-web'` would pull the module chunk into the shell, so copy the
  // values or read them from a tiny manifest entry if the package adds one) and load
  // `Routes: lazy(() => import('@suite-app/files-web'))`.
  id: 'files',
  title: 'Files',
  icon: 'folder-open',
  apiBase: '/x/files',
  Routes: lazy(() => import('./stub/FilesStub.tsx')),
};

/**
 * Modules shown in this build. Hidden in the Tauri/Capacitor shells: their bundle origin is not the web
 * origin, so same-origin `/x/<app>` and the host-only session cookie do not work there (plan A-N8).
 */
export function enabledModules(shell: 'web' | 'tauri' | 'capacitor', on: (n: 'files') => boolean = flag): SuiteModule[] {
  if (shell !== 'web') return [];
  return on('files') ? [FILES_MODULE] : [];
}

/** The path below `basePath` ('/', '/doc/1'), as ModuleProps.path wants it. */
export function modulePath(pathname: string, basePath: string): string {
  if (pathname === basePath) return '/';
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : '/';
}
