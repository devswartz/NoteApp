// The Tasks panel's small month calendar while Tasks shows as a calendar (it was the Calendar view's panel): pick a
// day to show it (?d=). Days with open tasks of the shown workspaces get a dot.
import { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { calendarDate, monthGrid } from '../../pages/tasks/CalendarView.tsx';
import { useOpen } from '../../pages/tasks/common.tsx';
import { parseISODate, toISODate, today } from '../../../shared/dates.ts';
import { t } from '../../i18n/index.ts';

export function MiniMonth() {
  const [params, setParams] = useSearchParams();
  const open = useOpen();
  const selected = calendarDate(params);
  const [shown, setShown] = useState(selected.slice(0, 8) + '01');
  const [lastSelected, setLastSelected] = useState(selected);
  // Follow the big calendar when it moves to another month.
  if (lastSelected !== selected) {
    setLastSelected(selected);
    setShown(selected.slice(0, 8) + '01');
  }
  const now = today();
  const month = parseISODate(shown).getMonth();
  const busy = new Set(open.filter((x) => x.status === 'open' && x.dueDate).map((x) => x.dueDate!));
  const step = (n: number) => {
    const d = parseISODate(shown);
    setShown(toISODate(new Date(d.getFullYear(), d.getMonth() + n, 1)));
  };
  const pick = (d: string) =>
    setParams(
      (p) => {
        if (d === now) p.delete('d');
        else p.set('d', d);
        return p;
      },
      { replace: true },
    );
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(undefined, { weekday: 'narrow' }).format(new Date(2024, 0, 1 + i)));
  return (
    <div className="mini-cal" aria-label={t('tasks.calendar.chooseDate')} data-testid="mini-month">
      <div className="mini-cal-head">
        <span className="mini-cal-title">{new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(parseISODate(shown))}</span>
        <button className="btn-ghost icon-btn sm" aria-label={t('tasks.calendar.previousMonth')} onClick={() => step(-1)}>
          <ChevronLeft size={15} />
        </button>
        <button className="btn-ghost icon-btn sm" aria-label={t('tasks.calendar.nextMonth')} onClick={() => step(1)}>
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="mini-cal-grid" role="group" aria-label={t('tasks.calendar.days')}>
        {weekdays.map((w, i) => (
          <span key={i} className="mini-cal-wd" aria-hidden="true">
            {w}
          </span>
        ))}
        {monthGrid(shown).map((d) => {
          const out = parseISODate(d).getMonth() !== month;
          return (
            <button
              key={d}
              type="button"
              className={`mini-cal-day ${out ? 'is-out' : ''} ${d === now ? 'is-today' : ''} ${d === selected ? 'is-selected' : ''}`}
              aria-label={new Intl.DateTimeFormat(undefined, { dateStyle: 'full' }).format(parseISODate(d))}
              aria-pressed={d === selected}
              onClick={() => pick(d)}
            >
              {parseISODate(d).getDate()}
              {busy.has(d) && <span className="mini-cal-dot" aria-hidden="true" />}
            </button>
          );
        })}
      </div>
    </div>
  );
}
