// Phones (docs/design/tasks-page.md §6): the Tasks views' top bar. ☰ · the view's name ▾ (built-in views, My views,
// views shared in your workspaces, "Save this view") · list/calendar · search · ⋯ (Select tasks, Group, Sort,
// Completed, Reset, Print). Phones have no ribbon.
import { useNavigate } from 'react-router-dom';
import { Bookmark, ChevronDown, ClipboardPaste, Menu, MoreHorizontal, Search, SquareCheck, Users } from 'lucide-react';
import { selection, useSelection } from './selection.ts';
import { ui } from '../../store.ts';
import { Dropdown, MenuItem, MenuLabel, MenuSeparator } from '../../components/ui.tsx';
import { NotificationBell } from '../../components/sharing/NotificationBell.tsx';
import { savedViewPath, scopeChanged, useSavedViews, viewGroups } from './savedViews.ts';
import { useUnified } from '../../store/unified.ts';
import { currentSetup, presentationChanged, subtaskFold, taskView, useSubtaskFold, useTaskView } from './taskViewState.ts';
import { useMyWorkspaces } from './WorkspaceChips.tsx';
import { useCanEditSome } from './rights.ts';
import { PresentationIconButton } from './PresentationToggle.tsx';
import { t } from '../../i18n/index.ts';
import { useCanPaste, useTaskClip } from '../../store/taskClipboard.ts';
import { topIds } from '../../lib/taskClip.ts';
import { pasteIntoList } from './taskActions.ts';
import { BASES, BASE_LABELS, sameSetup } from './viewSetup.ts';
import { GROUP_OPTIONS, SORT_OPTIONS, saveOpenView, saveViewAs, useCanSaveOver } from './ViewActions.tsx';
import { openMobileSearch } from './FilterBar.tsx';

export function TasksTopBar({ wsId }: { wsId: string }) {
  const navigate = useNavigate();
  const views = useSavedViews(wsId);
  const state = useTaskView();
  const saved = state.savedId ? views.find((v) => v.id === state.savedId) : undefined;
  const canSave = useCanSaveOver(saved);
  const dirty = !sameSetup(currentSetup(state), state.opened) || presentationChanged(state);
  // A saved view with only its workspaces changed can be reset too, as by its title and in the ribbon.
  const chips = useUnified((s) => s.taskWorkspaceFilter);
  const canReset = dirty || scopeChanged(saved, chips);
  const canEdit = useCanEditSome();
  const workspaces = useMyWorkspaces();
  const groups = viewGroups(views, workspaces.map((w) => w.id));
  const viewItem = (v: (typeof views)[number], close: () => void) => (
    <MenuItem
      key={v.id}
      icon={v.sharedWorkspaceId ? <Users size={15} /> : <Bookmark size={15} />}
      checked={saved?.id === v.id}
      onSelect={() => {
        close();
        navigate(savedViewPath(wsId, v));
      }}
    >
      {v.name}
    </MenuItem>
  );
  const title = saved?.name ?? BASE_LABELS[state.base];
  const canPaste = useCanPaste();
  const clipCount = useTaskClip((s) => (s.clip ? topIds(s.clip).length : 0));
  const subsAll = useSubtaskFold((s) => s.all);
  const selectMode = useSelection((s) => s.mode);
  return (
    <header className="mobile-top tasks-top">
      <button className="btn-ghost icon-btn touch" onClick={() => ui.setSidebar(true)} aria-label="Open menu">
        <Menu size={21} />
      </button>
      <Dropdown buttonClass="tasks-top-title" title={`${title}: switch view`} placement="bottom-start" trigger={<><span className="truncate">{title}</span><ChevronDown size={18} /></>}>
        {(close) => (
          <div className="menu">
            {BASES.map((b) => (
              <MenuItem
                key={b}
                checked={!saved && state.base === b}
                onSelect={() => {
                  close();
                  navigate(`/w/${wsId}/tasks/${b}`);
                }}
              >
                {BASE_LABELS[b]}
              </MenuItem>
            ))}
            {groups.mine.length > 0 && (
              <>
                <MenuSeparator />
                <MenuLabel>{t('tasks.views.mine')}</MenuLabel>
                {groups.mine.map((v) => viewItem(v, close))}
              </>
            )}
            {groups.shared.map((g) => (
              <div key={g.workspaceId}>
                <MenuSeparator />
                <MenuLabel>{t('tasks.views.sharedIn', { workspace: workspaces.find((w) => w.id === g.workspaceId)?.name ?? '' })}</MenuLabel>
                {g.views.map((v) => viewItem(v, close))}
              </div>
            ))}
            {canEdit && (
              <>
                <MenuSeparator />
                {saved && dirty && canSave && <MenuItem onSelect={() => (close(), void saveOpenView(wsId, saved))}>Save “{saved.name}”</MenuItem>}
                <MenuItem onSelect={() => (close(), void saveViewAs(wsId, navigate))}>Save this view…</MenuItem>
              </>
            )}
          </div>
        )}
      </Dropdown>
      <div className="mobile-top-actions">
        <PresentationIconButton />
        <NotificationBell size={20} />
        <button className="btn-ghost icon-btn touch" onClick={openMobileSearch} aria-label="Search tasks">
          <Search size={20} />
        </button>
        <Dropdown buttonClass="btn-ghost icon-btn touch" title="View options" placement="bottom-end" trigger={<MoreHorizontal size={20} />}>
          <div className="menu">
            {canEdit && (
              <>
                <MenuItem icon={<SquareCheck size={15} />} onSelect={() => (selectMode ? selection.end() : selection.startMode())}>
                  {selectMode ? 'Done selecting' : 'Select tasks'}
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            {canEdit && canPaste && (
              <>
                <MenuItem icon={<ClipboardPaste size={15} />} onSelect={pasteIntoList}>
                  Paste {clipCount === 1 ? 'task' : `${clipCount} tasks`}
                </MenuItem>
                <MenuSeparator />
              </>
            )}
            <MenuLabel>Group by</MenuLabel>
            {GROUP_OPTIONS.map(([g, l]) => (
              <MenuItem key={g} keepOpen checked={state.group === g} onSelect={() => taskView.setGroup(g)}>
                {l}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuLabel>Sort</MenuLabel>
            {SORT_OPTIONS.map(([k, l]) => (
              <MenuItem key={k} keepOpen checked={state.sort === k} onSelect={() => taskView.setSort(k)}>
                {l}
              </MenuItem>
            ))}
            <MenuSeparator />
            <MenuItem checked={state.showCompleted} onSelect={() => taskView.setShowCompleted(!state.showCompleted)}>
              Completed
            </MenuItem>
            <MenuItem checked={subsAll} onSelect={() => subtaskFold.setAll(!subsAll)}>
              Expand subtasks
            </MenuItem>
            <MenuItem disabled={!canReset} onSelect={taskView.reset}>
              Reset view
            </MenuItem>
            <MenuItem onSelect={() => void import('../../print/print.ts').then((m) => m.printView())}>Print</MenuItem>
          </div>
        </Dropdown>
      </div>
    </header>
  );
}
