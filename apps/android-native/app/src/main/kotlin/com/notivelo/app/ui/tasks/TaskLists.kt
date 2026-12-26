package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TaskModelRules
import com.notivelo.app.look.LIcon
import com.notivelo.core.Task
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.WebType
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalToday
import com.notivelo.app.ui.SecondaryButton
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable

/** A row being dragged by its handle: its group and the finger's height (root px). */
private data class RowDrag(val id: String, val group: Int, val y: Float)

/**
 * Groups of rows: heading (none for an ungrouped list), rows, "Add task" (with the group's day) where it applies. With [order] each row
 * has a drag handle at its left (ManualOrder.kt): a drop, Move up / down or Alt+Up / Down moves it within its group. Groups of a workspace
 * ("Workspace & page") stand under its name, which folds them.
 */
@Composable
fun TaskBlocks(blocks: List<TaskBlock>, state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier, order: TaskOrder? = null, addable: Boolean = true) {
    val today = LocalToday.current
    // Task model (§2): an undated subtask whose parent is listed shows only under its parent ("▸ N subtasks", folded); a dated one
    // keeps its own row in its date group, with "↳ Parent".
    val fold = state.taskModel.supported
    val shown = remember(blocks) { blocks.flatMap { b -> b.tasks.map { it.id } }.toSet() }
    val openSubs = TaskSubs.open // kept outside the list: Tab opens the parent a task went under (TaskKeys.kt)
    val groupRows = blocks.map { g -> if (fold) TaskModelRules.visible(g.tasks, shown) else g.tasks }
    // Manual order: where each row and group is (root px), the row being dragged.
    val bounds = remember { HashMap<String, Rect>() }
    val groupAt = remember { HashMap<Int, LayoutCoordinates>() }
    var drag by remember { mutableStateOf<RowDrag?>(null) }
    val ids = groupRows.map { r -> r.map { it.id } }
    fun commit(gi: Int, next: List<String>) {
        val o = order ?: return
        o.save(ManualOrder.merged(ids.flatMapIndexed { i, r -> if (i == gi) next else r }, o.order))
    }
    fun step(id: String, by: Int): Boolean {
        val gi = ids.indexOfFirst { id in it }
        if (gi < 0) return false
        val next = ManualOrder.step(ids[gi], id, by) ?: return true
        commit(gi, next)
        return true
    }
    fun others(d: RowDrag): List<String> = ids.getOrNull(d.group).orEmpty().filter { it != d.id && bounds[it] != null }
    fun gapOf(d: RowDrag): Int = ManualOrder.gap(others(d).map { bounds.getValue(it).let { r -> r.top..r.bottom } }, d.y)
    val stepNow by androidx.compose.runtime.rememberUpdatedState(::step)
    if (order != null) {
        androidx.compose.runtime.DisposableEffect(Unit) {
            TaskOrderKeys.move = { id, by -> stepNow(id, by) }
            onDispose { TaskOrderKeys.move = null }
        }
    }
    val accent = pal().accent
    val ringFill = pal().bg
    val canAdd = addable && canAddTasks(state)
    var foldedWorkspaces by rememberSaveable { mutableStateOf(listOf<String>()) }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(22.dp)) {
        for ((gi, g) in blocks.withIndex()) {
            val rows = groupRows[gi]
            if (rows.isEmpty() && !(g.canAdd && canAdd)) continue
            val ws = g.workspaceId.takeIf { g.workspace != null }
            val wsHead = ws != null && blocks.getOrNull(gi - 1)?.workspaceId != ws
            val folded = ws != null && ws in foldedWorkspaces
            if (folded && !wsHead) continue
            Column(
                Modifier
                    .onGloballyPositioned { groupAt[gi] = it }
                    .drawWithContent {
                        drawContent()
                        // The indicator: one accent line (2 dp) with a small ring at its start, in the gap the finger picks.
                        val d = drag ?: return@drawWithContent
                        if (d.group != gi) return@drawWithContent
                        val col = groupAt[gi]?.takeIf { it.isAttached } ?: return@drawWithContent
                        val rest = others(d)
                        if (rest.isEmpty()) return@drawWithContent
                        val gap = gapOf(d)
                        val yRoot = if (gap < rest.size) bounds.getValue(rest[gap]).top else bounds.getValue(rest.last()).bottom
                        val y = yRoot - col.positionInRoot().y
                        val r = 3.5.dp.toPx()
                        val sw = 2.dp.toPx()
                        drawLine(accent, Offset(r * 2, y), Offset(size.width, y), sw)
                        drawCircle(ringFill, r, Offset(r, y))
                        drawCircle(accent, r, Offset(r, y), style = androidx.compose.ui.graphics.drawscope.Stroke(sw))
                    },
            ) {
                if (ws != null && wsHead) {
                    val n = blocks.indices.sumOf { if (blocks[it].workspaceId == ws) groupRows[it].size else 0 }
                    WorkspaceHeading(g.workspace.orEmpty(), n, !folded) { foldedWorkspaces = if (folded) foldedWorkspaces - ws else foldedWorkspaces + ws }
                }
                if (folded) return@Column
                if (g.title.isNotEmpty()) GroupHeading(g.title, rows.size, g.overdue)
                for ((ri, t) in rows.withIndex()) {
                    if (order == null) {
                        TaskRow(t, state, actions, phone, today)
                    } else {
                        val dragging = drag?.id == t.id
                        Row(Modifier.onGloballyPositioned { bounds[t.id] = it.boundsInRoot() }.alpha(if (dragging) 0.5f else 1f)) {
                            // Selecting: the handle's room stays (an empty 22 dp column), so rows don't shift when the mode starts or ends.
                            if (state.taskSelectMode || state.selection.isNotEmpty()) Spacer(Modifier.size(22.dp, 44.dp)) else OrderHandle(
                                t.id, dragging, canUp = ri > 0, canDown = ri < rows.lastIndex,
                                onStep = { by -> step(t.id, by) },
                                onStart = { drag = RowDrag(t.id, gi, bounds[t.id]?.center?.y ?: 0f) },
                                onMove = { y -> drag = drag?.copy(y = y) },
                                onEnd = {
                                    val d = drag
                                    drag = null
                                    if (d != null) ManualOrder.moveTo(ids[d.group], d.id, gapOf(d))?.let { commit(d.group, it) }
                                },
                                onCancel = { drag = null },
                            )
                            Box(Modifier.weight(1f)) { TaskRow(t, state, actions, phone, today) }
                        }
                    }
                    if (!fold) continue
                    val parent = t.parentId?.let { pid -> state.tasks.firstOrNull { it.id == pid } }
                    val shift = if (order != null) 22.dp else 0.dp // under the row's text, past the handle
                    if (parent != null) Box(Modifier.padding(start = shift)) { ParentLink(parent) { actions.openTask(parent.id) } }
                    val subs = TaskModelRules.subtasksUnder(state.tasks, t.id)
                    if (subs.isNotEmpty()) {
                        val open = t.id in openSubs
                        Box(Modifier.padding(start = shift)) { SubtaskFold(subs.size, open) { TaskSubs.open = if (open) TaskSubs.open - t.id else TaskSubs.open + t.id } }
                        if (open) for (sub in subs) Box(Modifier.padding(start = 28.dp + shift)) { TaskRow(sub, state, actions, phone, today) }
                    }
                }
                if (g.canAdd && canAdd) AddTaskRow(Modifier.padding(top = 2.dp)) {
                    actions.newTaskIn(com.notivelo.app.data.QuickAddState(dueDate = g.date, assigneeId = g.assigneeId, unassigned = g.unassigned, teamId = g.teamId))
                }
            }
        }
    }
}

/** A workspace's name over its groups ("Workspace & page"), with how many tasks it has; a tap folds them. */
@Composable
private fun WorkspaceHeading(name: String, count: Int, open: Boolean, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier.fillMaxWidth().tappable(onClick).padding(bottom = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        LIcon(if (open) Ic.chevronDown else Ic.chevronRight, 15.dp, p.textMuted)
        WText(name, 15f, p.text, Modifier.weight(1f, fill = false), weight = 700, lineHeight = 1.4f)
        WText("$count", 12f, p.textMuted, weight = 500, lineHeight = 1.3f)
    }
}

/** "↳ Parent task" under a subtask's own row: opens the parent. */
@Composable
private fun ParentLink(parent: Task, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier.padding(start = 34.dp, bottom = 6.dp).tappable(onClick),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LIcon(Ic.cornerDownRight, 12.dp, p.textMuted)
        WText(parent.title.ifEmpty { "Untitled task" }, 12f, p.textMuted, lineHeight = 1.3f)
    }
}

/** "▸ 3 subtasks": a parent's subtasks (finished ones too), folded until tapped. */
@Composable
private fun SubtaskFold(n: Int, open: Boolean, onClick: () -> Unit) {
    val p = pal()
    Row(
        Modifier.padding(start = 34.dp).tappable(onClick).padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        LIcon(if (open) Ic.chevronDown else Ic.chevronRight, 12.dp, p.textMuted)
        WText("$n subtask${if (n == 1) "" else "s"}", 12f, p.textMuted, weight = 500, lineHeight = 1.3f)
    }
}

/**
 * Over the list of All tasks (and of any list a search text narrows): "Filter tasks…" search and, on All tasks, the phones' Sort and
 * Group selects and filter chips, and "N tasks" with (tablets) the filters in words and Clear.
 */
@Composable
fun TaskSearchHead(state: AppState, actions: ShellActions, phone: Boolean, ctx: TaskContext, contents: ViewContents, order: TaskOrder) {
    val p = pal()
    val v = state.taskView
    val all = state.taskList == TaskList.All
    // A saved view's search text shows in every list; once shown the field stays, also while it is emptied.
    var searching by remember(state.taskList, state.openViewId) { mutableStateOf(v.q.isNotEmpty()) }
    if (v.q.isNotEmpty() && !searching) searching = true
    if (!all && !searching) return
    Row(Modifier.padding(top = 16.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SearchField(v.q, phone, Modifier.weight(1f)) { actions.setTaskView(v.copy(q = it)) }
        if (phone && all) {
            SelectChip("Sort", order.sort.label, TaskSort.entries.map { it.label }) { i -> order.pickSort(TaskSort.entries[i]) }
            SelectChip("Group", v.group.label, TaskGrouping.entries.map { it.label }) { i -> actions.setTaskView(v.copy(group = TaskGrouping.entries[i])) }
        }
    }
    if (!all) return
    if (phone) TaskFilterBar(state, actions, Modifier.padding(top = 10.dp))
    Row(Modifier.padding(top = 12.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        val n = contents.ids.size
        if (v.status != TaskStatusFilter.Done) WText("$n task${if (n == 1) "" else "s"}", 13f, p.textMuted, lineHeight = 1.4f)
        if (!phone && v.activeKinds.isNotEmpty()) {
            WText(v.activeKinds.joinToString(" · ") { v.summary(it, ctx) }, 13f, p.textMuted, Modifier.weight(1f, fill = false), lineHeight = 1.4f, maxLines = 2)
            Box(Modifier.height(24.dp).tappable { actions.setTaskView(v.clearedAll()) }.padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                WText("Clear", 13f, p.text2, weight = 500, lineHeight = 1f)
            }
        }
    }
}

/**
 * A view's finished tasks (`CompletedView.tsx`), by the day they were finished. From the Completed toggle they fold under "Completed · N"
 * at the end of the list (closed until tapped); with Status All they stand under a plain heading, with Status Completed they are the list.
 * The latest [limit] are drawn, the rest after "Load more".
 */
@Composable
fun CompletedSection(
    done: List<Task>, state: AppState, actions: ShellActions, phone: Boolean, open: Boolean, onToggle: () -> Unit,
    limit: Int, onMore: () -> Unit, modifier: Modifier = Modifier,
) {
    val p = pal()
    val v = state.taskView
    val today = LocalToday.current
    val days = remember(done, limit, today, state.preview) { ViewContents.byDay(done.take(limit), today, state.zone()) }
    val folds = v.status == TaskStatusFilter.Open
    Column(modifier.fillMaxWidth().testTag("completed-list"), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        if (folds) {
            Row(
                Modifier.fillMaxWidth().tappable(onToggle).padding(vertical = 8.dp).testTag("completed-toggle"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                LIcon(if (open) Ic.chevronDown else Ic.chevronRight, 15.dp, p.textMuted)
                WText("Completed", 15f, p.text, weight = 700, lineHeight = 1.4f)
                WText("· ${done.size}", 12f, p.textMuted, weight = 500, lineHeight = 1.3f)
            }
        } else if (v.status == TaskStatusFilter.Any && done.isNotEmpty()) {
            WText("Completed", 15f, p.text, weight = 700, lineHeight = 1.4f)
        }
        if (folds && !open) return@Column
        for ((title, rows) in days) Column {
            GroupHeading(title, null, false)
            for (t in rows) TaskRow(t, state, actions, phone, today)
        }
        if (done.size > limit) SecondaryButton("Load more", null, onMore, Modifier.testTag("completed-more"))
        if (done.isEmpty() && folds) WText("Nothing completed yet.", 13f, p.textMuted, Modifier.padding(horizontal = 12.dp, vertical = 8.dp), lineHeight = 1.4f)
        if (done.isEmpty() && v.status == TaskStatusFilter.Done) {
            val narrowed = v.q.isNotBlank() || ViewContents.conditions(v, state.taskList, state.everyone).activeFilters.isNotEmpty()
            Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                WText(if (narrowed) "No completed tasks match these filters." else "Nothing completed yet.", 14f, p.textMuted, lineHeight = 1.4f)
            }
        }
    }
}

/** "Filter tasks…" (`.input`): 32 high (phones 38), radius 8, 1 dp border. */
@Composable
private fun SearchField(value: String, phone: Boolean, modifier: Modifier, onChange: (String) -> Unit) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Box(
        modifier.height(if (phone) 38.dp else 32.dp).background(p.bg, shape).border(1.dp, p.border, shape).padding(horizontal = 10.dp),
        contentAlignment = Alignment.CenterStart,
    ) {
        if (value.isEmpty()) WText("Filter tasks…", if (phone) 16f else 14f, p.textPlaceholder, lineHeight = 1.2f)
        BasicTextField(
            value = value,
            onValueChange = onChange,
            singleLine = true,
            textStyle = WebType.style(if (phone) 16f else 14f, 400, 1.2f).copy(color = p.text),
            cursorBrush = SolidColor(p.accent),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** A phone select ("Sort: Due date ▾"): opens a menu of the choices. */
@Composable
internal fun SelectChip(label: String, value: String, choices: List<String>, onPick: (Int) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        ChipButton(null, value, trailing = Ic.chevronDown) { open = true }
        Menu(open, { open = false }) {
            WText(label, 12f, pal().textMuted, Modifier.padding(horizontal = 16.dp, vertical = 4.dp), weight = 600, lineHeight = 1.3f)
            choices.forEachIndexed { i, c ->
                MenuRow(c, c == value, icon = if (c == value) Ic.check else null) {
                    open = false
                    onPick(i)
                }
            }
        }
    }
}
