// The suite modules this host can load. Each sits behind a flag (src/lib/flags.ts), off by default.
import { lazy } from 'react';
import { flag } from '../lib/flags.ts';
import type { SuiteModule } from './contract.ts';

export const FILES_MODULE: SuiteModule = {
  id: 'files',
  title: 'Files',
  apiBase: '/x/files',
  // SWAP: import('@suite-app/files-web') once published (plan F1).
  Routes: lazy(() => import('./stub/FilesStub.tsx')),
};

/**
 * Modules shown in this build. Hidden in the Tauri/Capacitor shells: their bundle origin is not the web
 * origin, so same-origin `/x/<app>` and the parent-domain cookie do not work there (plan A-N8).
 */
export function enabledModules(shell: 'web' | 'tauri' | 'capacitor', on: (n: 'files') => boolean = flag): SuiteModule[] {
  if (shell !== 'web') return [];
  return on('files') ? [FILES_MODULE] : [];
}
