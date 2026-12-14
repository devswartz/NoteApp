// The actions of a bulk bar, shared by the Tasks list's bar (./BulkBar.tsx) and a note's bar (src/editor/NoteBulkBar.tsx),
// so both offer the same items in the same order: docs/design/tasks-page.md §5. Complete · Due · Assign · Tags · Move… ·
// Cut · ⋯ (Priority, Copy, Copy link, Detach, Make subtask of…, Promote, Workspace) · Delete. Phones get Complete · Due ·
// Assign · Move · ⋯ (with Cut and Delete in it).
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
} from 'lucide-react';
import { useStore } from '../../store.ts';
import { lookupTask } from '../../store/tasks.ts';
import {
  anyPlaced,
  anySubtask,
  bulkSet,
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
} from './taskActions.ts';
import { BulkAssignMenu, BulkTagMenu } from './BulkMenus.tsx';
import { Dropdown, MenuItem, MenuLabel, MenuSeparator, useIsMobile } from '../../components/ui.tsx';
import { WorkspaceIcon } from '../../components/WorkspaceIcon.tsx';
import { DueMenu, PriorityMenu } from '../../components/TaskControls.tsx';
import { t } from '../../i18n/index.ts';

type Props = {
  /** The selected tasks, in order. */
  list: string[];
  /** May the user change them? Without it only Copy and Copy link are offered (a note open read-only). */
  canEdit?: boolean;
  /** Called by the actions that are done with the selection (Complete, Delete, Detach, Promote, Workspace); default: the Tasks list's selection is cleared. */
  done?: () => void;
  /** Called after Move…, Make subtask of…, Cut, Copy and Copy link (the Tasks list keeps its selection: nothing). */
  letGo?: () => void;
  /** Show the Tasks list's key hints (X, D, A, M) in the tooltips. */
  keyHints?: boolean;
};

export function BulkActions({ list, canEdit = true, done, letGo, keyHints = true }: Props) {
  useStore((s) => s.tasks); // re-render as they change (Reopen/Complete)
  const workspaces = useStore((s) => s.workspaces).filter((w) => w.role !== 'viewer');
  const isMobile = useIsMobile();
  const allDone = list.every((id) => lookupTask(id)?.status === 'done');
  const placed = anyPlaced(list);
  const subs = anySubtask(list);
  const key = (k: string) => (keyHints ? ` (${k})` : '');
  const completeLabel = allDone ? t('tasks.bulk.reopen') : t('tasks.bulk.complete');
  const then = (fn: () => void) => () => {
    fn();
    letGo?.();
  };
  return (
    <>
      {canEdit && (
        <>
          <button className="btn-ghost btn-sm" title={`${completeLabel}${key('X')}`} onClick={() => completeTasks(list, allDone, done)}>
            {allDone ? <RotateCcw size={15} /> : <CheckCircle2 size={15} />} {completeLabel}
          </button>
          <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><CalendarDays size={15} /> {t('tasks.bulk.due')}</>} title={`${t('tasks.bulk.dueTitle')}${key('D')}`} placement="top-start">
            <DueMenu value={null} onChange={(dueDate) => bulkSet(list, { dueDate }, 'Rescheduled')} />
          </Dropdown>
          <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><UserRound size={15} /> {t('tasks.bulk.assign')}</>} title={`${t('tasks.bulk.assign')}${key('A')}`} placement="top-start">
            <BulkAssignMenu ids={list} />
          </Dropdown>
          {!isMobile && (
            <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><Tag size={15} /> {t('tasks.bulk.tags')}</>} title={t('tasks.bulk.tags')} placement="top-start">
              <BulkTagMenu ids={list} />
            </Dropdown>
          )}
          <button className="btn-ghost btn-sm" title={`${t('tasks.bulk.moveTitle')}${key('M')}`} onClick={then(() => moveSelectedToPage(list))}>
            <FolderInput size={15} /> {isMobile ? t('tasks.bulk.move') : t('tasks.bulk.moveToPage')}
          </button>
          {!isMobile && (
            <button className="btn-ghost btn-sm" title={t('tasks.bulk.cutTitle')} onClick={then(() => cutSelected(list))}>
              <Scissors size={15} /> {t('tasks.bulk.cut')}
            </button>
          )}
        </>
      )}
      <Dropdown buttonClass={`btn-ghost btn-sm bulk-more ${isMobile ? '' : 'icon-btn'}`} trigger={<><MoreHorizontal size={16} />{isMobile && t('tasks.bulk.more')}</>} title={t('tasks.bulk.moreTitle')} placement="top-start">
        {(close) => (
          <div className="menu" role="menu" aria-label={t('tasks.bulk.moreTitle')}>
            {isMobile && canEdit && (
              <MenuItem icon={<Scissors size={15} />} onSelect={then(() => cutSelected(list))}>
                {t('tasks.bulk.cut')}
              </MenuItem>
            )}
            {canEdit && (
              <>
                <MenuLabel>{t('tasks.bulk.priority')}</MenuLabel>
                <PriorityMenu value={4} onChange={(priority) => (close(), bulkSet(list, { priority }, 'Priority set'))} />
                <MenuSeparator />
              </>
            )}
            <MenuItem icon={<Copy size={15} />} onSelect={then(() => copySelected(list))}>
              {t('tasks.bulk.copy')}
            </MenuItem>
            <MenuItem icon={<Link2 size={15} />} onSelect={then(() => copyLinks(list))}>
              {t('tasks.bulk.copyLink')}
            </MenuItem>
            {canEdit && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Link2Off size={15} />} disabled={!placed} onSelect={() => detachSelected(list, done)}>
                  {t('tasks.bulk.detach')}
                </MenuItem>
                <MenuItem icon={<ListIndentIncrease size={15} />} onSelect={then(() => makeSubtaskOf(list))}>
                  {t('tasks.bulk.makeSubtask')}
                </MenuItem>
                <MenuItem icon={<ListIndentDecrease size={15} />} disabled={!subs} onSelect={() => promoteSelected(list, done)}>
                  {t('tasks.bulk.promote')}
                </MenuItem>
              </>
            )}
            {canEdit && workspaces.length > 1 && (
              <>
                <MenuSeparator />
                <MenuLabel>{t('tasks.bulk.toWorkspace')}</MenuLabel>
                {workspaces.map((w) => (
                  <MenuItem key={w.id} icon={<WorkspaceIcon ws={w} size={18} />} onSelect={() => moveSelectedToWorkspace(list, w.id, done)}>
                    {w.name}
                  </MenuItem>
                ))}
              </>
            )}
            {isMobile && canEdit && (
              <>
                <MenuSeparator />
                <MenuItem icon={<Trash2 size={15} />} danger onSelect={() => deleteTasks(list, done)}>
                  {t('tasks.bulk.delete')}
                </MenuItem>
              </>
            )}
          </div>
        )}
      </Dropdown>
      {canEdit && !isMobile && (
        <button className="btn-ghost btn-sm danger" title={t('tasks.bulk.deleteTitle')} onClick={() => deleteTasks(list, done)}>
          <Trash2 size={15} /> {t('tasks.bulk.delete')}
        </button>
      )}
    </>
  );
}
