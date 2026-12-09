package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import com.notivelo.core.TaskBulkAction
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskClipOp
import kotlinx.coroutines.delay

/** How long the "Completed · 3 tasks  Undo" toast stays (the web's UNDO_WINDOW_MS). */
const val UNDO_WINDOW_MS = 7000L

/** The bulk bar's writes and their one Undo (the web's `bulkUpdate`). */
object BulkUndo {
    /** The change that puts back what [c] changes on [before]. */
    fun reverse(before: Task, c: TaskChanges): TaskChanges {
        val date = c.dueDate != null || c.clearDueDate
        val time = c.dueTime != null || c.clearDueTime
        val who = c.assigneeId != null || c.clearAssignee
        return TaskChanges(
            done = c.done?.let { before.done },
            priority = c.priority?.let { before.priority },
            dueDate = if (date) before.dueDate else null,
            clearDueDate = date && before.dueDate == null,
            dueTime = if (time) before.dueTime else null,
            clearDueTime = time && before.dueTime == null,
            assigneeId = if (who) before.assigneeId else null,
            clearAssignee = who && before.assigneeId == null,
            tagIds = c.tagIds?.let { before.tagIds },
            parentId = if (c.parentId != null || c.clearParent) before.parentId else null,
            clearParent = (c.parentId != null || c.clearParent) && before.parentId == null,
        )
    }

    /** "Completed · 3 tasks". */
    fun label(what: String, n: Int) = "$what · $n task${if (n == 1) "" else "s"}"

    /** The selected ids that are still writable rows. */
    fun selectable(state: AppState): List<String> = state.selection.filter { id -> state.tasks.any { it.id == id && !it.locked } }
}

/**
 * The bulk bar (`BulkBar.tsx`, `.bulk-bar`): "N selected", Complete (Reopen when all are done), Date, Assign, Priority, Delete,
 * clear. A long-press on a row starts a selection; while one is on, taps add or remove rows. After a write, a toast offers
 * Undo for [UNDO_WINDOW_MS]. Leaving the view clears the selection.
 */
@Composable
fun BulkLayer(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier) {
    val p = pal()
    LaunchedEffect(state.tab, state.taskList, state.workspaceId) { if (state.selection.isNotEmpty()) actions.clearSelection() }
    val undo = state.undoLabel
    if (undo != null) LaunchedEffect(undo) {
        delay(UNDO_WINDOW_MS)
        actions.clearUndo()
    }
    val ids = BulkUndo.selectable(state)
    Column(modifier.padding(start = 16.dp, end = 16.dp, bottom = if (phone) 12.dp else 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        if (undo != null && ids.isEmpty()) {
            val shape = RoundedCornerShape(10.dp)
            Row(
                Modifier.shadow(12.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                    .background(p.bgInverse, shape).padding(start = 14.dp, end = 4.dp).height(40.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                WText(undo, 13.5f, p.textInverse, lineHeight = 1.3f)
                Box(Modifier.height(32.dp).tappable { actions.undoBulk() }.padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                    WText("Undo", 13.5f, p.accentInverse, weight = 600, lineHeight = 1f)
                }
                Box(Modifier.size(32.dp).tappable { actions.clearUndo() }, contentAlignment = Alignment.Center) { LIcon(Ic.x, 14.dp, p.textInverse) }
            }
        }
        if (ids.isNotEmpty()) BulkBar(state, actions, ids)
    }
}

@Composable
private fun BulkBar(state: AppState, actions: ShellActions, ids: List<String>) {
    val p = pal()
    val today = LocalToday.current
    var picker by remember { mutableStateOf<String?>(null) }
    val shape = RoundedCornerShape(12.dp)
    val allDone = ids.all { id -> state.tasks.firstOrNull { it.id == id }?.done == true }
    Row(
        Modifier.widthIn(max = 640.dp)
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape).border(1.dp, p.borderStrong, shape)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        WText("${ids.size} selected", 13f, p.text, Modifier.padding(horizontal = 8.dp), weight = 600, lineHeight = 1f)
        // The task model (data/TaskModelOps.kt): Complete and Delete are one request with one Undo (Delete goes to the Trash), and
        // Move…, Break free, Cut and Copy join the bar.
        val tm = actions.taskModel
        val on = state.taskModel.supported
        if (allDone) {
            BarButton(Ic.rotateCw, "Reopen") {
                if (on) { tm.bulk(ids, TaskBulkAction.REOPEN, "Reopened"); actions.clearSelection() } else actions.bulkUpdate(TaskChanges(done = false), "Reopened")
            }
        } else {
            BarButton(Ic.circleCheck, "Complete") {
                if (on) { tm.bulk(ids, TaskBulkAction.COMPLETE, "Completed"); actions.clearSelection() } else actions.bulkUpdate(TaskChanges(done = true), "Completed")
            }
        }
        BarButton(Ic.calendarDays, "Date") { picker = "date" }
        BarButton(Ic.userRound, "Assign") { picker = "assign" }
        BarButton(Ic.flag, "Priority") { picker = "priority" }
        if (on) {
            BarButton(Ic.folderInput, "Move…") { picker = "move" }
            BarButton(Ic.link2Off, "Break free") { tm.detach(ids); actions.clearSelection() }
            BarButton(Ic.scissors, "Cut") { tm.clip(TaskClipOp.CUT, ids, null); actions.clearSelection() }
            BarButton(Ic.copy, "Copy") { tm.clip(TaskClipOp.COPY, ids, null); actions.clearSelection() }
        }
        BarButton(Ic.trash, null, danger = true) { if (on) { tm.trash(ids); actions.clearSelection() } else picker = "delete" }
        Box(Modifier.size(36.dp).tappable { actions.clearSelection() }, contentAlignment = Alignment.Center) { LIcon(Ic.x, 16.dp, p.text2) }
    }
    val close = { picker = null }
    when (picker) {
        "date" -> DuePicker(null, today, { d ->
            close()
            actions.bulkUpdate(if (d == null) TaskChanges(clearDueDate = true, clearDueTime = true) else TaskChanges(dueDate = d.toString()), "Rescheduled")
        }, close)
        "assign" -> AssigneePicker(state, null, { who ->
            close()
            actions.bulkUpdate(if (who == null) TaskChanges(clearAssignee = true) else TaskChanges(assigneeId = who), "Reassigned")
        }, close)
        "move" -> com.notivelo.app.ui.page.TaskMovePicker(state, null) { page ->
            close()
            if (page != null) {
                actions.taskModel.moveToPage(ids, page)
                actions.clearSelection()
            }
        }
                "priority" -> PriorityPicker(4, { n ->
            close()
            actions.bulkUpdate(TaskChanges(priority = n.toUByte()), "Priority set")
        }, close)
        "delete" -> PickerDialog("Delete ${BulkUndo.label("", ids.size).removePrefix(" · ")}?", close) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                WText("Their subtasks are deleted too. This cannot be undone here.", 14f, p.text2, lineHeight = 1.4f, maxLines = 3)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Spacer(Modifier.weight(1f))
                    PickerButton("Cancel", false, onClick = close)
                    PickerButton("Delete", true) {
                        close()
                        actions.bulkDelete()
                    }
                }
            }
        }
    }
}

/** `.btn-ghost.btn-sm` with an icon and a label. */
@Composable
private fun BarButton(icon: Int, label: String?, danger: Boolean = false, onClick: () -> Unit) {
    val p = pal()
    val color = if (danger) p.danger else p.text
    Row(
        Modifier.height(36.dp).background(Color.Transparent, RoundedCornerShape(6.dp)).tappable(onClick).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(icon, 15.dp, color)
        if (label != null) WText(label, 13f, color, weight = 500, lineHeight = 1f)
    }
}
