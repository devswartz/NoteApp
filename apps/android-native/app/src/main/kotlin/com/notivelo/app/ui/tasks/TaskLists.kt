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
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.app.ui.tappable

/** A row being dragged by its handle: its group and the finger's height (root px). */
private data class RowDrag(val id: String, val group: Int, val y: Float)

/**
 * Groups of rows: heading (none for an ungrouped list), rows, "Add task" (with the group's day) where it applies. With [order] each row
 * has a drag handle at its left (ManualOrder.kt): a drop, Move up / down or Alt+Up / Down moves it within its group.
 */
@Composable
fun TaskBlocks(blocks: List<TaskBlock>, state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier, order: TaskOrder? = null) {
    val today = LocalToday.current
    // Task model (§2): an undated subtask whose parent is listed shows only under its parent ("▸ N subtasks", folded); a dated one
    // keeps its own row in its date group, with "↳ Parent".
    val fold = state.taskModel.supported
    val shown = remember(blocks) { blocks.flatMap { b -> b.tasks.map { it.id } }.toSet() }
    var openSubs by remember { mutableStateOf(emptySet<String>()) }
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
    val canAdd = canAddTasks(state)
    Column(modifier, verticalArrangement = Arrangement.spacedBy(22.dp)) {
        for ((gi, g) in blocks.withIndex()) {
            val rows = groupRows[gi]
            if (rows.isEmpty() && !(g.canAdd && canAdd)) continue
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
                        Box(Modifier.padding(start = shift)) { SubtaskFold(subs.size, open) { openSubs = if (open) openSubs - t.id else openSubs + t.id } }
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
 * All tasks (`AllView.tsx`): "Filter tasks…" search, on phones Sort and Group selects and the filter chips; "N tasks" with
 * (tablets) the filters in words and Clear; the open tasks sorted and grouped; with Status Completed or All the finished ones,
 * newest first, under "Completed".
 */
@Composable
fun AllTasksBody(state: AppState, actions: ShellActions, phone: Boolean, ctx: TaskContext) {
    val p = pal()
    val v = state.taskView
    val open = remember(state.tasks, v, ctx) { if (v.status == TaskStatusFilter.Done) emptyList() else v.filter(state.tasks.filter { !it.done && !it.locked }, ctx, includeSearch = true) }
    val order = rememberTaskOrder(state, actions)
    val blocks = remember(open, v.group, v.sort, ctx, order.order) { TaskView.grouped(open, v.group, v.sort, ctx, order.order) }
    val done = remember(state.tasks, v, ctx) {
        if (v.status == TaskStatusFilter.Open) emptyList()
        else v.filter(state.tasks.filter { it.done && !it.locked }, ctx, includeSearch = true).sortedByDescending { it.completedAt ?: "" }
    }
    Column(Modifier.fillMaxWidth()) {
        Row(Modifier.padding(top = 16.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            SearchField(v.q, phone, Modifier.weight(1f)) { actions.setTaskView(v.copy(q = it)) }
            if (phone) {
                SelectChip("Sort", order.sort.label, order.choices.map { it.label }) { i -> order.pickSort(order.choices[i]) }
                SelectChip("Group", v.group.label, TaskGrouping.entries.map { it.label }) { i -> actions.setTaskView(v.copy(group = TaskGrouping.entries[i])) }
            }
        }
        if (phone) TaskFilterBar(state, actions, Modifier.padding(top = 10.dp))
        Row(Modifier.padding(top = 12.dp).fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (v.status != TaskStatusFilter.Done) WText("${open.size} task${if (open.size == 1) "" else "s"}", 13f, p.textMuted, lineHeight = 1.4f)
            if (!phone && v.activeKinds.isNotEmpty()) {
                WText(v.activeKinds.joinToString(" · ") { v.summary(it, ctx) }, 13f, p.textMuted, Modifier.weight(1f, fill = false), lineHeight = 1.4f, maxLines = 2)
                Box(Modifier.height(24.dp).tappable { actions.setTaskView(v.clearedAll()) }.padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                    WText("Clear", 13f, p.text2, weight = 500, lineHeight = 1f)
                }
            }
        }
        if (v.status != TaskStatusFilter.Done) {
            if (blocks.all { it.tasks.isEmpty() }) {
                if (v.status == TaskStatusFilter.Open) EmptyState(TaskList.All, phone, Modifier.padding(top = 20.dp))
            } else {
                TaskBlocks(blocks, state, actions, phone, Modifier.padding(top = 14.dp), order)
            }
        }
        if (v.status != TaskStatusFilter.Open) {
            if (done.isEmpty()) {
                if (v.status == TaskStatusFilter.Done) {
                    Box(Modifier.fillMaxWidth().padding(vertical = 40.dp), contentAlignment = Alignment.Center) {
                        WText("No completed tasks match these filters.", 14f, p.textMuted, lineHeight = 1.4f)
                    }
                }
            } else {
                Column(Modifier.padding(top = if (v.status == TaskStatusFilter.Any) 22.dp else 14.dp)) {
                    if (v.status == TaskStatusFilter.Any) GroupHeading("Completed", done.size, false)
                    val today = LocalToday.current
                    for (t in done) TaskRow(t, state, actions, phone, today)
                }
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
