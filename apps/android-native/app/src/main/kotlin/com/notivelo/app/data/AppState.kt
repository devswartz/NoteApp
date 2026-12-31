package com.notivelo.app.data

import androidx.compose.runtime.Immutable
import com.notivelo.app.edit.EditingBox
import com.notivelo.app.ink.InkOp
import com.notivelo.app.ink.InkPick
import com.notivelo.app.ink.InkSettings
import com.notivelo.app.ink.InkStrokeSpec
import com.notivelo.app.media.MediaKind
import com.notivelo.app.media.PickedFile
import com.notivelo.core.PageInfo
import com.notivelo.core.SearchResults
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.core.Tree
import com.notivelo.core.User
import com.notivelo.core.Workspace
import com.notivelo.core.WorkspaceMember

enum class Phase { Loading, SignedOut, SignedIn }

/** One ink stroke ready to draw: the core's outline as path commands (0 move, 1 line, 2 circle cx cy r, 3 close). */
@Immutable
class InkShape(val id: String, val highlighter: Boolean, /** ARGB. */ val argb: Int, val ops: FloatArray)

enum class PageStatus { Connecting, Synced, Offline, NoAccess, Ended }

/** The page open on screen: what the core returned (from the store first, then live) and its connection. */
@Immutable
data class PageView(
    val pageId: String,
    val info: PageInfo? = null,
    val ink: List<InkShape> = emptyList(),
    /** The strokes the Select tool has picked (ids as the ink model has them now) and their frame. */
    val inkPick: InkPick = InkPick.None,
    val status: PageStatus = PageStatus.Connecting,
    /** The box being edited (its text engine), if any. */
    val editing: EditingBox? = null,
    /** The page's undo and redo have a step (the buttons enable from these). */
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
    /** Counts every box write and undo, so the canvas drops the drag it was showing. */
    val rev: Int = 0,
    /** Local edits the server has not confirmed yet (the core's `unsentUpdates`), polled while the page is open. */
    val unsent: Int = 0,
    /** Everyone else on the page (the bar's avatars), and their carets in the boxes. */
    val people: List<PagePerson> = emptyList(),
    val carets: List<com.notivelo.core.BoxCursor> = emptyList(),
    /** The person whose caret the canvas keeps in view, and the last spot to scroll to. */
    val following: PagePerson? = null,
    val reveal: Reveal? = null,
    /** The page's picture boxes (the core's `pictureBoxIds`, docs/design/images.md phase B), read with the page. */
    val pictures: Set<String> = emptySet(),
)

/**
 * The quick-add dialog: the date the group it was opened from stands for, and what else the group stands for (its assignee, or
 * Unassigned, and its team: TaskRow.tsx `InlineAdd`); [pageId]: the page open when it was opened (Q, the palette's New task), the task
 * goes on it (commands.tsx `openQuickAdd({ pageId })`).
 */
@Immutable
data class QuickAddState(
    val dueDate: String? = null,
    /** What the dialog starts with (the search's "Create task"). */
    val text: String = "",
    val pageId: String? = null,
    val assigneeId: String? = null,
    val unassigned: Boolean = false,
    val teamId: String? = null,
)

/** The search palette: what is typed and what the core found for it (the last answer stays up while the next one loads). */
@Immutable
data class SearchState(val query: String = "", val results: SearchResults? = null, val busy: Boolean = false, /** Page id → its workspace id (the hit's workspace label). */ val pageWorkspace: Map<String, String> = emptyMap())

/** Where signing out with unsent changes stands: sending them, or asking about the ones that could not be sent. */
sealed interface SigningOut {
    data object Syncing : SigningOut
    /** [locked]: some of them are edits on an unlocked locked page, which the device can't keep: signing out loses those. */
    data class Unsynced(val count: Int, val locked: Boolean = false) : SigningOut
}

/** Everything the screens show, in one value; [AppViewModel] is the only writer. */
@Immutable
data class AppState(
    val phase: Phase = Phase.Loading,
    val server: String = DEFAULT_SERVER,
    val signingIn: Boolean = false,
    val error: String? = null,
    val user: User? = null,
    val workspaces: List<Workspace> = emptyList(),
    /**
     * The focused workspace: the one of the notebook, page or Settings workspace in hand (unified workspaces, data/Unified.kt). Not a
     * switcher: every workspace's notebooks and tasks show together; this only says where per-workspace things come from right now.
     */
    val workspaceId: String? = null,
    /** Every workspace's notebooks, sections and pages in one tree (built from [workspaceTrees]). */
    val tree: Tree? = null,
    /** Each workspace's tree with its notebook roles, in workspace order (the notebook list's groups). */
    val workspaceTrees: List<WsTree> = emptyList(),
    /** Notebook id → its workspace id. */
    val notebookWs: Map<String, String> = emptyMap(),
    /** Where new standalone tasks and notebooks land when nothing else decides. */
    val defaultWorkspaceId: String? = null,
    /** Workspace id → its icon and colour, for the workspaces that have one (data/WorkspaceLooks.kt; the rest show the folder). */
    val workspaceLooks: Map<String, WsLook> = emptyMap(),
    /** The workspace quick add put a task in last (it starts there next time when several are selected). */
    val lastQuickAddWs: String? = null,
    /** The task views' workspace chips (empty: all workspaces). */
    val taskWorkspaces: Set<String> = emptySet(),
    /** Your own chips from before a saved view set its workspaces, put back when you leave it (the web's `prevWorkspaces`); null: untouched. */
    val ownTaskWorkspaces: Set<String>? = null,
    /** The search palette's workspace chips (empty: all workspaces). */
    val searchWorkspaces: Set<String> = emptySet(),
    /** Each task's workspace name and audience. */
    val taskInfo: Map<String, TaskInfo> = emptyMap(),
    /** Members, teams and tags of every workspace (by workspace id); [members], [teams] and [tags] are all of them together. */
    val membersBy: Map<String, List<WorkspaceMember>> = emptyMap(),
    val teamsBy: Map<String, List<TaskTeam>> = emptyMap(),
    val tagsBy: Map<String, List<TaskTag>> = emptyMap(),
    val treeLoading: Boolean = false,
    /** Open tasks per page id. */
    val taskCounts: Map<String, Int> = emptyMap(),
    /** The notebook the sidebar (tablet) and the drawer (phone) show. */
    val notebookId: String? = null,
    /** The notebook open in the phone's Notes drill-down; none shows the notebook list. */
    val phoneNotebookId: String? = null,
    val sectionId: String? = null,
    val pageId: String? = null,
    /** The phone shell is on screen (Root.kt says so): Notes then drills into [phoneNotebookId]. */
    val phoneLayout: Boolean = false,
    /** Whether the Back and the Forward button have somewhere to go (NavBack.kt). */
    val canGoBack: Boolean = false,
    val canGoForward: Boolean = false,
    /** The pages last opened on this device, newest first (the sidebar's Recent group; `Favourites.visit`). */
    val recentPages: List<String> = emptyList(),
    /** The workspace's tasks (the Tasks views, the task lines on pages). */
    val tasks: List<Task> = emptyList(),
    /** Tasks ticked a moment ago: each keeps its row on the Tasks lists, dimmed, for a moment (the web's `lingering`; ui/tasks/Linger.kt). */
    val lingering: Set<String> = emptySet(),
    val tab: Tab = Tab.Notes,
    val taskList: TaskList = TaskList.Today,
    /** Upcoming: Mine (false) or Everyone. */
    val everyone: Boolean = false,
    /** The task whose detail sheet is open. */
    val taskDetailId: String? = null,
    val page: PageView? = null,
    /** A short message for the toast (a refused task tick). */
    val notice: String? = null,
    /** Signing out with changes the server doesn't have: sending them, then the question. */
    val signingOut: SigningOut? = null,
    /** Workspaces dropped from the device (the server no longer lists them): the toast says each in turn after [notice]. */
    val removedWorkspaces: List<RemovedWorkspace> = emptyList(),
    /** A newer version of the app is out (row 66): the sticky toast offers it until closed. */
    val update: UpdateOffer? = null,
    /** The look scenes: stand-in data (a page is "edited by you"). */
    val preview: Boolean = false,
    /** Titles of pages the tasks are written on that the tree doesn't list (the look scenes). */
    val otherPageTitles: Map<String, String> = emptyMap(),
    /** The workspace's people (the `@` menu), loaded when a box is first edited. */
    val members: List<WorkspaceMember> = emptyList(),
    /** Task assignees the members don't name, as the core named them (data/TaskPeople.kt). */
    val namedPeople: Map<PeopleKey, List<com.notivelo.core.TaskPerson>> = emptyMap(),
    /** The tasks with every field (by id), the workspace's teams and tags: for the team chip, tags, Team and Repeat rows. */
    val details: Map<String, TaskDetail> = emptyMap(),
    val teams: List<TaskTeam> = emptyList(),
    val tags: List<TaskTag> = emptyList(),
    val quickAdd: QuickAddState? = null,
    /** The search palette, open when set. */
    val search: SearchState? = null,
    /** The pen bar (draw mode): open, tool, colours, widths, finger drawing. */
    val ink: InkSettings = InkSettings(),
    /** A picker the activity should open (the slash menu's Image or File, the ribbon's Insert); it clears this when it has. */
    val pickRequest: MediaKind? = null,
    /** A downloaded file the activity should open with the system (then clears this). */
    val openFile: OpenFile? = null,
    /** Settings, when open (full screen on the phone, in the content area on tablets). */
    val settings: SettingsState? = null,
    /** The workspace's Members screen (people, invites), when open. */
    val membersScreen: MembersState? = null,
    /** What the member screens may offer per workspace id (the core's membership policy), as last read; absent: [MemberRules] alone. */
    val memberPolicies: Map<String, MemberPolicy> = emptyMap(),
    /** Tasks shown as a calendar (the List | Calendar toggle in the Tasks top bar): month or week and the day shown in [calendar]. */
    val tasksCalendar: Boolean = false,
    val calendar: CalendarState = CalendarState(),
    /** How the task views are filtered, sorted and grouped (kept while the app runs). */
    val taskView: com.notivelo.app.ui.tasks.TaskView = com.notivelo.app.ui.tasks.TaskView.of(TaskList.Today),
    /** Saved views above workspaces (yours, and the shared ones of the selected workspaces), and the one that is open. */
    val savedViews: List<com.notivelo.core.SavedViewInfo> = emptyList(),
    val openViewId: String? = null,
    /** Task rows picked for the bulk bar; the toast of the last bulk write, which offers Undo. */
    val selection: Set<String> = emptySet(),
    val undoLabel: String? = null,
    /** The Tasks screen's "Select tasks" mode (⋯ menu): select boxes on every row, a tap picks; stays on after an action until Done or back. */
    val taskSelectMode: Boolean = false,
    /** Notebook id → the page last open in it (per device, NavMemory). */
    val lastPages: Map<String, String> = emptyMap(),
    /** Settings › "When opening a notebook" (per device). */
    val notebookOpen: NotebookOpen = NotebookOpen.LastPage,
    /** Your reminders per task, read when its detail opens. */
    val reminders: Map<String, List<com.notivelo.core.TaskReminder>> = emptyMap(),

    /** Settings extras, the inbox and workspace screens (see [AccountState]). */
    val account: com.notivelo.app.ui.settings.AccountState = com.notivelo.app.ui.settings.AccountState(),
    /** "Check your email" (see [com.notivelo.app.ui.auth.AuthState]). */
    val auth: com.notivelo.app.ui.auth.AuthState = com.notivelo.app.ui.auth.AuthState(),
    /** An invite link waiting to be finished (sign-up pre-filled, confirmation, then its workspace opens). */
    val invite: PendingInvite? = null,
    /** Joining by invite link and "Shared with me" (see [com.notivelo.app.ui.workspace.ExtrasState]). */
    val extras: com.notivelo.app.ui.workspace.ExtrasState = com.notivelo.app.ui.workspace.ExtrasState(),
    /** Opened from what is saved on this device because the server could not be reached at launch; it keeps trying (see [AppViewModel.restore]). */
    val offlineStart: Boolean = false,
    /** Local-first sync (M7): the last sync found the server unreachable (the pill shows), and the tree and task changes waiting to be sent. */
    val syncOffline: Boolean = false,
    val waiting: Int = 0,
    /** Tree editing: the open menu / dialog (ui/pages). */
    val pages: com.notivelo.app.ui.pages.PagesState = com.notivelo.app.ui.pages.PagesState(),
    /** The notebook Share dialog and Settings > Workspaces (ui/workspace/Unified*.kt). */
    val unified: com.notivelo.app.ui.workspace.UnifiedState = com.notivelo.app.ui.workspace.UnifiedState(),
    /** The task model: the server has it, the pending cut, the note's selection of task lines (data/TaskModelOps.kt). */
    val taskModel: TaskModelState = TaskModelState(),
) {
    val workspace: Workspace? get() = workspaces.firstOrNull { it.id == workspaceId }

    fun workspaceNamed(id: String?): Workspace? = id?.let { w -> workspaces.firstOrNull { it.id == w } }
    fun workspaceOfNotebook(id: String?): String? = id?.let { notebookWs[it] }
    fun workspaceOfSection(id: String?): String? = id?.let { s -> tree?.sections?.firstOrNull { it.id == s } }?.let { notebookWs[it.notebookId] }
    fun workspaceOfPage(id: String?): String? = id?.let { p -> tree?.pages?.firstOrNull { it.id == p } }?.let { workspaceOfSection(it.sectionId) }

    /** Your role on a notebook (View, Edit, Manage); Edit when not known (the look scenes: Manage). */
    fun role(notebookId: String?): com.notivelo.core.GrantRole {
        if (preview) return com.notivelo.core.GrantRole.MANAGE
        val ws = workspaceOfNotebook(notebookId) ?: return com.notivelo.core.GrantRole.EDIT
        return workspaceTrees.firstOrNull { it.workspace.id == ws }?.roles?.get(notebookId) ?: com.notivelo.core.GrantRole.EDIT
    }
    fun canManage(notebookId: String?): Boolean = role(notebookId) == com.notivelo.core.GrantRole.MANAGE
    fun canEdit(notebookId: String?): Boolean = role(notebookId) != com.notivelo.core.GrantRole.VIEW

    /** Only you can open the notebook (the lock icon). */
    fun onlyMe(notebookId: String): Boolean {
        val ws = workspaceOfNotebook(notebookId)
        val t = workspaceTrees.firstOrNull { it.workspace.id == ws } ?: return tree?.notebooks?.firstOrNull { it.id == notebookId }?.visibility == "private"
        return notebookId in t.onlyMe
    }

    /** The workspaces the Tasks screen shows (its filter, else all), in workspace order. */
    val selectedWorkspaces: List<String> get() = TasksAcross.selected(taskWorkspaces, workspaces)

    /** Where quick add may put a standalone task: the selected workspaces you can add to, starting on the only / last used / default one. */
    val quickAddTargets: QuickAddTargets get() = TasksAcross.quickAddTargets(workspaces, taskWorkspaces, lastQuickAddWs, defaultWorkspaceId)

    /** Where a new standalone task goes: quick add's starting workspace, else the focused one. */
    val newTaskWorkspaceId: String?
        get() = quickAddTargets.defaultId ?: workspaceId?.takeIf { w -> workspaces.any { it.id == w } } ?: workspaces.firstOrNull()?.id

    /** Teams, tags and people of one workspace (pickers of a task offer its workspace's only). */
    fun teamsIn(ws: String?): List<TaskTeam> = ws?.let { teamsBy[it] } ?: teams
    fun tagsIn(ws: String?): List<TaskTag> = ws?.let { tagsBy[it] } ?: tags
    fun membersIn(ws: String?): List<WorkspaceMember> = ws?.let { membersBy[it] } ?: members

    /** The task views show the workspace chip on rows when more than one workspace is shown. */
    val showTaskWorkspace: Boolean get() = workspaces.size > 1 && taskWorkspaces.size != 1
}

/** What the shell can ask for. The look scenes use [NoActions]. */
interface ShellActions {
    /** Focus a workspace (links, invites, Settings > Workspaces): no switching, every workspace shows at once. */
    fun selectWorkspace(id: String) {}
    /** A link to a workspace alone: open the place kept for it (WorkspaceMemory.kt). False: none is kept. */
    fun openWorkspacePlace(id: String): Boolean = false

    /** Unified workspaces: the task views' and the search's workspace chips (empty: all), the default workspace, a task's audience. */
    fun setTaskWorkspaces(ids: Set<String>) {}
    fun setSearchWorkspaces(ids: Set<String>) {}
    fun setDefaultWorkspace(id: String) {}
    fun setTaskAudience(taskId: String, audience: com.notivelo.core.TaskAudience, teamId: String?) {}

    /** Notebook Share dialog and Settings > Workspaces (see [com.notivelo.app.ui.workspace.UnifiedActions]). */
    val unified: com.notivelo.app.ui.workspace.UnifiedActions get() = com.notivelo.app.ui.workspace.NoUnifiedActions

    /** The sidebar's notebook picker. */
    fun selectNotebook(id: String) {}

    /** The phone's Notes list: open a notebook screen. */
    fun openPhoneNotebook(id: String) {}

    fun openSection(id: String) {}
    fun openPage(id: String) {}
    fun back() {}

    /** The Back ([back]) or Forward button: the place shown before, or the one left by going back (NavBack.kt). */
    fun goHistory(back: Boolean) {}

    /** The shell on screen is the phone's ([phone]) or the tablet's. */
    fun setPhoneLayout(phone: Boolean) {}

    /** The Notes tab / rail button: the overview. */
    fun goNotes() {}

    /** The Tasks tab / rail button, and a task view. */
    fun goTasks() {}
    fun selectTaskList(list: TaskList) {}
    fun setEveryone(everyone: Boolean) {}

    /** Tick or untick a task (the one write in the native preview). */
    fun toggleTask(id: String) {}

    /** Open (or close, with null) a task's detail sheet. */
    fun openTask(id: String?) {}
    fun clearNotice() {}

    /** Edit a box of the open page; the tap's place (px in the box) puts the caret there. */
    fun startEditing(boxId: String, tapX: Float = -1f, tapY: Float = -1f) {}
    fun stopEditing() {}

    /** Box calls on the open page (page px from the page origin). New boxes open for editing. */
    fun createBox(x: Double, y: Double) {}
    fun moveBox(id: String, x: Double, y: Double) {}
    fun resizeBox(id: String, width: Double) {}

    /** The open page's title and icon (null clears it): shown at once, written to the server, the tree read again. */
    fun renamePage(id: String, title: String) {}
    fun setPageIcon(id: String, icon: String?) {}

    /** Look up the pages linking to [pageId] (ui/page/Backlinks.kt shows them). */
    fun loadBacklinks(pageId: String) {}

    /** The open page's colour and rule lines (ribbon › Page); null leaves one as it is. */
    fun setPageSettings(color: String?, rules: String?) {}

    /** A task line in a box changed a task (title typed, new task line): read the task list again (edit/TaskTitle.kt). */
    fun reloadTasks() {}

    /** Comment threads on the open page (ui/page/Comments.kt): the call runs, [com.notivelo.app.ui.page.PageComments] keeps the answer. */
    fun comments(op: com.notivelo.app.ui.page.CommentOp) {}

    /** `[[` › Create "title": a page beside the open one; [done] gets its id (the box then links to it). */
    fun createLinkedPage(title: String, done: (String) -> Unit) {}

    /** Version history of the open page (ui/page/VersionHistory.kt): list, preview, restore. */
    fun versions(op: com.notivelo.app.ui.page.VersionOp) {}

    /** Follow a collaborator (a second pick of the same person, or [stopFollowing], ends it). */
    fun follow(person: PagePerson) {}
    fun stopFollowing() {}

    /** The edited box's caret or selection moved (view offsets): shown on the others' screens. */
    fun cursorMoved(boxId: String, anchor: Int, head: Int) {}

    /** Page options › Export as Markdown (ui/page/PageExport.kt). */
    fun exportMarkdown() {}

    /** Page options › Export as PDF: the same Markdown laid out on A4 sheets, shared as a file. */
    fun exportPdf() {}

    /**
     * The grip dropped a block (or the picked lines) of the edited box on another box (edit/BlockDrag.kt): [from] is the
     * block's view offset in the edited box; [locate] gives the drop's view offset and side in the target box's engine.
     */
    fun moveBlockToBox(targetBoxId: String, from: Int, locate: (com.notivelo.app.edit.TextEngine) -> Pair<Int, Boolean>?) {}

    /** Templates on an empty page (ui/page/Templates.kt): load the workspace's saved ones; start the open page from a built-in or a saved one. */
    fun loadTemplates() {}
    fun useBuiltinTemplate(id: String) {}
    fun useTemplate(templateId: String) {}

    /** Whole boxes on the open page (edit/BoxClipboard.kt): copy or cut [ids] to the box clipboard, paste it (page px; null: nudged), duplicate, delete. */
    fun copyBoxes(ids: List<String>, cut: Boolean) {}
    fun pasteBoxes(x: Double?, y: Double?) {}
    fun duplicateBoxes(ids: List<String>) {}
    fun deleteBoxes(ids: List<String>) {}

    /**
     * Images phase B (docs/design/images.md): move the picture that is top-level block [index] of box [fromBox] (`moveImage`, one
     * undo step). [moveImageToBox]: into [targetBoxId]'s text, at the top-level block index [locate] works out in that box's engine.
     */
    fun moveImage(fromBox: String, index: Int, to: com.notivelo.core.ImageTarget) {}
    fun moveImageToBox(fromBox: String, index: Int, targetBoxId: String, locate: (com.notivelo.app.edit.TextEngine) -> Int?) {}

    /** The page's undo and redo: one stack across text, ink and boxes. */
    fun undoPage() {}
    fun redoPage() {}

    /** The text view changed a box: the undo buttons read the stack again. */
    fun pageEdited() {}

    /** Task edits (task detail and lists). */
    fun updateTask(id: String, changes: TaskChanges) {}

    /** The row's swipe "Tomorrow": due [day], with a "Moved to tomorrow" toast whose Undo puts the old date back (the web's `moveToTomorrow`). */
    fun moveToTomorrow(id: String, day: String) {}
    fun deleteTask(id: String) {}
    fun addSubtask(parentId: String, title: String) {}

    /** The quick-add dialog (the lists' Add task, the FAB), with the date of the group it was opened from. */
    fun newTask(dueDate: String? = null) {}
    /** "Add task" under a task group: its date, assignee (or Unassigned) and team. */
    fun newTaskIn(group: QuickAddState) {}
    fun closeQuickAdd() {}

    /** The search palette: open, close, type; "Create task" opens the quick add with the typed text. */
    fun openSearch() {}
    fun closeSearch() {}
    fun setSearchQuery(query: String) {}
    fun newTaskFrom(text: String) {}

    /** Share target "Save as note" (ui/system/ShareHost.kt): a page in the Inbox section titled [title], [bodyJson] (editor JSON) in one box, opened. */
    fun saveSharedNote(title: String, bodyJson: String?) {}
    fun addQuickTask(text: String) {}

    /** Images and files: ask for the picker (the edited box takes the result), upload a picked or pasted file (null: it could not be read), open a stored file. */
    fun pickMedia(kind: MediaKind) {}
    fun clearPickRequest() {}
    fun uploadMedia(file: PickedFile?) {}
    fun openMedia(src: String, name: String, mime: String) {}
    fun clearOpenFile() {}

    /** Draw mode: the pen bar's open state and settings, and the page's ink writes (page points, one undo step each). */
    fun toggleDraw() {}
    fun setInk(ink: InkSettings) {}
    fun addInkStroke(stroke: InkStrokeSpec) {}
    fun eraseInk(track: FloatArray, partial: Boolean) {}

    /** Select tool: pick by lasso (page points, x y pairs) or by tap, clear the pick, or apply a menu edit to the pick (one undo step). */
    fun inkLasso(polygon: FloatArray) {}
    fun inkTap(x: Float, y: Float) {}
    fun inkClearPick() {}
    fun inkApply(op: InkOp) {}

    // Members (the workspace menu's Members screen)
    fun openMembers() {}
    fun closeMembers() {}
    fun inviteMember(email: String, role: String) {}
    /** [inviteMember], also adding the person to Teams and giving them notebooks on joining. */
    fun inviteMemberWith(email: String, role: String, teamIds: List<String>, notebooks: List<InviteGive>) {}
    fun resendInvite(email: String) {}
    fun setMemberRole(userId: String, role: String) {}
    fun removeMember(userId: String) {}
    fun revokeInvite(email: String) {}
    /** Read what the member screens may offer for [workspaceId] into [AppState.memberPolicies] (quiet when it fails). */
    fun loadMemberPolicy(workspaceId: String) {}

    /** Try the server again now (the offline pill's Retry). */
    fun retryConnection() {}

    /** Sign out: unsent changes are sent first; when some are left, [AppState.signingOut] asks. */
    fun signOut() {}

    /** The question's answers: sign out anyway (the unsent changes stay on this device for this account), or stay. */
    fun confirmSignOut() {}
    fun cancelSignOut() {}

    /** Settings: open it (the drawer's user row, the account menu), show a section (null: the phone's list), leave it, and the phone's back (section to list to the app). */
    fun openSettings() {}
    fun openSettingsSection(section: SettingsSection?) {}

    /** Settings > About > Third-party notices: open (true) or close the notices screen over the About section. */
    fun showThirdPartyNotices(show: Boolean) {}

    /** The Calendar view's "Calendar feed" button: Settings, on Notifications, where the feed link lives. */
    fun openCalendarFeed() {}

    /** The "new version" toast was closed: this version is not offered again. */
    fun dismissUpdate() {}
    fun closeSettings() {}
    fun settingsBack() {}

    /** Profile: save the name and avatar colour. */
    fun saveProfile(name: String, color: String) {}

    /** Tasks as a list or a calendar (the top bar's toggle, palette G C); the calendar's day and week / month. */
    fun showTasksAs(calendar: Boolean) {}
    fun toggleTasksCalendar() {}
    fun setCalendar(calendar: CalendarState) {}

    /** The task views' filters, sort and group. */
    fun setTaskView(view: com.notivelo.app.ui.tasks.TaskView) {}

    /**
     * Saved views: open one in All tasks, save what is on screen (filters, workspaces, list or calendar) as a new one ([shareIn]: share it
     * in that workspace), overwrite one with it, delete one; [pickViewWorkspaces]: a view whose workspaces are gone gets new ones.
     */
    fun openSavedView(id: String) {}
    fun saveView(name: String, shareIn: String?) {}
    fun pickViewWorkspaces(id: String, workspaceIds: Set<String>) {}
    fun updateSavedView(id: String) {}
    fun deleteSavedView(id: String) {}

    /** A drop (or Move up / down) in a saved view you may change: its query gets sort "manual" and [order], saved at once (PATCH). */
    fun saveViewOrder(id: String, order: List<String>) {}

    /** Bulk select: pick or unpick a row, clear; write every picked task (one Undo), delete them; the Undo toast. */
    fun toggleSelect(id: String) {}
    fun clearSelection() {}
    fun bulkUpdate(changes: TaskChanges, label: String) {}
    fun bulkDelete() {}

    /** Write [changes] to [ids] with one Undo (the shared select bar: the Tasks screen's picks or a note's picked lines). */
    fun bulkUpdateIds(ids: List<String>, changes: TaskChanges, label: String) {}

    /** The Tasks screen's "Select tasks" mode: on (nothing picked yet), off (Done, back, Esc: the picks go too). */
    fun startTaskSelect() {}
    fun endTaskSelect() {}

    /** Settings › "When opening a notebook". */
    fun setNotebookOpen(mode: NotebookOpen) {}
    fun undoBulk() {}

    /** Undo / Redo on the Tasks views (Ctrl+Z, Ctrl+Shift+Z): the last batch task change made there, one step each. */
    fun undoTasks() {}
    fun redoTasks() {}
    fun clearUndo() {}

    /** The task detail's Reminders (read, add N minutes before the due time, remove) and "Create tag" (made and put on the task). */
    fun loadReminders(taskId: String) {}
    fun addReminder(taskId: String, minutesBefore: Int) {}
    fun deleteReminder(taskId: String, reminderId: String) {}
    fun createTag(taskId: String, name: String) {}

    /** Quick add with its chips: the line (parsed by the core), the chips' date, and what the other chips set. */
    fun addQuickTaskWith(text: String, dueDate: String?, extras: com.notivelo.app.ui.tasks.QuickExtras, another: Boolean = false) {}

    /** Settings, the inbox and the workspace screens' calls (see [com.notivelo.app.ui.settings.AccountActions]). */
    val account: com.notivelo.app.ui.settings.AccountActions get() = com.notivelo.app.ui.settings.NoAccountActions

    /** Sign-up and email confirmation (see [com.notivelo.app.ui.auth.AuthActions]). */
    val auth: com.notivelo.app.ui.auth.AuthActions get() = com.notivelo.app.ui.auth.NoAuthActions

    /** Join with an invite link, Shared with me (see [com.notivelo.app.ui.workspace.ExtrasActions]). */
    val extras: com.notivelo.app.ui.workspace.ExtrasActions get() = com.notivelo.app.ui.workspace.NoExtrasActions

    /** The tree's writes: create, rename, delete, duplicate, move, copy (see [com.notivelo.app.ui.pages.PagesActions]). */
    val pages: com.notivelo.app.ui.pages.PagesActions get() = com.notivelo.app.ui.pages.NoPagesActions

    /** The task model: the task clipboard, the line menu, the note's and the task list's bars (see [TaskModelActions]). */
    val taskModel: TaskModelActions get() = NoTaskModelActions
}

object NoActions : ShellActions
