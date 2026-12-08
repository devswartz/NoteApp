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
import com.notivelo.app.ui.tasks.PickerDialog
import com.notivelo.app.ui.tasks.UNDO_WINDOW_MS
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

/** The line's ⋯ menu: Cut, Copy, Copy link, Select, Break free, Promote, Make checklist item, Delete (the web's TaskRef menu). */
@Composable
fun TaskLineMenuItems(task: Task, env: PageEnv, actions: ShellActions, close: () -> Unit) {
    val tm = actions.taskModel
    val on = env.taskModel
    val editable = !task.locked
    val sub = task.parentId != null
    val page = env.pageId
    fun run(f: () -> Unit) {
        close()
        f()
    }
    if (on) {
        if (editable) MenuRow("Cut", false, icon = Ic.scissors) { run { tm.clip(TaskClipOp.CUT, listOf(task.id), page) } }
        MenuRow("Copy", false, icon = Ic.copy) { run { tm.clip(TaskClipOp.COPY, listOf(task.id), page) } }
        MenuRow("Copy link", false, icon = Ic.link2) { run { tm.clip(TaskClipOp.LINK, listOf(task.id), page) } }
    }
    if (page != null) MenuRow("Select", false, icon = Ic.squareCheckBig) { run { tm.pick(task.id, page) } }
    if (on && editable) MenuRow("Break free from page", false, icon = Ic.link2Off) { run { tm.detach(listOf(task.id)) } }
    if (on && editable && sub) MenuRow("Promote to a task", false, icon = Ic.arrowUpLeft) { run { tm.promote(listOf(task.id)) } }
    if (editable && sub) MenuRow("Make checklist item", false, icon = Ic.listChecks) { run { tm.makeChecklistItem(task.id) } }
    if (editable) {
        MenuRow("Delete", false, danger = true, icon = Ic.trash) {
            run { if (on) tm.trash(listOf(task.id)) else actions.deleteTask(task.id) }
        }
    }
}

/**
 * Over a note: the bar while task lines are picked (Complete · Move… · Break free · Cut · Copy · Delete, `NoteBulkBar.tsx`), else the
 * Undo toast of the last task change.
 */
@Composable
fun NoteTaskLayer(state: AppState, actions: ShellActions, pageId: String, phone: Boolean, modifier: Modifier = Modifier) {
    val ids = state.taskModel.picks(pageId)
    val undo = state.undoLabel
    Box(modifier.padding(start = 10.dp, end = 10.dp, bottom = 12.dp)) {
        if (ids.isNotEmpty() || state.taskModel.selectMode(pageId)) NoteBulkBar(state, actions, pageId, ids, phone)
        else if (undo != null) UndoToast(undo, actions)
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

@Composable
private fun NoteBulkBar(state: AppState, actions: ShellActions, pageId: String, ids: List<String>, phone: Boolean) {
    val p = pal()
    val tm = actions.taskModel
    val on = state.taskModel.supported
    var moving by remember { mutableStateOf(false) }
    val list = state.tasks.filter { it.id in ids }
    val allDone = list.isNotEmpty() && list.all { it.done }
    val all = state.tasks.filter { it.pageId == pageId && !it.locked }.map { it.id }
    val shape = RoundedCornerShape(14.dp)
    Row(
        Modifier.testTag("note-bulk-bar").widthIn(max = 640.dp)
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape).border(1.dp, p.border, shape)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp).height(48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        val sticky = state.taskModel.selectMode(pageId)
        if (ids.isEmpty()) {
            // The Task menu's "Select tasks" with nothing picked yet: a hint, Select all, Done.
            WText(if (phone) "Tap tasks to select" else "Click tasks to select them", 13.5f, p.textMuted, Modifier.padding(horizontal = 8.dp), weight = 500, lineHeight = 1f)
            BarButton(Ic.checkCheck, "Select all", false) { tm.pickAll(all, pageId) }
            DoneButton { tm.clearPicks() }
            return@Row
        }
        WText("${ids.size} selected", 13.5f, p.text, Modifier.padding(horizontal = 8.dp), weight = 600, lineHeight = 1f)
        if (all.size > ids.size) BarButton(Ic.squareCheckBig, "All", phone) { tm.pickAll(all, pageId) }
        BarButton(if (allDone) Ic.rotateCcw else Ic.circleCheck, if (allDone) "Reopen" else "Complete", phone) {
            if (on) tm.bulk(ids, if (allDone) TaskBulkAction.REOPEN else TaskBulkAction.COMPLETE, if (allDone) "Reopened" else "Completed")
            else for (t in list) if (t.done == allDone) actions.toggleTask(t.id)
            tm.afterAction()
        }
        if (on) {
            BarButton(Ic.folderInput, "Move…", phone) { moving = true }
            BarButton(Ic.link2Off, "Break free", phone) {
                tm.detach(ids)
                tm.afterAction()
            }
            BarButton(Ic.scissors, "Cut", phone) {
                tm.clip(TaskClipOp.CUT, ids, pageId)
                tm.afterAction()
            }
            BarButton(Ic.copy, "Copy", phone) {
                tm.clip(TaskClipOp.COPY, ids, pageId)
                tm.afterAction()
            }
        }
        BarButton(Ic.trash, "Delete", phone, danger = true) {
            if (on) tm.trash(ids) else ids.forEach { actions.deleteTask(it) }
            tm.afterAction()
        }
        if (sticky) DoneButton { tm.clearPicks() } else BarButton(Ic.x, "Done", phone) { tm.clearPicks() }
    }
    if (moving) {
        TaskMovePicker(state, pageId) { page ->
            moving = false
            if (page != null) {
                tm.moveToPage(ids, page)
                tm.afterAction()
            }
        }
    }
}

/** The bar's primary "Done" while the Task menu's selection mode is on (ends it, as Esc does). */
@Composable
private fun DoneButton(onClick: () -> Unit) {
    val p = pal()
    Box(
        Modifier.padding(start = 4.dp).height(30.dp).background(p.accent, RoundedCornerShape(8.dp)).tappable(onClick).padding(horizontal = 12.dp).testTag("bulk-Done"),
        contentAlignment = Alignment.Center,
    ) { WText("Done", 13f, androidx.compose.ui.graphics.Color.White, weight = 600, lineHeight = 1f) }
}

/** A bar button: icon and label (phones: icon only), `.btn-ghost`. */
@Composable
internal fun BarButton(icon: Int, label: String, iconOnly: Boolean, danger: Boolean = false, onClick: () -> Unit) {
    val p = pal()
    val color = if (danger) p.danger else p.text2
    Row(
        Modifier.height(34.dp).tappable(onClick).padding(horizontal = 8.dp).testTag("bulk-$label"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        LIcon(icon, 15.dp, color)
        if (!iconOnly) WText(label, 13f, color, weight = 500, lineHeight = 1f)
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
