// Floating action bar for the selected task rows (the box left of a row, Ctrl/⌘-click, Shift-click or S to select):
// docs/design/tasks-page.md §5. Complete · Due · Assign · Tags · Move… · Cut · ⋯ (Priority, Copy, Copy link, Detach,
// Workspace, Make subtask of…, Promote) · Delete. Phones (selection mode) get Complete · Due · Assign · Move · ⋯.
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import {
  CalendarDays,
  CheckCircle2,
  Copy,
  FolderInput,
  Link2,
  Link2Off,
  ListIndentDecrease,
  ListIndentIncrease,
  MoreHorizontal,
  RotateCcw,
  Scissors,
  Tag,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { useStore, useTasks } from '../../store.ts';
import { bulkUpdate } from '../../store/tasks.ts';
import { TagMenu } from '../../components/Labels.tsx';
import {
  anyPlaced,
  anySubtask,
  commonTags,
  completeTasks,
  copyLinks,
  copySelected,
  cutSelected,
  deleteTasks,
  detachSelected,
  makeSubtaskOf,
  moveSelectedToPage,
  moveSelectedToWorkspace,
  promoteSelected,
  setTags,
} from './taskActions.ts';
import { Dropdown, MenuItem, MenuLabel, MenuSeparator, useIsMobile } from '../../components/ui.tsx';
import { WorkspaceIcon } from '../../components/WorkspaceIcon.tsx';
import { AssigneeMenu, DueMenu, PriorityMenu } from '../../components/TaskControls.tsx';
import { selection, useSelection } from './selection.ts';
import { t } from '../../i18n/index.ts';

export function BulkBar() {
  const ids = useSelection((s) => s.ids);
  const tasks = useTasks();
  const canEdit = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role !== 'viewer');
  const workspaces = useStore((s) => s.workspaces).filter((w) => w.role !== 'viewer');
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
      <div className="bulk-bar is-empty" role="toolbar" aria-label={t('taskSelect.bulkActions')}>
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
  const allDone = list.every((id) => tasks[id]?.status === 'done');
  const done = () => selection.clear();
  const tags = commonTags(list);
  const placed = anyPlaced(list);
  const subs = anySubtask(list);
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Bulk actions">
      <span className="bulk-count">
        {ids.size} selected
        {mode && (
          <button type="button" className="btn-ghost btn-sm bulk-all" onClick={() => selection.selectAll()}>
            {t('taskSelect.all')}
          </button>
        )}
      </span>
      <button className="btn-ghost btn-sm" title={allDone ? 'Reopen (X)' : 'Complete (X)'} onClick={() => completeTasks(list, allDone)}>
        {allDone ? <RotateCcw size={15} /> : <CheckCircle2 size={15} />} {allDone ? 'Reopen' : 'Complete'}
      </button>
      <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><CalendarDays size={15} /> Due</>} title="Due date (D)" placement="top-start">
        <DueMenu value={null} onChange={(dueDate) => void bulkUpdate(list, { dueDate }, 'Rescheduled')} />
      </Dropdown>
      <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><UserRound size={15} /> Assign</>} title="Assign (A)" placement="top-start">
        <AssigneeMenu value={null} onChange={(assigneeId) => void bulkUpdate(list, { assigneeId }, 'Reassigned')} />
      </Dropdown>
      {!isMobile && (
        <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><Tag size={15} /> Tags</>} title="Tags" placement="top-start">
          <TagMenu value={tags} onChange={(next) => setTags(list, tags, next)} />
        </Dropdown>
      )}
      <button className="btn-ghost btn-sm" title="Move to page… (M)" onClick={() => moveSelectedToPage(list)}>
        <FolderInput size={15} /> {isMobile ? 'Move' : 'Move…'}
      </button>
      {!isMobile && (
        <button className="btn-ghost btn-sm" title="Cut (Ctrl+X): paste to move" onClick={() => cutSelected(list)}>
          <Scissors size={15} /> Cut
        </button>
      )}
      <Dropdown buttonClass={`btn-ghost btn-sm bulk-more ${isMobile ? "" : "icon-btn"}`} trigger={<><MoreHorizontal size={16} />{isMobile && "More"}</>} title="More actions" placement="top-start">
        {(close) => (
          <div className="menu" role="menu" aria-label="More actions">
            {isMobile && (
              <MenuItem icon={<Scissors size={15} />} onSelect={() => cutSelected(list)}>
                Cut
              </MenuItem>
            )}
            <MenuLabel>Priority</MenuLabel>
            <PriorityMenu value={4} onChange={(priority) => (close(), void bulkUpdate(list, { priority }, 'Priority set'))} />
            <MenuSeparator />
            <MenuItem icon={<Copy size={15} />} onSelect={() => copySelected(list)}>
              Copy
            </MenuItem>
            <MenuItem icon={<Link2 size={15} />} onSelect={() => copyLinks(list)}>
              Copy link
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Link2Off size={15} />} disabled={!placed} onSelect={() => detachSelected(list)}>
              Detach from page
            </MenuItem>
            <MenuItem icon={<ListIndentIncrease size={15} />} onSelect={() => makeSubtaskOf(list)}>
              Make subtask of…
            </MenuItem>
            <MenuItem icon={<ListIndentDecrease size={15} />} disabled={!subs} onSelect={() => promoteSelected(list)}>
              Promote
            </MenuItem>
            {workspaces.length > 1 && (
              <>
                <MenuSeparator />
                <MenuLabel>Move to workspace</MenuLabel>
                {workspaces.map((w) => (
                  <MenuItem key={w.id} icon={<WorkspaceIcon ws={w} size={18} />} onSelect={() => moveSelectedToWorkspace(list, w.id)}>
                    {w.name}
                  </MenuItem>
                ))}
              </>
            )}
            {isMobile && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Trash2 size={15} />} danger onSelect={() => deleteTasks(list)}>
                  Delete
                </MenuItem>
              </>
            )}
          </div>
        )}
      </Dropdown>
      {!isMobile && (
        <button className="btn-ghost btn-sm danger" title="Move to Trash (Delete)" onClick={() => deleteTasks(list)}>
          <Trash2 size={15} /> Delete
        </button>
      )}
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
