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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskModelRules
import com.notivelo.app.data.asUser
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable
import com.notivelo.core.TaskBulkAction
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskClipOp

/**
 * The select bar (the web's NoteBulkBar.tsx and tasks BulkBar.tsx): one component for a note's picked task lines (the page's Task menu ›
 * Select tasks, a long-press, the line menu's Select) and the Tasks screen's picked rows (⋯ › Select tasks, a long-press).
 *
 * In selection mode ([sticky]) with nothing picked: "Tap tasks to select" (tablets: "Click tasks to select them"), Select all, Done. With
 * picks: "N selected", All (in the mode, while not everything is picked), Complete / Reopen, Due, Assign, Priority (tablets; phones: in
 * More), Move…, Cut, Copy (tablets; phones: in More), More (Copy link, Break free from page; phones also Priority, Cut, Copy, Delete),
 * Delete (tablets), and Done (the mode) or ✕. Every action is one write with one Undo; [onAfter] then lets the picks go (the mode stays).
 *
 * [pageId]: the page the lines are on (null on the Tasks screen): the clipboard's source and the page Move leaves out.
 */
@Composable
fun TaskSelectBar(
    state: AppState,
    actions: ShellActions,
    ids: List<String>,
    all: List<String>,
    sticky: Boolean,
    phone: Boolean,
    pageId: String?,
    onPickAll: () -> Unit,
    onAfter: () -> Unit,
    onEnd: () -> Unit,
    modifier: Modifier = Modifier,
    tag: String = "task-select-bar",
) {
    val p = pal()
    val on = state.taskModel.supported
    val ops = TaskBarOps(actions, on, ids, pageId)
    val today = LocalToday.current
    var open by remember { mutableStateOf<String?>(null) }
    val close = { open = null }
    val list = state.tasks.filter { it.id in ids }
    val allDone = list.isNotEmpty() && list.all { it.done }
    val shape = RoundedCornerShape(14.dp)
    fun run(f: () -> Unit) {
        open = null
        f()
        onAfter()
    }
    Row(
        modifier.testTag(tag).widthIn(max = 680.dp)
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, shape).border(1.dp, p.border, shape)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 8.dp).height(48.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        if (ids.isEmpty()) {
            WText(if (phone) "Tap tasks to select" else "Click tasks to select them", 13.5f, p.textMuted, Modifier.padding(horizontal = 8.dp), weight = 500, lineHeight = 1f)
            SelectBarButton(Ic.checkCheck, "Select all", false, onClick = onPickAll)
            SelectDoneButton(onEnd)
            return@Row
        }
        WText("${ids.size} selected", 13.5f, p.text, Modifier.padding(horizontal = 8.dp), weight = 600, lineHeight = 1f)
        if (sticky && all.size > ids.size) SelectBarButton(Ic.squareCheckBig, "All", false, onClick = onPickAll)
        SelectBarButton(if (allDone) Ic.rotateCcw else Ic.circleCheck, if (allDone) "Reopen" else "Complete", phone) { run { ops.complete(allDone) } }
        Box {
            SelectBarButton(Ic.calendarDays, "Due", phone) { open = "due" }
            Menu(open == "due", close) {
                DueMenuRows(null, today, { d -> run { ops.due(d) } }, { open = "date" })
            }
        }
        Box {
            SelectBarButton(Ic.userRound, "Assign", phone) { open = "assign" }
            Menu(open == "assign", close) {
                val ws = list.map { it.workspaceId }.distinct().singleOrNull()
                val assign = { who: String? -> run { ops.assign(who) } }
                // Tasks of several workspaces: the people of those workspaces; someone not in all of them is shown disabled, "Not in X".
                if (ws != null || state.membersBy.isEmpty()) AssigneeMenuRows(state, null, ws, assign) else BulkAssignRows(state, list, assign)
            }
        }
        if (!phone) {
            Box {
                SelectBarButton(Ic.flag, "Priority", false) { open = "priority" }
                Menu(open == "priority", close) {
                    PriorityMenuRows(null) { n -> run { ops.priority(n) } }
                }
            }
        }
        if (on) SelectBarButton(Ic.folderInput, "Move…", phone) { open = "move" }
        if (on && !phone) {
            SelectBarButton(Ic.scissors, "Cut", false) { run { ops.clip(TaskClipOp.CUT) } }
            SelectBarButton(Ic.copy, "Copy", false) { run { ops.clip(TaskClipOp.COPY) } }
        }
        val more = phone || on
        if (more) {
            Box {
                SelectBarButton(Ic.ellipsis, "More", !phone) { open = "more" }
                Menu(open == "more", close) {
                    if (phone) {
                        PriorityMenuRows(null) { n -> run { ops.priority(n) } }
                        if (on) {
                            MenuRow("Cut", false, icon = Ic.scissors) { run { ops.clip(TaskClipOp.CUT) } }
                            MenuRow("Copy", false, icon = Ic.copy) { run { ops.clip(TaskClipOp.COPY) } }
                        }
                    }
                    if (on) {
                        MenuRow(if (ids.size == 1) "Copy link" else "Copy links", false, icon = Ic.link2) { run { ops.clip(TaskClipOp.LINK) } }
                        if (list.any { it.pageId != null }) MenuRow("Break free from page", false, icon = Ic.link2Off) { run { ops.detach() } }
                        // the web's More: Make subtask of…, Promote (when a picked task is a subtask), then the workspaces the tasks may go to
                        val mine = TaskModelRules.changeable(ids, state.tasks, state.workspaces)
                        if (mine.isNotEmpty()) {
                            MenuRow(stringResource(R.string.taskBulk_makeSubtaskOf), false, icon = Ic.listIndentIncrease) { open = "parent" }
                            if (TaskModelRules.anySubtask(mine, state.tasks)) {
                                MenuRow(stringResource(R.string.taskBulk_promote), false, icon = Ic.listIndentDecrease) { run { ops.promote(mine) } }
                            }
                            val spaces = TaskModelRules.moveWorkspaces(state.workspaces)
                            if (spaces.isNotEmpty()) {
                                com.notivelo.app.ui.pages.MenuDivider()
                                WText(stringResource(R.string.taskBulk_moveToWorkspace), 12f, p.textMuted, Modifier.padding(horizontal = 12.dp, vertical = 4.dp), weight = 600, lineHeight = 1.2f)
                                for (w in spaces) MenuRow(w.name, false, icon = Ic.folderInput) { run { ops.toWorkspace(mine, w.id) } }
                            }
                        }
                    }
                    if (phone) MenuRow("Delete", false, danger = true, icon = Ic.trash) { if (on) run { ops.trash() } else open = "delete" }
                }
            }
        }
        if (!phone) SelectBarButton(Ic.trash, "Delete", false, danger = true) { if (on) run { ops.trash() } else open = "delete" }
        if (sticky) SelectDoneButton(onEnd) else SelectBarButton(Ic.x, "Done", true, onClick = onEnd)
    }
    when (open) {
        "date" -> DuePicker(null, today, { d -> run { ops.due(d) } }, close)
        "move" -> com.notivelo.app.ui.page.TaskMovePicker(state, pageId) { page ->
            if (page != null) run { ops.move(page) } else close()
        }
        "parent" -> {
            val mine = TaskModelRules.changeable(ids, state.tasks, state.workspaces)
            TaskParentPicker(remember(state.tasks, mine) { TaskModelRules.parents(state.tasks, mine, state.workspaces) }) { parent ->
                if (parent != null) run { ops.subtaskOf(mine, parent.id) } else close()
            }
        }
        "delete" -> PickerDialog("Delete ${BulkUndo.label("", ids.size).removePrefix(" · ")}?", close) {
            Column(Modifier.padding(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                WText("Their subtasks are deleted too. This cannot be undone here.", 14f, p.text2, lineHeight = 1.4f, maxLines = 3)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Spacer(Modifier.weight(1f))
                    PickerButton("Cancel", false, onClick = close)
                    PickerButton("Delete", true) { run { ids.forEach { actions.deleteTask(it) } } }
                }
            }
        }
    }
}

/**
 * The select bar's actions on [ids], each one write with one Undo; a note's task line menu (ui/page/TaskModelUi.kt `TaskLineMenu`) runs
 * the same ones on its task. [on]: the server has the task model; [pageId]: the page the tasks are picked on (the clipboard's source).
 */
class TaskBarOps(private val actions: ShellActions, private val on: Boolean, val ids: List<String>, private val pageId: String?) {
    fun complete(allDone: Boolean) {
        val label = if (allDone) "Reopened" else "Completed"
        if (on) actions.taskModel.bulk(ids, if (allDone) TaskBulkAction.REOPEN else TaskBulkAction.COMPLETE, label)
        else actions.bulkUpdateIds(ids, TaskChanges(done = !allDone), label)
    }

    fun due(d: java.time.LocalDate?) =
        actions.bulkUpdateIds(ids, if (d == null) TaskChanges(clearDueDate = true, clearDueTime = true) else TaskChanges(dueDate = d.toString()), "Rescheduled")

    fun assign(who: String?) = actions.bulkUpdateIds(ids, if (who == null) TaskChanges(clearAssignee = true) else TaskChanges(assigneeId = who), "Reassigned")

    fun priority(n: Int) = actions.bulkUpdateIds(ids, TaskChanges(priority = n.toUByte()), "Priority set")

    fun move(page: String) = actions.taskModel.moveToPage(ids, page)

    fun clip(op: TaskClipOp) {
        actions.taskModel.clip(op, ids, pageId)
    }

    fun detach() = actions.taskModel.detach(ids)

    /** The More menu's three (the web's BulkActions): on [mine], the picked tasks the user may change. */
    fun subtaskOf(mine: List<String>, parentId: String) = actions.taskModel.makeSubtasksOf(mine, parentId)

    fun promote(mine: List<String>) = actions.taskModel.promote(mine)

    fun toWorkspace(mine: List<String>, workspaceId: String) = actions.taskModel.moveToWorkspace(mine, workspaceId)

    fun trash() = actions.taskModel.trash(ids)
}

/** The bar's primary "Done" in selection mode (ends it, as Esc and back do). */
@Composable
internal fun SelectDoneButton(onClick: () -> Unit) {
    val p = pal()
    Box(
        Modifier.padding(start = 4.dp).height(30.dp).background(p.accent, RoundedCornerShape(8.dp)).tappable(onClick).padding(horizontal = 12.dp).testTag("bulk-Done"),
        contentAlignment = Alignment.Center,
    ) { WText("Done", 13f, Color.White, weight = 600, lineHeight = 1f) }
}

/** A bar button (`.btn-ghost.btn-sm`): icon and label, or the icon alone ([iconOnly]); 44 dp wide at least, the bar's height. */
@Composable
internal fun SelectBarButton(icon: Int, label: String, iconOnly: Boolean, danger: Boolean = false, onClick: () -> Unit) {
    val p = pal()
    val color = if (danger) p.danger else p.text2
    Row(
        Modifier.height(44.dp).widthIn(min = 40.dp).tappable(onClick).padding(horizontal = 8.dp).testTag("bulk-$label"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp, Alignment.CenterHorizontally),
    ) {
        LIcon(icon, 15.dp, color)
        if (!iconOnly) WText(label, 13f, color, weight = 500, lineHeight = 1f)
    }
}

/** Bulk Assign across workspaces (§4): everyone of the picked tasks' workspaces; a person missing from one of them is disabled. */
@Composable
internal fun BulkAssignRows(state: AppState, tasks: List<com.notivelo.core.Task>, onPick: (String?) -> Unit) {
    val p = pal()
    val choices = remember(tasks, state.membersBy, state.workspaces) { com.notivelo.app.data.TasksAcross.assignChoices(tasks, state.membersBy, state.workspaces) }
    for (c in choices) {
        val user = state.membersBy.values.flatten().firstOrNull { it.id == c.id }
        androidx.compose.material3.DropdownMenuItem(
            text = { WText(c.name + if (c.id == state.user?.id) " (you)" else "", 14f, if (c.notIn != null) p.textMuted else p.text) },
            onClick = { if (c.notIn == null) onPick(c.id) },
            enabled = c.notIn == null,
            leadingIcon = { if (user != null) com.notivelo.app.ui.Avatar(user.asUser(), 18.dp) else LIcon(Ic.userRound, 15.dp, p.textMuted) },
            trailingIcon = c.notIn?.let { ws -> { WText(androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.tasks_bulk_notMember, ws), 12f, p.textMuted, lineHeight = 1f) } },
        )
    }
    MenuRow("Unassigned", false, leading = { LIcon(Ic.userRound, 15.dp, p.textMuted) }) { onPick(null) }
}
