// List or calendar (docs/rewrite/tasks-workspaces-calendar.md §5): Calendar is a way to show the Tasks view, not a
// view of its own. It lives in the URL (?show=calendar, with ?mode=week and ?d=YYYY-MM-DD) so links, back/forward
// and "reopen where you left off" keep it; a saved view remembers list or calendar (and week or month).
// Pure (no store or router imports), so tests/tasksScope.test.ts loads it.
import type { Filters } from '../../lib/taskViews.ts';
import type { BaseId } from './viewSetup.ts';
import type { CalendarMode, Presentation } from './savedViewTypes.ts';

export type { CalendarMode, Presentation };

export const presentationOf = (p: URLSearchParams): Presentation => (p.get('show') === 'calendar' ? 'calendar' : 'list');
export const calendarModeOf = (p: URLSearchParams): CalendarMode => (p.get('mode') === 'week' ? 'week' : 'month');

/** Write list or calendar (and the calendar's week or month) into the URL's parameters. */
export function setPresentationParams(p: URLSearchParams, show: Presentation, mode?: CalendarMode): URLSearchParams {
  if (show === 'calendar') p.set('show', 'calendar');
  else p.delete('show');
  if (show === 'calendar' && (mode ?? calendarModeOf(p)) === 'week') p.set('mode', 'week');
  else p.delete('mode');
  if (show !== 'calendar') p.delete('d');
  return p;
}

/** Does what is on screen differ from what a saved view opens as? (A list view's calendar mode doesn't matter.) */
export function presentationDiffers(saved: { presentation?: Presentation; calendarMode?: CalendarMode | null }, show: Presentation, mode: CalendarMode): boolean {
  const want = saved.presentation ?? 'list';
  if (want !== show) return true;
  return show === 'calendar' && (saved.calendarMode ?? 'month') !== mode;
}

/**
 * The old Calendar route (/w/:ws/tasks/calendar?who=&tags=&team=&d=&mode=) as a Tasks view shown as a calendar:
 * `who=mine` (its default) is My Tasks; anyone else, nobody or everyone is All tasks with that Assignee; tags and team
 * become the list's filters. Returns the base, the search to keep (show, mode, d) and the filters to apply on open.
 */
export function fromOldCalendar(search: string): { base: BaseId; search: string; filters: Partial<Filters> | null } {
  const p = new URLSearchParams(search);
  const who = p.get('who') || 'mine';
  const tags = (p.get('tags') ?? '').split(',').filter(Boolean);
  const team = p.get('team');
  const out = new URLSearchParams();
  out.set('show', 'calendar');
  if (p.get('mode') === 'week') out.set('mode', 'week');
  const d = p.get('d');
  if (d && /^\d{4}-\d{2}-\d{2}$/.test(d)) out.set('d', d);
  // Other parameters (a task link: ?task=) carry over as they are.
  for (const [k, v] of p) if (!['who', 'tags', 'team', 'show', 'mode', 'd'].includes(k)) out.set(k, v);
  const base: BaseId = who === 'mine' ? 'my' : 'all';
  const filters: Partial<Filters> = {};
  if (who === 'none') filters.assignee = { values: ['unassigned'], not: false };
  else if (who !== 'mine' && who !== 'all') filters.assignee = { values: [who], not: false };
  if (tags.length) filters.tagsAny = tags;
  if (team) filters.teamId = { values: [team], not: false };
  return { base, search: `?${out.toString()}`, filters: Object.keys(filters).length ? filters : null };
}

