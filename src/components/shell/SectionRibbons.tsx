// The ribbon in every section (desktop and tablet; phones have none): the note's ribbon on a
// page (src/editor/Toolbar.tsx), and here the Tasks, Notes overview and Settings ribbons. Same frame, look and
// collapse state everywhere. They drive the state the pages already use, so the two stay in sync both ways: the task
// views' store (src/pages/tasks/taskViewState.ts: filters, list or calendar, week or month), saved views, the task
// workspace filter, and the calendar's date (?d).
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowUpDown,
  BookPlus,
  Bookmark,
  BookmarkPlus,
  Building2,
  ClipboardPaste,
  Copy,
  FolderInput,
  Link2,
  Link2Off,
  ListChecks,
  ListIndentDecrease,
  ListIndentIncrease,
  ListTree,
  Scissors,
  CalendarDays,
  CircleCheck,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Eye,
  FilePlus,
  LayoutTemplate,
  FilterX,
  Flag,
  FolderPlus,
  Layers,
  Plus,
  Printer,
  RotateCcw,
  Rows3,
  SlidersHorizontal,
  SquareCheck,
  Tag,
  Trash2,
  Upload,
  User,
  UserRound,
  Users,
} from 'lucide-react';
import { Group, Ribbon, RibbonButton, RibbonFrame, RibbonMenu, Sep } from '../../editor/Toolbar.tsx';
import { pickMarkdownFiles, setPendingImport } from '../../editor/exportPage.ts';
import { importPdfAsPage } from '../../printout/importPdf.ts';
import { post } from '../../api.ts';
import { errorToast, toast, ui, useStore } from '../../store.ts';
import { MenuItem, MenuLabel, MenuSeparator } from '../ui.tsx';
import { WorkspaceIcon } from '../WorkspaceIcon.tsx';
import { useOneNoteEnabled } from '../OneNoteImport.tsx';
import { pickEnexFiles, startEvernoteImport } from '../EvernoteImport.tsx';
import { promptDialog } from './dialogs.tsx';
import { NewFromTemplateItems } from './SectionTemplates.tsx';
import { createPageIn } from '../../editor/defaultTemplates.ts';
import { openNewNotebook } from './NewNotebookDialog.tsx';
import { useNotesSelection, viewTarget } from './navState.ts';
import { today } from '../../../shared/dates.ts';
import { currentSetup, meOn, presentationChanged, setDensity, subtaskFold, taskView, useDensity, useSubtaskFold, useTaskView } from '../../pages/tasks/taskViewState.ts';
import { AddFilterMenu, KINDS, activeKinds, type Kind } from '../../pages/tasks/FilterChips.tsx';
import { GROUP_OPTIONS, SORT_OPTIONS, SavedViewActions, saveOpenView, saveViewAs, useCanSaveOver, useIsWsAdmin } from '../../pages/tasks/ViewActions.tsx';
import { chipsDiffer, savedViewPath, useSavedViews, viewGroups, type SavedView } from '../../pages/tasks/savedViews.ts';
import { BASE_LABELS, lockedMe, sameSetup } from '../../pages/tasks/viewSetup.ts';
import { viewFilterCount } from '../../pages/tasks/ListViews.tsx';
import { actionTargets, selection, useSelection } from '../../pages/tasks/selection.ts';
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
  pasteIntoList,
  promoteSelected,
} from '../../pages/tasks/taskActions.ts';
import { useCanPaste } from '../../store/taskClipboard.ts';
import { lookupTask, useTasks } from '../../store/tasks.ts';
import { setTaskWorkspaceFilter, useUnified } from '../../store/unified.ts';
import { DueMenu, PriorityMenu } from '../TaskControls.tsx';
import { calendarDate, setCalendarDate, stepCalendar } from '../../pages/tasks/CalendarView.tsx';
import { BulkAssignMenu, BulkTagMenu } from '../../pages/tasks/BulkMenus.tsx';
import { useCanAddTasks, useCanEditSome } from '../../pages/tasks/rights.ts';
import { useMyWorkspaces, useShowWorkspaces } from '../../pages/tasks/WorkspaceChips.tsx';
import { t } from '../../i18n/index.ts';

/** Picks the ribbon for the current route. */
export function AppRibbon({ wsId, pathname }: { wsId: string; pathname: string }) {
  const rest = pathname.slice(`/w/${wsId}/`.length);
  if (rest.startsWith('p/')) return <Ribbon />;
  if (rest.startsWith('tasks/')) return <TasksRibbon wsId={wsId} />;
  if (rest.startsWith('settings')) return <SettingsRibbon wsId={wsId} />;
  return <NotesRibbon wsId={wsId} />;
}

const useCanEdit = () => useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role !== 'viewer');
const VIEWER = 'Viewers can’t add to this workspace';
const end = <span className="tb-spacer" />;

// ───────────── Tasks ─────────────
// docs/design/tasks-page.md §2: the panel is for going places, the ribbon is for doing things. New · Clipboard · Task ·
// Place (these act on the selection, or the focused row) · View (List | Calendar, Group, Sort…) · Calendar (shown as
// a calendar: Today, ◀ ▶, Week | Month) · Filter (Workspaces, Filter, Me, Reset) · Views. Task and Place act on the
// tasks the user may edit (by each task's own workspace); someone who can edit none gets Copy and Copy link only.

const PICK_FIRST = 'Select tasks first (Select, or click the box left of a task)';

function TasksRibbon({ wsId }: { wsId: string }) {
  const navigate = useNavigate();
  const canEdit = useCanEditSome();
  const canAdd = useCanAddTasks();
  const isAdmin = useIsWsAdmin();
  const state = useTaskView();
  const [params, setParams] = useSearchParams();
  const calendar = state.presentation === 'calendar';
  const calMode = state.calendarMode;
  const cursor = calendarDate(params);
  const setDate = (d: string) => setParams((p) => setCalendarDate(p, d), { replace: true });
  const unit = calMode === 'week' ? t('tasks.calendar.week').toLowerCase() : t('tasks.calendar.month').toLowerCase();
  const chips = useUnified((s) => s.taskWorkspaceFilter);
  const { base, filters, sort, group, showCompleted } = state;
  const density = useDensity((d) => d.density);
  const views = useSavedViews(wsId);
  const saved = state.savedId ? views.find((v) => v.id === state.savedId) : undefined;
  const canSaveOver = useCanSaveOver(saved);
  const ids = useSelection((s) => s.ids);
  const focus = useSelection((s) => s.focus);
  const selectMode = useSelection((s) => s.mode);
  const tasks = useTasks();
  const targets = actionTargets({ ids, focus });
  const noTargets = !targets.length && PICK_FIRST;
  const allDone = targets.length > 0 && targets.every((id) => (tasks[id] ?? lookupTask(id))?.status === 'done');
  const locked = lockedMe(base);
  const dirty = !sameSetup(currentSetup(state), state.opened) || presentationChanged(state);
  const count = viewFilterCount(base, filters);
  const hide: Kind[] = locked ? ['assignee'] : [];
  const openView = (v: SavedView) => navigate(savedViewPath(wsId, v));
  const myWs = useMyWorkspaces();
  const groups = viewGroups(views, chips, myWs.map((w) => w.id));
  const label = BASE_LABELS[base];
  const canPaste = useCanPaste();
  const subsAll = useSubtaskFold((s) => s.all);
  const allWs = useStore((s) => s.workspaces);
  const editableWs = allWs.filter((w) => w.role !== 'viewer');

  return (
    <RibbonFrame strip={calendar ? 'New · View · Calendar · Filter · Views' : 'New · Clipboard · Task · Place · View · Filter · Views'} section>
      <Group label="New">
        <RibbonButton label="New task" text="New task" title="New task (Q)" icon={<Plus />} disabled={!canAdd && VIEWER} onClick={() => ui.openQuickAdd({})} />
        {canEdit && (
          <RibbonButton
            label={selectMode ? 'Done selecting' : 'Select tasks'}
            icon={<SquareCheck />}
            active={selectMode}
            title={selectMode ? 'Done selecting (Esc)' : 'Select tasks: click tasks to pick them, then act on them all at once'}
            onClick={() => (selectMode ? selection.end() : selection.startMode())}
          />
        )}
      </Group>
      {/* Shown as a calendar there are no rows to select: the Clipboard, Task and Place groups step aside. */}
      {!calendar && (
        <>
      <Sep />
      <Group label="Clipboard">
        {canEdit && (
          <RibbonButton
            label="Paste"
            icon={<ClipboardPaste />}
            disabled={!canPaste && 'Cut or copy tasks first'}
            title="Paste (Ctrl+V): a cut task is taken off its page, a copy is a new task"
            onClick={pasteIntoList}
          />
        )}
        {canEdit && <RibbonButton label="Cut" icon={<Scissors />} disabled={noTargets} title="Cut (Ctrl+X): paste to move" onClick={() => cutSelected(targets)} />}
        <RibbonButton label="Copy" icon={<Copy />} disabled={noTargets} title="Copy (Ctrl+C): paste makes a copy" onClick={() => copySelected(targets)} />
        <RibbonButton label="Copy link" icon={<Link2 />} disabled={noTargets} title="Copy link (Ctrl+Shift+C): paste into a note as a link" onClick={() => copyLinks(targets)} />
      </Group>
      {canEdit && (
        <>
          <Sep />
          <Group label="Task">
            <RibbonButton
              label={allDone ? 'Reopen' : 'Complete'}
              icon={allDone ? <RotateCcw /> : <CircleCheck />}
              disabled={noTargets}
              title={allDone ? 'Reopen (X)' : 'Complete (X)'}
              onClick={() => completeTasks(targets, allDone)}
            />
            <RibbonMenu label="Due date" text="Due" compact icon={<CalendarDays />} disabled={noTargets} bare>
              <DueMenu value={null} onChange={(dueDate) => bulkSet(targets, { dueDate }, 'Rescheduled')} />
            </RibbonMenu>
            <RibbonMenu label="Assign" text="Assign" compact icon={<UserRound />} disabled={noTargets} bare>
              <BulkAssignMenu ids={targets} />
            </RibbonMenu>
            <RibbonMenu label="Priority" text="Priority" compact icon={<Flag />} disabled={noTargets} bare>
              <PriorityMenu value={4} onChange={(priority) => bulkSet(targets, { priority }, 'Priority set')} />
            </RibbonMenu>
            <RibbonMenu label="Tags" text="Tags" compact icon={<Tag />} disabled={noTargets} bare>
              <BulkTagMenu ids={targets} />
            </RibbonMenu>
            <RibbonButton label="Delete" icon={<Trash2 />} disabled={noTargets} title="Move to Trash (Delete)" onClick={() => deleteTasks(targets)} />
          </Group>
          <Sep />
          <Group label="Place">
            <RibbonButton label="Move to page" icon={<FolderInput />} disabled={noTargets} title="Move to page… (M)" onClick={() => moveSelectedToPage(targets)} />
            <RibbonButton
              label="Detach"
              icon={<Link2Off />}
              disabled={noTargets || (!anyPlaced(targets) && 'Only tasks on a page can be taken off it')}
              title="Break free from the page: the task keeps its notes"
              onClick={() => detachSelected(targets)}
            />
            {editableWs.length > 1 && (
              <RibbonMenu label="Workspace" compact icon={<Building2 />} disabled={noTargets}>
                <MenuLabel>Move to workspace</MenuLabel>
                {editableWs.map((w) => (
                  <MenuItem key={w.id} icon={<WorkspaceIcon ws={w} size={18} />} checked={targets.length > 0 && targets.every((id) => lookupTask(id)?.workspaceId === w.id)} onSelect={() => moveSelectedToWorkspace(targets, w.id)}>
                    {w.name}
                  </MenuItem>
                ))}
              </RibbonMenu>
            )}
            <RibbonButton label="Make subtask of" icon={<ListIndentIncrease />} disabled={noTargets} title="Make subtask of… (Tab: of the task above)" onClick={() => makeSubtaskOf(targets)} />
            <RibbonButton
              label="Promote"
              icon={<ListIndentDecrease />}
              disabled={noTargets || (!anySubtask(targets) && 'Only subtasks can be promoted')}
              title="Promote to a task of its own (Shift+Tab)"
              onClick={() => promoteSelected(targets)}
            />
          </Group>
        </>
      )}
        </>
      )}
      <Sep />
      <Group label="View">
        {/* List | Calendar is beside the view's title; shown as a calendar, the ribbon has a way back too. (The list's
            ribbon is full: nothing more fits on one row.) */}
        {calendar && (
          <RibbonButton label={t('tasks.presentation.list')} icon={<ListChecks />} title={t('tasks.presentation.showList')} onClick={() => taskView.setPresentation('list')} />
        )}
        {!calendar && (
          <>
        <RibbonMenu label="Group by" text={`Group: ${GROUP_OPTIONS.find(([g]) => g === group)?.[1] ?? 'None'}`} compact icon={<Layers />}>
          {GROUP_OPTIONS.map(([g, l]) => (
            <MenuItem key={g} checked={group === g} onSelect={() => taskView.setGroup(g)}>
              {l}
            </MenuItem>
          ))}
        </RibbonMenu>
        <RibbonMenu label="Sort" text={`Sort: ${SORT_OPTIONS.find(([k]) => k === sort)?.[1] ?? 'Due date'}`} compact icon={<ArrowUpDown />}>
          {SORT_OPTIONS.map(([k, l]) => (
            <MenuItem key={k} checked={sort === k} onSelect={() => taskView.setSort(k)}>
              {l}
            </MenuItem>
          ))}
        </RibbonMenu>
          </>
        )}
        <RibbonButton
          label="Completed"
          icon={<Eye />}
          active={showCompleted}
          title={showCompleted ? 'Hide completed tasks' : 'Show completed tasks at the bottom of the list'}
          onClick={() => taskView.setShowCompleted(!showCompleted)}
        />
        {!calendar && (
          <>
        <RibbonButton
          label="Expand subtasks"
          icon={<ListTree />}
          active={subsAll}
          title={subsAll ? 'Fold every task’s subtasks' : 'List every task’s subtasks under it'}
          onClick={() => subtaskFold.setAll(!subsAll)}
        />
        <RibbonButton
          label="Compact"
          icon={<Rows3 />}
          active={density === 'compact'}
          title="Compact rows: one line per task"
          onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
        />
          </>
        )}
      </Group>
      {calendar && (
        <>
          <Sep />
          <Group label={t('tasks.presentation.calendar')}>
            <RibbonButton label={t('tasks.calendar.goToday')} text={t('tasks.calendar.today')} icon={<CalendarDays />} disabled={cursor === today() && t('tasks.calendar.alreadyToday')} onClick={() => setDate(today())} />
            <RibbonButton label={t('tasks.calendar.previous', { unit })} icon={<ChevronLeft />} onClick={() => setDate(stepCalendar(cursor, calMode, -1))} />
            <RibbonButton label={t('tasks.calendar.next', { unit })} icon={<ChevronRight />} onClick={() => setDate(stepCalendar(cursor, calMode, 1))} />
            <RibbonMenu label={t('tasks.calendar.weekOrMonth')} text={calMode === 'week' ? t('tasks.calendar.week') : t('tasks.calendar.month')} compact icon={<CalendarRange />}>
              <MenuItem checked={calMode === 'week'} onSelect={() => taskView.setCalendarMode('week')}>
                {t('tasks.calendar.week')}
              </MenuItem>
              <MenuItem checked={calMode === 'month'} onSelect={() => taskView.setCalendarMode('month')}>
                {t('tasks.calendar.month')}
              </MenuItem>
            </RibbonMenu>
          </Group>
        </>
      )}
      <Sep />
      <Group label="Filter">
        {/* The workspace chips are in the filter bar; shown as a calendar the ribbon has room for the same choice. */}
        {calendar && <WorkspacesMenu />}
        <RibbonMenu label={count ? `Filter (${count} on)` : 'Filter'} text="Filter" icon={<SlidersHorizontal />} count={count} bare>
          {(close) => <AddFilterMenu filters={filters} onChange={taskView.setFilters} active={activeKinds(filters).filter((k) => !hide.includes(k))} close={close} kinds={KINDS.filter((k) => !hide.includes(k.key))} />}
        </RibbonMenu>
        <RibbonButton
          label="Me"
          text="Me"
          icon={<User />}
          active={locked || meOn(filters)}
          disabled={locked && `${label} always shows your tasks`}
          title="Only tasks assigned to me"
          onClick={taskView.toggleMe}
        />
        <RibbonButton label="Reset" icon={<FilterX />} disabled={!dirty && 'Nothing to reset: this is how the view opens'} title="Back to how this view opens" onClick={taskView.reset} />
      </Group>
      <Sep />
      <Group label="Views">
        <RibbonMenu label={saved ? `Saved views: ${saved.name}` : 'Saved views'} text="Views" icon={<Bookmark />} count={saved ? 1 : 0}>
          {groups.mine.length || groups.shared.length ? (
            <>
              {groups.mine.length > 0 && <MenuLabel>{t('tasks.views.mine')}</MenuLabel>}
              {groups.mine.map((v) => (
                <MenuItem key={v.id} icon={<Bookmark size={15} />} checked={saved?.id === v.id} onSelect={() => openView(v)}>
                  {v.name}
                </MenuItem>
              ))}
              {groups.shared.map((g) => (
                <SharedViewsLabel key={g.workspaceId} workspaceId={g.workspaceId}>
                  {g.views.map((v) => (
                    <MenuItem key={v.id} icon={<Users size={15} />} checked={saved?.id === v.id} onSelect={() => openView(v)}>
                      {v.name}
                    </MenuItem>
                  ))}
                </SharedViewsLabel>
              ))}
            </>
          ) : (
            <div className="muted small rb-menu-empty">No saved views yet. Filter any view, then Save.</div>
          )}
        </RibbonMenu>
        <RibbonMenu label="Save view" text="Save" icon={<BookmarkPlus />}>
          {saved && (
            <MenuItem
              disabled={!canSaveOver || (!dirty && !saved.scopeGone && !chipsDiffer(saved.workspaces, chips))}
              onSelect={() => void saveOpenView(wsId, saved)}
            >
              {canSaveOver ? `Save “${saved.name}”` : `Only the owner can save “${saved.name}”`}
            </MenuItem>
          )}
          <MenuItem onSelect={() => void saveViewAs(wsId, navigate)}>Save as new view…</MenuItem>
          {saved && canSaveOver && (
            <>
              <MenuSeparator />
              <MenuLabel>{saved.name}</MenuLabel>
              <SavedViewActions v={saved} wsId={wsId} isAdmin={isAdmin} />
            </>
          )}
        </RibbonMenu>
        <RibbonButton label="Print" title="Print this view (Ctrl+P)" icon={<Printer />} onClick={() => void import('../../print/print.ts').then((m) => m.printView())} />
      </Group>
      {end}
    </RibbonFrame>
  );
}

/** "Shared in <Workspace>" over the views shared there. */
function SharedViewsLabel({ workspaceId, children }: { workspaceId: string; children: React.ReactNode }) {
  const name = useMyWorkspaces().find((w) => w.id === workspaceId)?.name ?? '';
  return (
    <>
      <MenuLabel>{t('tasks.views.sharedIn', { workspace: name })}</MenuLabel>
      {children}
    </>
  );
}

/** The ribbon's workspace menu: the same choice as the chips in the filter bar (All, or several). */
function WorkspacesMenu() {
  const show = useShowWorkspaces();
  const workspaces = useMyWorkspaces();
  const value = useUnified((s) => s.taskWorkspaceFilter);
  if (!show) return null;
  const picked = value.filter((id) => workspaces.some((w) => w.id === id));
  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    setTaskWorkspaceFilter(next.length === workspaces.length ? [] : next);
  };
  const text = picked.length === 0 ? t('tasks.workspaces.all') : picked.length === 1 ? (workspaces.find((w) => w.id === picked[0])?.name ?? '') : t('tasks.workspaces.some', { count: picked.length });
  return (
    <RibbonMenu label={`${t('tasks.workspaces.label')}: ${text}`} text={text} compact icon={<Building2 />} count={picked.length}>
      <MenuLabel>{t('tasks.workspaces.label')}</MenuLabel>
      <MenuItem keepOpen checked={!picked.length} onSelect={() => setTaskWorkspaceFilter([])}>
        {t('tasks.workspaces.all')}
      </MenuItem>
      <MenuSeparator />
      {workspaces.map((w) => (
        <MenuItem key={w.id} keepOpen icon={<WorkspaceIcon ws={w} size={18} />} checked={picked.includes(w.id)} onSelect={() => toggle(w.id)}>
          {w.name}
        </MenuItem>
      ))}
    </RibbonMenu>
  );
}

// ───────────── Notes overview (no page open) ─────────────

function NotesRibbon({ wsId }: { wsId: string }) {
  const navigate = useNavigate();
  const canEdit = useCanEdit();
  const oneNote = useOneNoteEnabled();
  const tree = useStore((s) => s.tree);
  const sel = useNotesSelection(wsId);
  const sectionId = tree.sections.some((s) => s.id === sel.sectionId) ? sel.sectionId : (tree.sections[0]?.id ?? null);
  const notebook = tree.notebooks.find((n) => n.id === sel.notebookId) ?? tree.notebooks.find((n) => n.id === tree.sections.find((s) => s.id === sectionId)?.notebookId);
  const noSection = !sectionId && 'Create a notebook first';
  // `template`: 'default' for New page (the section's default template), a template id, or null for blank (imports).
  const createPage = async (template: 'default' | string | null = null) => {
    if (!sectionId) return null;
    try {
      const { id } = await createPageIn(sectionId, template);
      return id;
    } catch (e) {
      errorToast(e);
      return null;
    }
  };
  const newSection = async () => {
    if (!notebook) return;
    const name = (await promptDialog({ title: `New section in ${notebook.name}`, label: 'Name', confirmLabel: 'Create' }))?.trim();
    if (name) post(`/notebooks/${notebook.id}/sections`, { name }).catch(errorToast);
  };
  const importMarkdown = async () => {
    const files = await pickMarkdownFiles();
    if (!files.length) return;
    const id = await createPage();
    if (!id) return;
    setPendingImport(id, files);
    navigate(`/w/${wsId}/p/${id}`);
  };
  return (
    <RibbonFrame strip="New · Import" section>
      <Group label="New">
        <RibbonButton
          label="New page"
          text="New page"
          title="New page (N)"
          icon={<FilePlus />}
          disabled={!canEdit ? VIEWER : noSection}
          onClick={() => void createPage('default').then((id) => id && navigate(`/w/${wsId}/p/${id}`))}
        />
        <RibbonMenu label="New page from template" text="From template" icon={<LayoutTemplate />} disabled={!canEdit ? VIEWER : noSection} bare>
          {(close) => (
            <div className="menu" role="menu" aria-label="New page from template">
              {sectionId && (
                <NewFromTemplateItems
                  sectionId={sectionId}
                  pick={(t) => {
                    close();
                    void createPage(t).then((id) => id && navigate(`/w/${wsId}/p/${id}`));
                  }}
                />
              )}
            </div>
          )}
        </RibbonMenu>
        <RibbonButton label="New section" text="New section" icon={<FolderPlus />} disabled={!canEdit ? VIEWER : !notebook && 'Create a notebook first'} onClick={() => void newSection()} />
        <RibbonButton label="New notebook" text="New notebook" icon={<BookPlus />} disabled={!canEdit && VIEWER} onClick={openNewNotebook} />
      </Group>
      <Sep />
      <Group label="Import">
        <RibbonMenu label="Import" text="Import" icon={<Upload />} disabled={!canEdit && VIEWER}>
          <MenuItem
            onSelect={() => {
              if (!oneNote) return toast('OneNote import isn’t set up on this server');
              navigate(`/w/${wsId}/settings?s=workspace`);
            }}
          >
            From OneNote…
          </MenuItem>
          <MenuItem
            onSelect={() =>
              void pickEnexFiles().then((files) => {
                if (!files.length) return;
                navigate(`/w/${wsId}/settings?s=workspace`);
                toast(t('import.evernote.started'));
                return startEvernoteImport(wsId, files);
              }).catch(errorToast)
            }
          >
            {t('import.evernote.menu')}
          </MenuItem>
          <MenuItem onSelect={() => (sectionId ? void importMarkdown() : toast('Create a notebook first'))}>Markdown files…</MenuItem>
          <MenuItem onSelect={() => void importPdfAsPage(sectionId, (id) => navigate(`/w/${wsId}/p/${id}`))}>PDF…</MenuItem>
        </RibbonMenu>
      </Group>
      {end}
    </RibbonFrame>
  );
}

// ───────────── Settings ─────────────

function SettingsRibbon({ wsId }: { wsId: string }) {
  const navigate = useNavigate();
  return (
    <RibbonFrame strip="Navigate" section>
      <Group label="Navigate">
        <RibbonButton label="Back to notes" text="Back to notes" icon={<ArrowLeft />} onClick={() => navigate(viewTarget(wsId, 'notes'))} />
      </Group>
      {end}
    </RibbonFrame>
  );
}
