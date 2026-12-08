// Floating action bar for the selected task rows (the box left of a row, Ctrl/⌘-click, Shift-click or S to select).
import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { CalendarDays, CheckCircle2, Flag, RotateCcw, Tag, Trash2, UserRound, X } from 'lucide-react';
import { useStore, useTasks } from '../../store.ts';
import { bulkUpdate } from '../../store/tasks.ts';
import { TagMenu } from '../../components/Labels.tsx';
import { commonTags, completeTasks, deleteTasks, setTags } from './taskActions.ts';
import { Dropdown } from '../../components/ui.tsx';
import { AssigneeMenu, DueMenu, PriorityMenu } from '../../components/TaskControls.tsx';
import { selection, useSelection } from './selection.ts';

export function BulkBar() {
  const ids = useSelection((s) => s.ids);
  const tasks = useTasks();
  const canEdit = useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role !== 'viewer');
  const location = useLocation();

  // Selection belongs to one view; clear it on navigation, prune it when rows disappear.
  const savedView = new URLSearchParams(location.search).get('view');
  useEffect(() => selection.reset(), [location.pathname, savedView]);
  useEffect(() => {
    const t = setTimeout(() => selection.prune(), 0);
    return () => clearTimeout(t);
  }, [tasks]);

  if (!ids.size || !canEdit) return null;
  const list = [...ids];
  const allDone = list.every((id) => tasks[id]?.status === 'done');
  const done = () => selection.clear();
  const tags = commonTags(list);
  return (
    <div className="bulk-bar" role="toolbar" aria-label="Bulk actions">
      <span className="bulk-count">{ids.size} selected</span>
      <button className="btn-ghost btn-sm" onClick={() => completeTasks(list, allDone)}>
        {allDone ? <RotateCcw size={15} /> : <CheckCircle2 size={15} />} {allDone ? 'Reopen' : 'Complete'}
      </button>
      <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><CalendarDays size={15} /> Due</>} title="Due date" placement="top-start">
        <DueMenu value={null} onChange={(dueDate) => void bulkUpdate(list, { dueDate }, 'Rescheduled')} />
      </Dropdown>
      <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><UserRound size={15} /> Assign</>} title="Assign" placement="top-start">
        <AssigneeMenu value={null} onChange={(assigneeId) => void bulkUpdate(list, { assigneeId }, 'Reassigned')} />
      </Dropdown>
      <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><Tag size={15} /> Tags</>} title="Tags" placement="top-start">
        <TagMenu value={tags} onChange={(next) => setTags(list, tags, next)} />
      </Dropdown>
      <Dropdown buttonClass="btn-ghost btn-sm" trigger={<><Flag size={15} /> Priority</>} title="Set priority" placement="top-start">
        <PriorityMenu value={4} onChange={(priority) => void bulkUpdate(list, { priority }, 'Priority set')} />
      </Dropdown>
      <button className="btn-ghost btn-sm danger" title="Move to Trash" onClick={() => deleteTasks(list)}>
        <Trash2 size={15} /> Delete
      </button>
      <button className="btn-ghost icon-btn" title="Clear selection (Esc)" aria-label="Clear selection" onClick={done}>
        <X size={16} />
      </button>
    </div>
  );
}
