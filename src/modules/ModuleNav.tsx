// The suite modules in the main navigation (Files, Docs, Sheets, Slides): entries in the left rail directly under
// Notes and Tasks (shell/Rail.tsx), and tabs beside Notes and Tasks in the phone tab bar (shell/MobileChrome.tsx).
// They look and behave like the views' own entries. Only modules the server lists in /api/health show (registry.ts).
import { useLocation } from 'react-router-dom';
import type { LucideIcon } from 'lucide-react';
import { useEnabledModules } from './useModules.ts';
import { useStore } from '../store.ts';

export interface ModuleLink {
  id: string;
  title: string;
  Icon: LucideIcon;
  /** /w/:wsId/<id>, the module's route. */
  to: string;
  /** The module (or a page inside it) is open. */
  active: boolean;
}

/** Whether `pathname` is the module's route `to` or below it. */
export const moduleActive = (pathname: string, to: string) => pathname === to || pathname.startsWith(`${to}/`);

/** The navigation entries of the enabled suite modules, in sidebar order (none until /api/health is known). */
export function useModuleLinks(wsId: string): ModuleLink[] {
  const modules = useEnabledModules();
  const { pathname } = useLocation();
  // A workspace without a core org has no module data: no tabs for it.
  const hasOrg = useStore((s) => !!s.workspaces.find((w) => w.id === wsId)?.orgId);
  if (!hasOrg) return [];
  return modules.map(({ id, title, navIcon }) => {
    const to = `/w/${wsId}/${id}`;
    return { id, title, Icon: navIcon, to, active: moduleActive(pathname, to) };
  });
}
