// Floating action bar for the selected task rows (the box left of a row, Ctrl/⌘-click, Shift-click or S to select):
// docs/design/tasks-page.md §5. The actions are ./BulkActions.tsx, the same as a note's bar (src/editor/NoteBulkBar.tsx).
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { X } from 'lucide-react';
import { useTasks } from '../../store.ts';
import { BulkActions } from './BulkActions.tsx';
import { useCanEditSome } from './rights.ts';
import { useIsMobile } from '../../components/ui.tsx';
import { selection, useSelection } from './selection.ts';
import { toastClearance } from './toastClearance.ts';
import { t } from '../../i18n/index.ts';

export function BulkBar() {
  const ids = useSelection((s) => s.ids);
  const tasks = useTasks();
  // Rows from several workspaces: the bar is there when the user may edit some of them (actions skip the rest).
  const canEdit = useCanEditSome();
  const location = useLocation();
  const isMobile = useIsMobile();
  const mode = useSelection((s) => s.mode);

  // Selection belongs to one view; clear it on navigation, prune it when rows disappear.
  const savedView = new URLSearchParams(location.search).get('view');
  useEffect(() => selection.reset(), [location.pathname, savedView]);
  useEffect(() => {
    const t = setTimeout(() => selection.prune(), 0);
    return () => clearTimeout(t);
  }, [tasks]);

  if (!canEdit || (!ids.size && !mode)) return null;
  // "Select tasks" mode with nothing picked yet: the same bar as a note's select mode says what to do.
  if (!ids.size)
    return (
      <div ref={toastClearance} className="bulk-bar is-empty" role="toolbar" aria-label={t('taskSelect.bulkActions')}>
        <span className="bulk-count">{isMobile ? t('taskSelect.tapToSelect') : t('taskSelect.clickToSelect')}</span>
        <button type="button" className="btn-ghost btn-sm bulk-all" onClick={() => selection.selectAll()}>
          {t('taskSelect.selectAll')}
        </button>
        <button type="button" className="btn btn-primary btn-sm bulk-done" title={t('taskSelect.endTitle')} onClick={() => selection.end()}>
          {t('taskSelect.done')}
        </button>
      </div>
    );
  const list = [...ids];
  const done = () => selection.clear();
  return (
    <div ref={toastClearance} className="bulk-bar" role="toolbar" aria-label="Bulk actions">
      <span className="bulk-count">
        {ids.size} selected
        {mode && (
          <button type="button" className="btn-ghost btn-sm bulk-all" onClick={() => selection.selectAll()}>
            {t('taskSelect.all')}
          </button>
        )}
      </span>
      <BulkActions list={list} />
      {mode ? (
        <button type="button" className="btn btn-primary btn-sm bulk-done" title={t('taskSelect.endTitle')} onClick={() => selection.end()}>
          {t('taskSelect.done')}
        </button>
      ) : (
        <button className="btn-ghost icon-btn" title="Clear selection (Esc)" aria-label="Clear selection" onClick={done}>
          <X size={16} />
        </button>
      )}
    </div>
  );
}
