// List | Calendar (docs/rewrite/tasks-workspaces-calendar.md §5): a segmented toggle next to the Tasks view's title
// (an icon button in the phone's top bar). Part of the view: on a saved view a change marks it modified.
import { CalendarDays, ListChecks } from 'lucide-react';
import { taskView, useTaskView } from './taskViewState.ts';
import { t } from '../../i18n/index.ts';

export function PresentationToggle({ className = '' }: { className?: string }) {
  const show = useTaskView((s) => s.presentation);
  return (
    <div className={`segmented segmented-sm pres-toggle ${className}`} role="group" aria-label={t('tasks.presentation.toggle')} data-testid="pres-toggle">
      <button type="button" className={`segment ${show === 'list' ? 'is-active' : ''}`} aria-pressed={show === 'list'} data-show="list" onClick={() => taskView.setPresentation('list')}>
        <ListChecks size={14} aria-hidden />
        {t('tasks.presentation.list')}
      </button>
      <button
        type="button"
        className={`segment ${show === 'calendar' ? 'is-active' : ''}`}
        aria-pressed={show === 'calendar'}
        data-show="calendar"
        title={t('tasks.presentation.calendarHint')}
        onClick={() => taskView.setPresentation('calendar')}
      >
        <CalendarDays size={14} aria-hidden />
        {t('tasks.presentation.calendar')}
      </button>
    </div>
  );
}

/** Phones: one icon button in the top bar that switches between the two. */
export function PresentationIconButton() {
  const show = useTaskView((s) => s.presentation);
  const next = show === 'calendar' ? 'list' : 'calendar';
  return (
    <button
      type="button"
      className="btn-ghost icon-btn touch"
      aria-label={next === 'calendar' ? t('tasks.presentation.showCalendar') : t('tasks.presentation.showList')}
      data-testid="pres-toggle-icon"
      onClick={() => taskView.setPresentation(next)}
    >
      {next === 'calendar' ? <CalendarDays size={20} /> : <ListChecks size={20} />}
    </button>
  );
}
