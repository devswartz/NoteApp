// The account-level saved views API (docs/rewrite/tasks-workspaces-calendar.md §2.2, feature 'saved-views'): the
// shared type, plus the request bodies and short names the web client uses.
import type { SavedTaskView, TaskViewQuery } from '../../../shared/types.ts';

export type { SavedTaskView };
export type Presentation = SavedTaskView['presentation'];
export type CalendarMode = NonNullable<SavedTaskView['calendarMode']>;

/** POST /saved-views. `workspaces` is 'all' or a non-empty list ([] is refused). */
export interface SavedTaskViewCreate {
  id?: string;
  name: string;
  query: TaskViewQuery;
  workspaces: 'all' | string[];
  presentation: Presentation;
  calendarMode?: CalendarMode | null;
}

/** PATCH /saved-views/:id. */
export type SavedTaskViewPatch = Partial<{
  name: string;
  query: TaskViewQuery;
  workspaces: 'all' | string[];
  presentation: Presentation;
  calendarMode: CalendarMode | null;
  position: number;
  sharedWorkspaceId: string | null;
}>;
