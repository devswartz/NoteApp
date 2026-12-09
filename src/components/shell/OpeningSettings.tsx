// Settings → Opening (this device): where opening a notebook goes. The app itself always reopens where you left off
// (the last view, task view and page: sidebarState.ts). Kept on this device: the server has no per-user settings store.
import { sidebar, useSidebar, type NotebookOpen } from './sidebarState.ts';

const OPTIONS: { value: NotebookOpen; label: string; hint: string }[] = [
  { value: 'last', label: 'Last page I had open', hint: 'Each notebook remembers its own page.' },
  { value: 'overview', label: 'Notebook overview', hint: 'Its sections and pages.' },
  { value: 'first', label: 'First page', hint: 'The first page of its first section.' },
];

export function OpeningSettings() {
  const value = useSidebar((s) => s.notebookOpen ?? 'last');
  return (
    <div className="setting-row setting-row-stack">
      <div className="grow">
        <div className="setting-title" id="notebook-open-title">
          When opening a notebook
        </div>
        <div className="muted small">The app reopens where you left off: the last view, task view and page.</div>
        <div className="radio-list" role="radiogroup" aria-labelledby="notebook-open-title" data-testid="notebook-open">
          {OPTIONS.map((o) => (
            <label key={o.value} className="check-label">
              <input type="radio" name="notebook-open" value={o.value} checked={value === o.value} onChange={() => sidebar.setNotebookOpen(o.value)} />
              <span>
                {o.label}
                {o.value === 'last' && ' (default)'}
                <span className="muted small"> · {o.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
    </div>
  );
}
