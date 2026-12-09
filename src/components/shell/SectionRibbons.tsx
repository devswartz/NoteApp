// The ribbon in every section (desktop and tablet; phones have none): the note's ribbon on a
// page (src/editor/Toolbar.tsx), and here the Tasks, Calendar, Notes overview and Settings
// ribbons. Same frame, look and collapse state everywhere. They drive the state the pages
// already use, so the two stay in sync both ways: the task views' store
// (src/pages/tasks/taskViewState.ts), saved views, and the calendar's URL (?d, mode, who, tags, team).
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
  UsersRound,
} from 'lucide-react';
import { Group, Ribbon, RibbonButton, RibbonFrame, RibbonMenu, Sep } from '../../editor/Toolbar.tsx';
import { pickMarkdownFiles, setPendingImport } from '../../editor/exportPage.ts';
import { importPdfAsPage } from '../../printout/importPdf.ts';
import { post } from '../../api.ts';
import { errorToast, toast, ui, useStore } from '../../store.ts';
import { MenuItem, MenuLabel, MenuSeparator } from '../ui.tsx';
import { WorkspaceIcon } from '../WorkspaceIcon.tsx';
import { LabelDot } from '../Labels.tsx';
import { useOneNoteEnabled } from '../OneNoteImport.tsx';
import { promptDialog } from './dialogs.tsx';
import { NewFromTemplateItems } from './SectionTemplates.tsx';
import { createPageIn } from '../../editor/defaultTemplates.ts';
import { openNewNotebook } from './NewNotebookDialog.tsx';
import { useNotesSelection, viewTarget } from './navState.ts';
import { orderedTeams, teamLabel } from '../../lib/taskViews.ts';
import { today } from '../../../shared/dates.ts';
import { currentSetup, meOn, setDensity, subtaskFold, taskView, useDensity, useSubtaskFold, useTaskView } from '../../pages/tasks/taskViewState.ts';
import { AddFilterMenu, KINDS, activeKinds, type Kind } from '../../pages/tasks/FilterChips.tsx';
import { GROUP_OPTIONS, SORT_OPTIONS, SavedViewActions, saveOpenView, saveViewAs, useCanSaveOver, useIsWsAdmin } from '../../pages/tasks/ViewActions.tsx';
import { savedViewPath, useSavedViews, type SavedView } from '../../pages/tasks/savedViews.ts';
import { BASE_LABELS, lockedMe, sameSetup } from '../../pages/tasks/viewSetup.ts';
import { viewFilterCount } from '../../pages/tasks/ListViews.tsx';
import { actionTargets, selection, useSelection } from '../../pages/tasks/selection.ts';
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
  pasteIntoList,
  promoteSelected,
  setTags,
} from '../../pages/tasks/taskActions.ts';
import { useCanPaste } from '../../store/taskClipboard.ts';
import { bulkUpdate, lookupTask, useTasks } from '../../store/tasks.ts';
import { useUnified } from '../../store/unified.ts';
import { AssigneeMenu, DueMenu, PriorityMenu } from '../TaskControls.tsx';
import { TagMenu } from '../Labels.tsx';
import {
  calendarDate,
  calendarMode,
  calendarTags,
  calendarTeam,
  calendarWho,
  setCalendarDate,
  setCalendarMode,
  stepCalendar,
} from '../../pages/tasks/CalendarView.tsx';

/** Picks the ribbon for the current route. */
export function AppRibbon({ wsId, pathname }: { wsId: string; pathname: string }) {
  const rest = pathname.slice(`/w/${wsId}/`.length);
  if (rest.startsWith('p/')) return <Ribbon />;
  if (rest.startsWith('tasks/calendar')) return <CalendarRibbon />;
  if (rest.startsWith('tasks/')) return <TasksRibbon wsId={wsId} />;
  if (rest.startsWith('settings')) return <SettingsRibbon wsId={wsId} />;
  return <NotesRibbon wsId={wsId} />;
}

const useCanEdit = () => useStore((s) => s.workspaces.find((w) => w.id === s.wsId)?.role !== 'viewer');
const VIEWER = 'Viewers can’t add to this workspace';
const end = <span className="tb-spacer" />;

// ───────────── Tasks ─────────────
// docs/design/tasks-page.md §2: the panel is for going places, the ribbon is for doing things. New · Clipboard · Task ·
// Place (these act on the selection, or the focused row) · View · Filter · Views. Viewers get Copy and Copy link only.

const PICK_FIRST = 'Select tasks first (Select, or click the box left of a task)';

function TasksRibbon({ wsId }: { wsId: string }) {
  const navigate = useNavigate();
  const canEdit = useCanEdit();
  const isAdmin = useIsWsAdmin();
  const state = useTaskView();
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
  const dirty = !sameSetup(currentSetup(state), state.opened);
  const count = viewFilterCount(base, filters);
  const hide: Kind[] = locked ? ['assignee'] : [];
  const tags = commonTags(targets);
  const openView = (v: SavedView) => navigate(savedViewPath(wsId, v));
  const label = BASE_LABELS[base];
  const canPaste = useCanPaste();
  const subsAll = useSubtaskFold((s) => s.all);
  const allWs = useStore((s) => s.workspaces);
  const editableWs = allWs.filter((w) => w.role !== 'viewer');

  return (
    <RibbonFrame strip="New · Clipboard · Task · Place · View · Filter · Views" section>
      <Group label="New">
        <RibbonButton label="New task" text="New task" title="New task (Q)" icon={<Plus />} disabled={!canEdit && VIEWER} onClick={() => ui.openQuickAdd({})} />
        {canEdit && (
          <RibbonButton
            label={selectMode ? 'Done selecting' : 'Select tasks'}
            text="Select"
            icon={<SquareCheck />}
            active={selectMode}
            title={selectMode ? 'Done selecting (Esc)' : 'Select tasks: click tasks to pick them, then act on them all at once'}
            onClick={() => (selectMode ? selection.end() : selection.startMode())}
          />
        )}
      </Group>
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
              <DueMenu value={null} onChange={(dueDate) => void bulkUpdate(targets, { dueDate }, 'Rescheduled')} />
            </RibbonMenu>
            <RibbonMenu label="Assign" text="Assign" compact icon={<UserRound />} disabled={noTargets} bare>
              <AssigneeMenu value={null} onChange={(assigneeId) => void bulkUpdate(targets, { assigneeId }, 'Reassigned')} />
            </RibbonMenu>
            <RibbonMenu label="Priority" text="Priority" compact icon={<Flag />} disabled={noTargets} bare>
              <PriorityMenu value={4} onChange={(priority) => void bulkUpdate(targets, { priority }, 'Priority set')} />
            </RibbonMenu>
            <RibbonMenu label="Tags" text="Tags" compact icon={<Tag />} disabled={noTargets} bare>
              <TagMenu value={tags} onChange={(next) => setTags(targets, tags, next)} />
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
      <Sep />
      <Group label="View">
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
        <RibbonButton
          label="Completed"
          icon={<Eye />}
          active={showCompleted}
          title={showCompleted ? 'Hide completed tasks' : 'Show completed tasks at the bottom of the list'}
          onClick={() => taskView.setShowCompleted(!showCompleted)}
        />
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
      </Group>
      <Sep />
      <Group label="Filter">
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
          {views.length ? (
            views.map((v) => (
              <MenuItem key={v.id} icon={v.shared ? <Users size={15} /> : <Bookmark size={15} />} checked={saved?.id === v.id} onSelect={() => openView(v)}>
                {v.name}
              </MenuItem>
            ))
          ) : (
            <div className="muted small rb-menu-empty">No saved views yet. Filter any view, then Save.</div>
          )}
        </RibbonMenu>
        <RibbonMenu label="Save view" text="Save" icon={<BookmarkPlus />}>
          {saved && (
            <MenuItem
              disabled={!canSaveOver || (!dirty && !savedChipsChanged(saved))}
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

/** The saved view remembers workspaces and the chips differ from them. */
function savedChipsChanged(v: SavedView): boolean {
  const chips = useUnified.getState().taskWorkspaceFilter;
  return !!v.workspaces && (v.workspaces.length !== chips.length || v.workspaces.some((w) => !chips.includes(w)));
}

// ───────────── Calendar ─────────────

function CalendarRibbon() {
  const [params, setParams] = useSearchParams();
  const canEdit = useCanEdit();
  const tags = useStore((s) => s.tags);
  const teams = useStore((s) => s.teams);
  const mode = calendarMode(params);
  const who = calendarWho(params);
  const tagIds = calendarTags(params);
  const team = calendarTeam(params);
  const cursor = calendarDate(params);
  const set = (fn: (p: URLSearchParams) => URLSearchParams | void) =>
    setParams(
      (p) => {
        fn(p);
        return p;
      },
      { replace: true },
    );
  const setParam = (k: string, v: string | null) => set((p) => (v ? p.set(k, v) : p.delete(k)));
  const toggleTag = (id: string) => {
    const next = tagIds.includes(id) ? tagIds.filter((x) => x !== id) : [...tagIds, id];
    setParam('tags', next.join(',') || null);
  };
  const unit = mode === 'week' ? 'week' : 'month';
  return (
    <RibbonFrame strip="New · Navigate · View · Filter" section>
      <Group label="New">
        <RibbonButton label="New task" text="New task" title="New task (Q)" icon={<Plus />} disabled={!canEdit && VIEWER} onClick={() => ui.openQuickAdd({})} />
      </Group>
      <Sep />
      <Group label="Navigate">
        <RibbonButton label="Go to today" text="Today" icon={<CalendarDays />} disabled={cursor === today() && 'Already showing today'} onClick={() => set((p) => setCalendarDate(p, today()))} />
        <RibbonButton label={`Previous ${unit}`} icon={<ChevronLeft />} onClick={() => set((p) => setCalendarDate(p, stepCalendar(cursor, mode, -1)))} />
        <RibbonButton label={`Next ${unit}`} icon={<ChevronRight />} onClick={() => set((p) => setCalendarDate(p, stepCalendar(cursor, mode, 1)))} />
      </Group>
      <Sep />
      <Group label="View">
        <RibbonButton label="Week" text="Week" icon={<CalendarRange />} active={mode === 'week'} onClick={() => set((p) => setCalendarMode(p, 'week'))} />
        <RibbonButton label="Month" text="Month" icon={<CalendarDays />} active={mode === 'month'} onClick={() => set((p) => setCalendarMode(p, 'month'))} />
      </Group>
      <Sep />
      <Group label="Filter">
        <RibbonButton label="Mine" text="Mine" icon={<User />} active={who === 'mine'} onClick={() => setParam('who', null)} />
        <RibbonButton label="Everyone" text="Everyone" icon={<Users />} active={who === 'all'} onClick={() => setParam('who', 'all')} />
        <RibbonMenu label="Tags filter" text="Tags" icon={<Tag />} count={tagIds.length}>
          {tags.length ? (
            tags.map((t) => (
              <MenuItem key={t.id} icon={<LabelDot color={t.color} />} checked={tagIds.includes(t.id)} keepOpen onSelect={() => toggleTag(t.id)}>
                {t.name}
              </MenuItem>
            ))
          ) : (
            <div className="muted small rb-menu-empty">No tags yet.</div>
          )}
          {tagIds.length > 0 && (
            <>
              <MenuSeparator />
              <MenuItem icon={<FilterX size={15} />} onSelect={() => setParam('tags', null)}>
                Remove Tags filter
              </MenuItem>
            </>
          )}
        </RibbonMenu>
        <RibbonMenu label="Team filter" text="Team" icon={<UsersRound />} count={team ? 1 : 0}>
          {teams.length ? (
            [...orderedTeams(teams).map((t) => ({ id: t.id, label: teamLabel(t, teams), icon: <LabelDot color={t.color} /> })), { id: 'none', label: 'No team', icon: null }].map((t) => (
              <MenuItem key={t.id} icon={t.icon} checked={team === t.id} onSelect={() => setParam('team', t.id)}>
                {t.label}
              </MenuItem>
            ))
          ) : (
            <div className="muted small rb-menu-empty">No teams yet. Owners and admins add them in Settings → Teams.</div>
          )}
          {team && (
            <>
              <MenuSeparator />
              <MenuItem icon={<FilterX size={15} />} onSelect={() => setParam('team', null)}>
                Remove Team filter
              </MenuItem>
            </>
          )}
        </RibbonMenu>
      </Group>
      {end}
    </RibbonFrame>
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
