// Screens inside a workspace (/w/:wsId/…), registered in one place.
// To add a screen, add one line here; App.tsx renders them inside the app shell.
import type { ReactElement } from 'react';
import { PageView } from './pages/PageView.tsx';
import { TasksView } from './pages/TasksView.tsx';
import { Settings } from './pages/Settings.tsx';
import { NotesHome } from './pages/NotesHome.tsx';
import { TrashView } from './pages/TrashView.tsx';
import { ActivityFeed } from './components/sharing/ActivityFeed.tsx';
import { AccessRequestPage } from './pages/AccessRequestPage.tsx';
import { ModuleHost } from './modules/ModuleHost.tsx';
import { routedModules } from './modules/registry.ts';
import { detectPlatform } from './platform/index.ts';

export interface AppRoute {
  /** Path relative to /w/:wsId. */
  path: string;
  element: ReactElement;
}

export const workspaceRoutes: AppRoute[] = [
  { path: 'p/:pageId', element: <PageView /> }, // Editor & Notes
  { path: 'notes', element: <NotesHome /> }, // Editor & Notes
  { path: 'tasks/:view', element: <TasksView /> }, // Tasks & Dashboard
  { path: 'settings', element: <Settings /> }, // UI shell / Collaboration
  { path: 'trash', element: <TrashView /> }, // Editor & Notes
  { path: 'activity', element: <ActivityFeed /> }, // Collaboration
  { path: 'requests/:requestId', element: <AccessRequestPage /> }, // Collaboration: request access to a notebook
  // Suite modules (web only): one lazy route each, e.g. files/*. ModuleHost shows a module only where /api/health
  // lists it (src/modules).
  ...routedModules(detectPlatform()).map((m) => ({ path: `${m.id}/*`, element: <ModuleHost module={m} /> })),
];
