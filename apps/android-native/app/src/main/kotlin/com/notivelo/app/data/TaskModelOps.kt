package com.notivelo.app.data

import com.notivelo.app.edit.TaskClipboard
import com.notivelo.app.edit.TextEngine
import com.notivelo.core.Task
import com.notivelo.core.TaskBulkAction
import com.notivelo.core.TaskChangeResult
import com.notivelo.core.TaskClip
import com.notivelo.core.TaskClipOp
import com.notivelo.core.TaskPasteKind
import com.notivelo.core.TaskPlace
import com.notivelo.core.TaskUndo
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// The task model on Android (docs/design/task-model.md; the core's task_model.rs; Apple's TaskModel.swift):
// - Cut works like Excel: the task lines and rows fade (dashed) and nothing changes until a paste, which is a server move. Esc, a new
//   copy or cut, or another app taking the clipboard cancels it.
// - Copy then paste duplicates; "Copy link" pastes a chip (`taskLink`); Break free detaches; Promote lifts a subtask out.
// - One delete to Trash with Undo; a selection of task lines in a note (long-press, the line menu's Select), with a bar.
// Against a server without `tasks2` the old behaviour stays (the text clipboard, per-task writes).

/** This device's task-model state (never synced). */
data class TaskModelState(
    /** The server has the task model's calls (`tasks2`); false until known. */
    val supported: Boolean = false,
    /** The pending cut: these task lines and rows are drawn faded until a paste or Esc. */
    val cut: Set<String> = emptySet(),
    /** The note's selection of task lines: its page and the picked lines, in the order picked. */
    val pickPage: String? = null,
    val picked: List<String> = emptyList(),
    /**
     * The Task menu's "Select tasks" (docs/design/notes-task-dropdown.md): selection mode that stays on until Done or Esc. Every task line
     * shows a select box, a tap on a line picks it, the bar shows with nothing picked, a bar action lets the lines go but keeps the mode.
     */
    val sticky: Boolean = false,
) {
    fun picks(page: String?): List<String> = if (page != null && pickPage == page) picked else emptyList()

    /** Selection mode is on for this page. */
    fun selectMode(page: String?): Boolean = sticky && page != null && pickPage == page
}

/** The task model's actions (the line menu, the note bar, the task list's bar, the clipboard keys). No-ops by default. */
interface TaskModelActions {
    /** Ask the server once whether it has the task model (cached by the core). */
    fun check() {}

    /** Put tasks on the clipboard; false when nothing was put there. [fragment]: the editor JSON of the copied range in a note. */
    fun clip(op: TaskClipOp, ids: List<String>, fromPage: String?, fragment: String? = null): Boolean = false

    /** Esc, or another copy: the cut is off; nothing changes. */
    fun cancelCut() {}

    /** The task clipboard on the system clipboard, if there is one of ours. */
    fun readClip(): TaskClip? = null

    /** Paste at [to] (a spot in a note or a task's notes), or where there is no page (null: the Tasks view). A link calls [linked]. */
    fun paste(clip: TaskClip, to: TaskPlace?, linked: (List<String>) -> Unit = {}) {}

    fun detach(ids: List<String>) {}
    fun promote(ids: List<String>) {}

    /** The tasks become subtasks of [parentId]: one change, with Undo (the toast's, then the view's own). Null: there is no task to put them under, which is said. */
    fun makeSubtasks(ids: List<String>, parentId: String?) {}
    fun moveToPage(ids: List<String>, pageId: String) {}

    /** "Make subtask of…": the tasks go into [parentId]'s notes (not the parent itself, nor what is already under it). */
    fun makeSubtasksOf(ids: List<String>, parentId: String) {}

    /** "Move to workspace": the tasks go to another workspace, off any page (tasks already there stay; none to move: nothing). */
    fun moveToWorkspace(ids: List<String>, workspaceId: String) {}

    /** Complete or Reopen: one request, one Undo. */
    fun bulk(ids: List<String>, action: TaskBulkAction, label: String) {}

    /** To the Trash, with Undo. */
    fun trash(ids: List<String>) {}

    /** "Make checklist item" (subtasks), "Add subtask" (top-level tasks): edits of the box holding the line. */
    fun makeChecklistItem(id: String) {}
    fun addSubtask(parentId: String) {}

    // The note's selection of task lines.
    fun pick(id: String, page: String) {}

    /** Shift+click in select mode: every line from the last pick to [id] in [order] (the page's task lines, top to bottom) is picked. */
    fun pickRange(order: List<String>, id: String, page: String) = pick(id, page)
    fun pickAll(ids: List<String>, page: String) {}
    fun clearPicks() {}

    /** The Task menu's "Select tasks": the mode starts with nothing picked. */
    fun startSelectMode(page: String) {}

    /** After a bar or menu action on the picked lines: they are let go; the selection mode stays on. */
    fun afterAction() = clearPicks()
}

object NoTaskModelActions : TaskModelActions

/** Pure rules of the task model's words and lists (tested in TaskModelRulesTest). */
object TaskModelRules {
    fun what(n: Int) = if (n == 1) "Task" else "$n tasks"

    /** The toast after a delete (it has Undo): the web's "Task moved to Trash", as Windows and Apple say it. */
    fun trashed(n: Int) = "${what(n)} moved to Trash"

    /** The toast after a paste ("2 tasks moved · will sync when online"); empty for a link. */
    fun pasted(kind: TaskPasteKind, n: Int, r: TaskChangeResult): String {
        val text = when (kind) {
            TaskPasteKind.MOVED -> "${what(n)} moved"
            TaskPasteKind.DETACHED -> "${what(n)} taken off ${if (n == 1) "its page" else "their pages"}"
            TaskPasteKind.DUPLICATED -> "Pasted ${if (n == 1) "1 copy" else "$n copies"}"   // the web's words (taskPlacement.ts)
            // cut or copied in another account: new tasks from what was copied (the web's recreate)
            TaskPasteKind.RECREATED -> "Pasted ${if (n == 1) "a new task" else "$n new tasks"} (the originals aren’t in this account)"
            TaskPasteKind.LINKED -> return ""
        }
        return text + tail(r)
    }

    // ---- the select bar's More: Make subtask of…, Promote, Move to workspace (the web's BulkActions.tsx; parity gap 34) ----

    /** The picked tasks the user may change (the web's onEditable): not locked, and not in a workspace they only view. */
    fun changeable(ids: List<String>, tasks: List<Task>, workspaces: List<com.notivelo.core.Workspace>): List<String> {
        val viewOnly = workspaces.filter { it.role == "viewer" }.map { it.id }.toSet()
        return ids.filter { id -> tasks.firstOrNull { it.id == id }.let { it == null || (!it.locked && it.workspaceId !in viewOnly) } }
    }

    /** The tasks "Make subtask of…" offers as the parent: open, top-level, changeable, not one of the picked. */
    fun parents(tasks: List<Task>, picked: List<String>, workspaces: List<com.notivelo.core.Workspace>): List<Task> {
        val viewOnly = workspaces.filter { it.role == "viewer" }.map { it.id }.toSet()
        return tasks.filter { !it.done && !it.locked && it.parentId == null && it.id !in picked && it.workspaceId !in viewOnly }
    }

    /** The picked tasks that go under [parentId] (the web's makeSubtasks): not the parent itself, not one already under it. */
    fun forParent(ids: List<String>, parentId: String, tasks: List<Task>): List<String> =
        ids.filter { id -> id != parentId && tasks.firstOrNull { it.id == id }?.parentId != parentId }

    fun subtaskSaid(n: Int, parentTitle: String) = "${if (n == 1) "Now a subtask" else "$n subtasks"} of “${parentTitle.ifEmpty { "a task" }}”"

    /** Promote is offered when a picked task is a subtask. */
    fun anySubtask(ids: List<String>, tasks: List<Task>) = tasks.any { it.id in ids && it.parentId != null }

    /** The workspaces "Move to workspace" lists: those the user may change tasks in, and only when there is more than one. */
    fun moveWorkspaces(all: List<com.notivelo.core.Workspace>): List<com.notivelo.core.Workspace> =
        all.filter { it.role != "viewer" }.takeIf { it.size > 1 }.orEmpty()

    /** The picked tasks a move to [workspaceId] takes (the web's moveToWorkspace): not a subtask picked with its parent, not one already there. */
    fun toWorkspace(ids: List<String>, workspaceId: String, tasks: List<Task>): List<String> = ids.filter { id ->
        val t = tasks.firstOrNull { it.id == id }
        t != null && t.workspaceId != workspaceId && (t.parentId == null || t.parentId !in ids)
    }

    fun workspaceSaid(n: Int, workspace: String) = "Moved $n ${if (n == 1) "task" else "tasks"} to $workspace"

    fun tail(r: TaskChangeResult): String =
        (if (r.queued) " · will sync when online" else "") + (if (r.changes.isEmpty()) "" else " · " + r.changes.joinToString(", "))

    /**
     * Shift+click: the lines from the last pick to [id] in [order] (both ends included) are added to the picks; with nothing picked yet,
     * or either end not in [order], only [id] is toggled.
     */
    fun range(s: TaskModelState, order: List<String>, id: String, page: String): TaskModelState {
        val base = if (s.pickPage == page) s.picked else emptyList()
        val anchor = base.lastOrNull()
        val a = anchor?.let { order.indexOf(it) } ?: -1
        val b = order.indexOf(id)
        if (a < 0 || b < 0) return toggle(s, id, page)
        val span = order.subList(minOf(a, b), maxOf(a, b) + 1)
        // the clicked line ends up last, so the next Shift+click ranges from it
        val added = span.filter { it !in base && it != id } + id
        return s.copy(pickPage = page, picked = base.filter { it != id } + added)
    }

    /** Toggle [id] in the picks of [page] (picks of another page are dropped). */
    fun toggle(s: TaskModelState, id: String, page: String): TaskModelState {
        val base = if (s.pickPage == page) s.picked else emptyList()
        val next = if (id in base) base - id else base + id
        return s.copy(pickPage = page, picked = next)
    }

    /**
     * The task list's subtasks (task model §2): an undated subtask whose parent is listed shows only under its parent (folded); a dated
     * one keeps its own row (with "↳ Parent").
     */
    fun visible(rows: List<Task>, shown: Set<String>): List<Task> = rows.filter { t -> !(t.dueDate == null && t.parentId != null && t.parentId in shown) }

    /**
     * Tab on the task list (the web's `indentUnderAbove`): the task the [picked] rows go under is the row right above the first of
     * them that is a task of its own and not one of them. [rows] are the rows on screen, top to bottom, so it is never a task the
     * list hides (a finished one, or a subtask row's parent that is not listed). Null: there is none above.
     */
    fun parentAbove(rows: List<String>, tasks: List<Task>, picked: Collection<String>): String? {
        val set = picked.toSet()
        val first = rows.indexOfFirst { it in set }
        for (i in first - 1 downTo 0) {
            val t = tasks.firstOrNull { it.id == rows[i] } ?: continue
            if (t.id !in set && t.parentId == null) return t.id
        }
        return null
    }

    /** What the toast says when tasks were made subtasks of [parent] (the web's words). */
    fun nowSubtasks(n: Int, parent: String?): String =
        "${if (n == 1) "Now a subtask" else "$n subtasks"} of “${parent?.takeIf { it.isNotEmpty() } ?: "a task"}”"

    /**
     * A parent's subtasks for "▸ N subtasks" (the web's `subtasksUnder`): finished ones too, dated first (by date), then undated,
     * then done, oldest first within each.
     */
    fun subtasksUnder(all: List<Task>, parentId: String): List<Task> =
        all.filter { it.parentId == parentId }
            .sortedWith(compareBy<Task>({ if (it.done) 2 else if (it.dueDate != null) 0 else 1 }, { it.dueDate.orEmpty() }, { it.createdAt }))
}

/** The task model's calls: core calls on [io], results in [state], toasts with Undo through [say]. */
class TaskModelController(
    private val backend: Backend,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val state: MutableStateFlow<AppState>,
    /** A toast; with an Undo when [undo] has something to take back. */
    /** [again] makes the change once more (Redo) and answers its new Undo; it runs off the main thread and may throw a [BackendError]. */
    /** [on]: the page the change was made on (null: the Tasks views), whose Undo it goes on. */
    private val say: (text: String, undo: TaskUndo?, on: String?, again: (() -> TaskUndo?)?) -> Unit,
    private val refreshTasks: () -> Unit,
    /** Run [work] on an engine of the box holding task [id] on the open page (the box being edited, else one opened for it). */
    private val withLine: (id: String, work: (TextEngine) -> Unit) -> Unit,
    /** The page on screen (null: the Tasks views). Read when a change is made: by the time the server answers another view may be up. */
    private val shown: () -> String? = { null },
) : TaskModelActions {
    private var checked = false

    init {
        TaskClipboard.onOtherCopy = { scope.launch { cancelCut() } }
    }

    private val tm get() = state.value.taskModel

    private fun set(f: (TaskModelState) -> TaskModelState) = state.update { it.copy(taskModel = f(it.taskModel)) }

    override fun check() {
        if (checked && tm.supported) return
        scope.launch {
            val on = try { withContext(io) { backend.taskModelSupported() } } catch (e: Exception) { false }
            checked = on
            if (on != tm.supported) set { it.copy(supported = on) }
        }
    }

    override fun clip(op: TaskClipOp, ids: List<String>, fromPage: String?, fragment: String?): Boolean {
        if (!tm.supported || ids.isEmpty()) return false
        val d = try { backend.taskClipboard(op, ids, fromPage, fragment) } catch (e: Exception) { null } ?: return false
        TaskClipboard.put(d)
        set { it.copy(cut = if (op == TaskClipOp.CUT) ids.toSet() else emptySet()) }
        if (op == TaskClipOp.LINK) say("Link copied: paste it into a note", null, null, null)
        return true
    }

    override fun cancelCut() {
        if (tm.cut.isEmpty()) return
        set { it.copy(cut = emptySet()) }
        try { backend.cancelTaskCut() } catch (e: Exception) { }
    }

    override fun readClip(): TaskClip? {
        if (!tm.supported) return null
        val (json, html) = TaskClipboard.read() ?: return null
        return backend.readTaskClip(json, html)
    }

    override fun paste(clip: TaskClip, to: TaskPlace?, linked: (List<String>) -> Unit) {
        if (clip.op == TaskClipOp.LINK) {
            linked(clip.taskIds)
            return
        }
        // the workspace in hand: where tasks copied in another account are made anew when there is no page (the Tasks view)
        val ws = state.value.newTaskWorkspaceId
        val on = shown()
        scope.launch {
            try {
                val r = withContext(io) { backend.pasteTaskClip(clip, to, ws) }
                if (r.kind == TaskPasteKind.MOVED || r.kind == TaskPasteKind.DETACHED) set { it.copy(cut = emptySet()) }
                say(TaskModelRules.pasted(r.kind, r.taskIds.size, r.result), r.result.undo, on) { backend.pasteTaskClip(clip, to, ws).result.undo }
            } catch (e: BackendError) {
                fail(e)
            }
            refreshTasks()
        }
    }

    /** Run a task change (move, detach, bulk, trash) and say so with Undo. */
    private fun change(text: String, work: () -> TaskChangeResult) {
        val on = shown()
        scope.launch {
            try {
                val r = withContext(io) { work() }
                say(text + TaskModelRules.tail(r), r.undo, on) { work().undo }
            } catch (e: BackendError) {
                fail(e)
            }
            refreshTasks()
        }
    }

    private fun fail(e: BackendError) {
        if (e is BackendError.SignedOut) return
        state.update { it.copy(notice = e.message?.takeIf { m -> m.isNotBlank() } ?: "Could not change the tasks.") }
    }

    /** The toast's Undo. */
    fun undo(undo: TaskUndo) {
        scope.launch {
            try {
                withContext(io) { backend.undoTasks(undo) }
            } catch (e: BackendError) {
                fail(e)
            }
            refreshTasks()
        }
    }

    override fun detach(ids: List<String>) {
        if (ids.isEmpty()) return
        change(if (ids.size == 1) "Task taken off the page" else "${ids.size} tasks taken off their pages") { backend.detachTasks(ids) }
    }

    override fun promote(ids: List<String>) {
        val tasks = state.value.tasks
        val subs = tasks.filter { it.id in ids && it.parentId != null }
        val parent = subs.firstOrNull()?.let { s -> tasks.firstOrNull { it.id == s.parentId } }
        if (parent == null) {
            say("Only subtasks can be promoted", null, null, null)
            return
        }
        val list = subs.filter { it.parentId == parent.id }.map { it.id }
        val to = parent.pageId?.let { TaskPlace(pageId = it, boxId = parent.boxId, afterTaskId = parent.id) }
        change(if (list.size == 1) "Promoted to a task of its own" else "${list.size} subtasks promoted") {
            if (to != null) backend.moveTasks(list, to) else backend.detachTasks(list)
        }
    }

    override fun makeSubtasks(ids: List<String>, parentId: String?) {
        if (parentId == null) {
            say("No task above to put it under", null, null, null)
            return
        }
        val tasks = state.value.tasks
        val own = ids.filter { id -> id != parentId && tasks.firstOrNull { it.id == id }?.parentId != parentId }
        if (own.isEmpty()) return
        val parent = tasks.firstOrNull { it.id == parentId }
        change(TaskModelRules.nowSubtasks(own.size, parent?.title)) { backend.moveTasks(own, TaskPlace(parentTaskId = parentId)) }
    }

    override fun moveToPage(ids: List<String>, pageId: String) {
        if (ids.isEmpty()) return
        val title = state.value.tree?.pages?.firstOrNull { it.id == pageId }?.title ?: state.value.otherPageTitles[pageId] ?: ""
        change("${TaskModelRules.what(ids.size)} moved to ${title.ifEmpty { "Untitled" }}") { backend.moveTasks(ids, TaskPlace(pageId = pageId)) }
    }

    override fun makeSubtasksOf(ids: List<String>, parentId: String) {
        val tasks = state.value.tasks
        val own = TaskModelRules.forParent(ids, parentId, tasks)
        if (own.isEmpty()) return
        val title = tasks.firstOrNull { it.id == parentId }?.title.orEmpty()
        change(TaskModelRules.subtaskSaid(own.size, title)) { backend.moveTasks(own, TaskPlace(parentTaskId = parentId)) }
    }

    override fun moveToWorkspace(ids: List<String>, workspaceId: String) {
        val move = TaskModelRules.toWorkspace(ids, workspaceId, state.value.tasks)
        if (move.isEmpty()) return
        val name = state.value.workspaces.firstOrNull { it.id == workspaceId }?.name.orEmpty()
        change(TaskModelRules.workspaceSaid(move.size, name)) { backend.moveTasksToWorkspace(move, workspaceId) }
    }

    override fun bulk(ids: List<String>, action: TaskBulkAction, label: String) {
        if (ids.isEmpty()) return
        // Shown at once; the refresh brings the server's answer.
        if (action == TaskBulkAction.COMPLETE || action == TaskBulkAction.REOPEN) {
            val done = action == TaskBulkAction.COMPLETE
            state.update { s -> s.copy(tasks = s.tasks.map { if (it.id in ids) it.copy(done = done) else it }) }
        }
        val on = shown()
        // Across workspaces (bulk_tasks_across): each task by its own workspace's rights; what was skipped is said.
        scope.launch {
            try {
                val across = withContext(io) { backend.bulkTasksAcross(ids, action) }
                if (across == null) {
                    val r = withContext(io) { backend.bulkTasks(ids, action) }
                    say("$label · ${ids.size} task${if (ids.size == 1) "" else "s"}" + TaskModelRules.tail(r), r.undo, on) { backend.bulkTasks(ids, action).undo }
                } else {
                    val skips = TasksAcross.skips(across)
                    val changed = ids.size - across.skipped.size
                    if (changed > 0) say(BulkText.done(label, changed, skips, null) + TaskModelRules.tail(across.result), across.result.undo, on) {
                        backend.bulkTasksAcross(ids, action)?.result?.undo
                    }
                    else say(BulkText.skipped(skips, null), null, null, null)
                }
            } catch (e: BackendError) {
                fail(e)
            }
            refreshTasks()
        }
    }

    override fun trash(ids: List<String>) {
        if (ids.isEmpty()) return
        state.update { s -> s.copy(tasks = s.tasks.filter { it.id !in ids && it.parentId !in ids }) }
        change(TaskModelRules.trashed(ids.size)) { backend.trashTasks(ids) }
    }

    override fun makeChecklistItem(id: String) {
        val done = state.value.tasks.firstOrNull { it.id == id }?.done == true
        withLine(id) { it.taskToChecklistItem(id, done) }
        refreshTasks()
    }

    override fun addSubtask(parentId: String) {
        withLine(parentId) { it.addSubtask(parentId) }
        refreshTasks()
    }

    override fun pick(id: String, page: String) = set { TaskModelRules.toggle(it, id, page) }

    override fun pickRange(order: List<String>, id: String, page: String) = set { TaskModelRules.range(it, order, id, page) }
    override fun pickAll(ids: List<String>, page: String) = set { it.copy(pickPage = page, picked = ids) }

    override fun clearPicks() = set { it.copy(pickPage = null, picked = emptyList(), sticky = false) }

    override fun startSelectMode(page: String) = set { it.copy(pickPage = page, picked = if (it.pickPage == page) it.picked else emptyList(), sticky = true) }

    override fun afterAction() = set { if (it.sticky) it.copy(picked = emptyList()) else it.copy(pickPage = null, picked = emptyList()) }
}
