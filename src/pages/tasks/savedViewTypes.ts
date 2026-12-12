// The account-level saved views API (docs/rewrite/tasks-workspaces-calendar.md §2.2, feature 'saved-views').
// TEMPORARY: these mirror the server's types until shared/types.ts has them (the server stream owns shared/);
// then this file re-exports those and goes away.
import type { TaskViewQuery } from '../../../shared/types.ts';

export type Presentation = 'list' | 'calendar';
export type CalendarMode = 'week' | 'month';

export interface SavedTaskView {
  id: string;
  ownerId: string;
  /** null = personal. */
  sharedWorkspaceId: string | null;
  /** Personal: 'all' or the picked ids (only ones the caller is in); shared: [sharedWorkspaceId]. */
  workspaces: 'all' | string[];
  presentation: Presentation;
  calendarMode: CalendarMode | null;
  name: string;
  /** No filters.workspaces. */
  query: TaskViewQuery;
  position: number;
  createdAt: string;
  updatedAt: string;
  /** Own view, or shared and the caller is owner/admin there. */
  canEdit: boolean;
}

export interface SavedTaskViewCreate {
  id?: string;
  name: string;
  query: TaskViewQuery;
  workspaces: 'all' | string[];
  presentation: Presentation;
  calendarMode?: CalendarMode | null;
}

export type SavedTaskViewPatch = Partial<{
  name: string;
  query: TaskViewQuery;
  workspaces: 'all' | string[];
  presentation: Presentation;
  calendarMode: CalendarMode | null;
  position: number;
  sharedWorkspaceId: string | null;
}>;
