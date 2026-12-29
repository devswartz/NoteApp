// The suite modules this host knows. Each one shows only where the server says its back end is there: /api/health
// lists `module:<id>` in `features` (server/routes/health.ts, env SUITE_MODULES=files,docs,…), and only in the web build.
// Contract: `@suite/contracts` (SuiteModule, ModuleProps). Type imports only: the host needs none of its run-time helpers.
//
// Adding a module (docs/combined-app/suite-packages.md): (1) pin its package (vendor/suite/sources.json, package.json,
// package-lock.json) and give its entry below a `load`; (2) set SUITE_MODULES on the server. Nothing else.
import { lazy, type ComponentType } from 'react';
import { FileText, FolderOpen, Presentation, Sheet, type LucideIcon } from 'lucide-react';
import type { ModuleProps, SuiteModule } from '@suite/contracts';
import { moduleLoaded } from './lifecycle.ts';

interface ModuleEntry {
  /** Route segment (/w/:wsId/<id>), `module:<id>` in /api/health, and back end at same-origin /x/<id>. */
  id: string;
  /** Sidebar label (the package manifest's title). */
  title: string;
  /** Sidebar icon, a lucide icon like every other sidebar row; `icon` is its lucide name (SuiteModule.icon). */
  navIcon: LucideIcon;
  icon: string;
  /**
   * The package, as a dynamic import (its own chunk, never in the main bundle). Absent until the package is pinned:
   * such a module never shows and gets no route, whatever SUITE_MODULES says.
   */
  load?: () => Promise<{ default: ComponentType<ModuleProps> }>;
}

const ENTRIES: readonly ModuleEntry[] = [
  // id, title and apiBase match `@suite-app/files-web`'s `manifest` (its icon is 'folder'; the sidebar draws lucide's
  // FolderOpen). They are literals on purpose: `import { manifest } from '@suite-app/files-web'` would pull the whole
  // module into the main chunk. The same for each module below.
  { id: 'docs', title: 'Docs', navIcon: FileText, icon: 'file-text', load: () => import('@suite-app/docs-web') },
  { id: 'sheets', title: 'Sheets', navIcon: Sheet, icon: 'sheet', load: () => import('@suite-app/sheets-web') },
  { id: 'slides', title: 'Slides', navIcon: Presentation, icon: 'presentation', load: () => import('@suite-app/slides-web') },
  { id: 'files', title: 'Files', navIcon: FolderOpen, icon: 'folder-open', load: () => import('@suite-app/files-web') },
];

/** A module this build can mount: the contract's SuiteModule plus the host's sidebar icon. */
export type HostModule = SuiteModule & { navIcon: LucideIcon };

const toModule = (e: ModuleEntry & { load: NonNullable<ModuleEntry['load']> }): HostModule => ({
  id: e.id,
  title: e.title,
  icon: e.icon,
  apiBase: `/x/${e.id}`,
  navIcon: e.navIcon,
  // The loaded package is noted for the sign-out contract: its optional hasUnstoredWork and dispose (lifecycle.ts).
  Routes: lazy(() => e.load().then(moduleLoaded(e.id))),
});

/** Every module id the host knows, pinned or not (in sidebar order: Docs, Sheets, Slides, Files, after Notes and Tasks; fixed here, whatever order SUITE_MODULES lists them in). */
export const KNOWN_MODULE_IDS: readonly string[] = ENTRIES.map((e) => e.id);

/** Every module this build has a package for. A route is registered for each in the web build; ModuleHost gates it. */
export const ALL_MODULES: readonly HostModule[] = ENTRIES.flatMap((e) => (e.load ? [toModule({ ...e, load: e.load })] : []));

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

/** Modules to show in the sidebar: pinned and available ones only (none while /api/health is not known). */
export function enabledModules(shell: Shell, features: readonly string[] | null, all: readonly HostModule[] = ALL_MODULES): HostModule[] {
  return all.filter((m) => moduleAvailable(shell, features, m.id) === true);
}

/** The modules this build registers routes for (web only); whether each shows is decided at run time. */
export function routedModules(shell: Shell): readonly HostModule[] {
  return shell === 'web' ? ALL_MODULES : [];
}

/**
 * The suite module whose page `pathname` is (/w/:wsId/<id>[/…]), or null. While one is open it takes the whole area
 * right of the rail: no ribbon, no Notes/Tasks panel (components/AppShell.tsx).
 */
export function moduleOfPath(pathname: string, ids: readonly string[] = KNOWN_MODULE_IDS): string | null {
  const id = /^\/w\/[^/]+\/([^/?#]+)/.exec(pathname)?.[1];
  return id && ids.includes(id) ? id : null;
}

/**
 * Whether a module shows one open item: a Doc (/w/:wsId/docs/doc/<id>) or workbook (/w/:wsId/sheets/doc/<id>), by the
 * path their packages' docIdOf reads, or a deck (/w/:wsId/slides#/doc/<id>), which `@suite-app/slides-web` keeps in the
 * hash. Not Files: its preview is a full-screen viewer over the whole app.
 */
export const isOpenItem = (pathname: string, hash: string) =>
  /^\/w\/[^/]+\/(docs|sheets)\/doc\/[\w-]+\/?$/.test(pathname) || (/^\/w\/[^/]+\/slides\/?$/.test(pathname) && /^#\/doc\/[\w-]+$/.test(hash));

/** The path below `basePath` ('/', '/doc/1'), as ModuleProps.path wants it. */
export function modulePath(pathname: string, basePath: string): string {
  if (pathname === basePath) return '/';
  return pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : '/';
}
