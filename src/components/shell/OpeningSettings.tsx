// Settings → Opening (this device): where opening a notebook goes. The app itself always reopens where you left off
// (the last view, task view and page: sidebarState.ts). Kept on this device: the server has no per-user settings store.
import { sidebar, useSidebar, type NotebookOpen } from './sidebarState.ts';
import { t, type MessageKey } from '../../i18n/index.ts';

const OPTIONS: { value: NotebookOpen; label: MessageKey; hint: MessageKey }[] = [
  { value: 'last', label: 'opening.lastPage', hint: 'opening.lastPageHint' },
  { value: 'overview', label: 'opening.overview', hint: 'opening.overviewHint' },
  { value: 'first', label: 'opening.firstPage', hint: 'opening.firstPageHint' },
];

export function OpeningSettings() {
  const value = useSidebar((s) => s.notebookOpen ?? 'last');
  return (
    <div className="setting-row setting-row-stack">
      <div className="grow">
        <div className="setting-title" id="notebook-open-title">
          {t('opening.notebookTitle')}
        </div>
        <div className="muted small">{t('opening.notebookHint')}</div>
        <div className="radio-list" role="radiogroup" aria-labelledby="notebook-open-title" data-testid="notebook-open">
          {OPTIONS.map((o) => (
            <label key={o.value} className="check-label">
              <input type="radio" name="notebook-open" value={o.value} checked={value === o.value} onChange={() => sidebar.setNotebookOpen(o.value)} />
              <span>
                {t(o.label)}
                {o.value === 'last' && ` ${t('opening.default')}`}
                <span className="muted small"> · {t(o.hint)}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
