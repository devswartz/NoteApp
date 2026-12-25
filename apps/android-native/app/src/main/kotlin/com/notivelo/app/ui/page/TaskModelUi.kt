package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.isShiftPressed
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.input.pointer.changedToDownIgnoreConsumed
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable
import com.notivelo.app.ui.tasks.AssigneeMenuRows
import com.notivelo.app.ui.tasks.DueMenuRows
import com.notivelo.app.ui.tasks.DuePicker
import com.notivelo.app.ui.tasks.PickerDialog
import com.notivelo.app.ui.tasks.PriorityMenuRows
import com.notivelo.app.ui.tasks.TaskBarOps
import com.notivelo.app.ui.tasks.UNDO_WINDOW_MS
import com.notivelo.app.ui.tasks.reportsSelectLayer
import com.notivelo.app.ui.tasks.selectBarInsets
import com.notivelo.core.Task
import com.notivelo.core.TaskBulkAction
import com.notivelo.core.TaskClipOp
import kotlinx.coroutines.delay

// The task model in a note (Apple's TaskModel.swift; the web's TaskRef.tsx line menu and NoteBulkBar.tsx).

/**
 * Which task line a press on a still box started on: the line marks itself on the way down (the initial pass, before the box's own
 * tap and long-press handling), the box reads it once. A long-press on a task line then starts the note's selection instead of
 * picking the box; while lines are picked, a tap on one picks or unpicks it.
 */
object TaskLinePress {
    private var id: String? = null

    /** The press was made with Shift held (a hardware keyboard): select mode picks a range. */
    var shift = false
        private set

    /** Where each drawn task line is on screen (root px), for the page order of a Shift+click range. */
    private val places = HashMap<String, Offset>()

    fun take(): String? = id.also { id = null }

    /** The task lines of [ids] in the order they are drawn: top to bottom, then left to right (boxes side by side). */
    fun order(ids: Collection<String>): List<String> =
        ids.mapNotNull { i -> places[i]?.let { i to it } }.sortedWith(compareBy({ it.second.y }, { it.second.x })).map { it.first }

    fun Modifier.marksTaskLine(taskId: String): Modifier = pointerInput(taskId) {
        awaitPointerEventScope {
            while (true) {
                val e = awaitPointerEvent(PointerEventPass.Initial)
                if (e.changes.any { it.changedToDownIgnoreConsumed() }) {
                    id = taskId
                    shift = runCatching { e.keyboardModifiers.isShiftPressed }.getOrDefault(false)
                }
            }
        }
    }.onGloballyPositioned { places[taskId] = it.positionInRoot() }
}

/** The app state for a task line's ⋯ menu (Assign's people, Move's pages); the page provides it (PageScreen.kt). */
val LocalTaskMenuState = compositionLocalOf<AppState?> { null }

/**
 * The line's ⋯ menu: the Tasks tab's select bar actions on this task, in its order (Complete or Reopen, Due, Assign, Priority, Move…,
 * Cut, Copy, Copy link, Break free, Delete; TaskSelectBar.kt `TaskBarOps`), after Open, plus the line's own Select, Promote and Make
 * checklist item (the web's TaskRef menu). Due, Assign and Priority open their rows in place; Pick a date… and Move… their dialogs.
 */
@Composable
fun TaskLineMenu(task: Task, env: PageEnv, actions: ShellActions, expanded: Boolean, close: () -> Unit) {
    val tm = actions.taskModel
    val on = env.taskModel
    val editable = !task.locked
    val sub = task.parentId != null
    val page = env.pageId
    val ops = TaskBarOps(actions, on, listOf(task.id), page)
    var rows by remember(task.id) { mutableStateOf<String?>(null) } // "due", "assign", "priority": their rows in the menu
    var dialog by remember(task.id) { mutableStateOf<String?>(null) } // "date", "move", "tags"
    fun shut() {
        rows = null
        close()
    }
    fun run(f: () -> Unit) {
        shut()
        f()
    }
    com.notivelo.app.ui.tablet.Menu(expanded, { shut() }) {
        val state = LocalTaskMenuState.current
        when (rows) {
            "due" -> DueMenuRows(task.dueDate, env.today, { d -> run { ops.due(d) } }, { shut(); dialog = "date" })
            "assign" -> {
                if (state != null) AssigneeMenuRows(state, task.assigneeId, task.workspaceId) { who -> run { ops.assign(who) } }
            }
            "priority" -> PriorityMenuRows(task.priority.toInt()) { n -> run { ops.priority(n) } }
            else -> {
                MenuRow("Open", false, icon = Ic.maximize2) { run { actions.openTask(task.id) } }
                if (editable) {
                    MenuRow(if (task.done) "Reopen" else "Complete", false, icon = if (task.done) Ic.rotateCcw else Ic.circleCheck) { run { ops.complete(task.done) } }
                    MenuRow("Due", false, icon = Ic.calendarDays, hint = "›") { rows = "due" }
                    if (state != null) MenuRow("Assign", false, icon = Ic.userRound, hint = "›") { rows = "assign" }
                    MenuRow("Priority", false, icon = Ic.flag, hint = "›") { rows = "priority" }
                    // Tags…: the tag picker (docs/design/task-tag-picker.md), also the way in for a line with no tags yet.
                    if (state != null) MenuRow("Tags…", false, icon = Ic.tag) { shut(); dialog = "tags" }
                    if (on && state != null) MenuRow("Move…", false, icon = Ic.folderInput) { shut(); dialog = "move" }
                }
                if (on) {
                    if (editable) MenuRow("Cut", false, icon = Ic.scissors) { run { ops.clip(TaskClipOp.CUT) } }
                    MenuRow("Copy", false, icon = Ic.copy) { run { ops.clip(TaskClipOp.COPY) } }
                    MenuRow("Copy link", false, icon = Ic.link2) { run { ops.clip(TaskClipOp.LINK) } }
                }
                if (page != null) MenuRow("Select", false, icon = Ic.squareCheckBig) { run { tm.pick(task.id, page) } }
                if (on && editable) MenuRow("Break free from page", false, icon = Ic.link2Off) { run { ops.detach() } }
                if (on && editable && sub) MenuRow("Promote to a task", false, icon = Ic.arrowUpLeft) { run { tm.promote(listOf(task.id)) } }
                if (editable && sub) MenuRow("Make checklist item", false, icon = Ic.listChecks) { run { tm.makeChecklistItem(task.id) } }
                if (editable) {
                    MenuRow("Delete", false, danger = true, icon = Ic.trash) {
                        run { if (on) ops.trash() else actions.deleteTask(task.id) }
                    }
                }
            }
        }
    }
    when (dialog) {
        "date" -> DuePicker(task.dueDate, env.today, { d -> dialog = null; ops.due(d) }, { dialog = null })
        "move" -> {
            val state = LocalTaskMenuState.current
            if (state != null) TaskMovePicker(state, page) { to -> dialog = null; if (to != null) ops.move(to) }
        }
        "tags" -> {
            val state = LocalTaskMenuState.current
            if (state != null) {
                // The newest copy of the task: the picker stays open while tags are ticked.
                val now = state.tasks.firstOrNull { it.id == task.id } ?: task
                com.notivelo.app.ui.tasks.TagPicker(
                    state, now.tagIds,
                    { ids -> actions.updateTask(task.id, com.notivelo.core.TaskChanges(tagIds = ids)) },
                    { dialog = null },
                    { name -> actions.createTag(task.id, name) },
                    task.workspaceId,
                )
            }
        }
    }
}

/**
 * Over a note: the bar while task lines are picked (Complete · Move… · Break free · Cut · Copy · Delete, `NoteBulkBar.tsx`), and the
 * Undo toast of the last task change, above the bar (never over its Done).
 */
@Composable
fun NoteTaskLayer(state: AppState, actions: ShellActions, pageId: String, phone: Boolean, modifier: Modifier = Modifier) {
    val ids = state.taskModel.picks(pageId)
    val undo = state.undoLabel
    // The same bar, at the same place, as the Tasks screen's selection (ui/tasks/TaskSelectBar.kt, BulkBar.kt `BulkLayer`).
    val bar = com.notivelo.app.ui.tasks.SelectBarRules.barShown(ids.size, state.taskModel.selectMode(pageId))
    Column(modifier.selectBarInsets(phone).reportsSelectLayer(), horizontalAlignment = Alignment.CenterHorizontally) {
        if (undo != null) {
            Box(Modifier.padding(bottom = com.notivelo.app.ui.tasks.SelectBarRules.toastGap(bar).dp)) { UndoToast(undo, actions) }
        }
        if (bar) {
            val tm = actions.taskModel
            val all = state.tasks.filter { it.pageId == pageId && !it.locked }.map { it.id }
            com.notivelo.app.ui.tasks.TaskSelectBar(
                state, actions, ids, all, state.taskModel.selectMode(pageId), phone, pageId,
                onPickAll = { tm.pickAll(all, pageId) }, onAfter = { tm.afterAction() }, onEnd = { tm.clearPicks() }, tag = "note-bulk-bar",
            )
        }
    }
}

/** "Completed · 3 tasks  Undo" (the task list's toast, `.toast`), gone after [UNDO_WINDOW_MS]. */
@Composable
fun UndoToast(label: String, actions: ShellActions) {
    val p = pal()
    LaunchedEffect(label) {
        delay(UNDO_WINDOW_MS)
        actions.clearUndo()
    }
    val shape = RoundedCornerShape(10.dp)
    Row(
        Modifier.shadow(12.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgInverse, shape).padding(start = 14.dp, end = 4.dp).height(40.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        WText(label, 13.5f, p.textInverse, lineHeight = 1.3f)
        Box(Modifier.height(32.dp).tappable { actions.undoBulk() }.padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
            WText("Undo", 13.5f, p.accentInverse, weight = 600, lineHeight = 1f)
        }
        Box(Modifier.size(32.dp).tappable { actions.clearUndo() }, contentAlignment = Alignment.Center) { LIcon(Ic.x, 14.dp, p.textInverse) }
    }
}

/** "Move to page": the pages of every workspace, newest first, with a search; picking one moves the tasks to its end. */
@Composable
fun TaskMovePicker(state: AppState, exclude: String?, done: (String?) -> Unit) {
    val p = pal()
    var query by remember { mutableStateOf("") }
    val trees = state.workspaceTrees.map { it.tree }.ifEmpty { listOfNotNull(state.tree) }
    val choices = remember(trees, exclude) {
        trees.flatMap { t ->
            val sections = t.sections.associateBy { it.id }
            t.pages.filter { !it.locked && it.id != exclude }.map { pg -> Triple(pg.id, pg.title.ifEmpty { "Untitled" }, sections[pg.sectionId]?.name.orEmpty()) to pg.updatedAt }
        }.sortedByDescending { it.second }.map { it.first }
    }
    val q = query.trim().lowercase()
    val shown = if (q.isEmpty()) choices else choices.filter { it.second.lowercase().contains(q) || it.third.lowercase().contains(q) }
    PickerDialog("Move to page", { done(null) }) {
        val shape = RoundedCornerShape(8.dp)
        Box(
            Modifier.padding(horizontal = 16.dp, vertical = 4.dp).fillMaxWidth().height(34.dp).background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(horizontal = 10.dp),
            contentAlignment = Alignment.CenterStart,
        ) {
            if (query.isEmpty()) WText("Search pages", 14f, p.textPlaceholder, lineHeight = 1.2f)
            BasicTextField(
                value = query,
                onValueChange = { query = it },
                singleLine = true,
                textStyle = WebType.style(14f, 400, 1.2f).copy(color = p.text),
                cursorBrush = SolidColor(p.accent),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        for ((id, title, crumb) in shown.take(200)) {
            Column(Modifier.fillMaxWidth().tappable { done(id) }.padding(horizontal = 16.dp, vertical = 8.dp)) {
                WText(title, 14f, p.text, lineHeight = 1.3f)
                if (crumb.isNotEmpty()) WText(crumb, 12f, p.textMuted, lineHeight = 1.3f)
            }
        }
        if (shown.isEmpty()) WText("No pages", 13.5f, p.textMuted, Modifier.padding(16.dp), lineHeight = 1.3f)
    }
}
