package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import com.notivelo.app.edit.GripDots
import com.notivelo.app.look.pal
import com.notivelo.app.ui.palette.LocalShellUi
import com.notivelo.app.ui.tablet.Menu
import com.notivelo.app.ui.tablet.MenuRow
import com.notivelo.core.Task

/*
 * The Tasks page's manual order (the web's design, same on every platform):
 * - Sort "Manual" (key "manual", last in the Sort menu). Dragging a row by its handle, or the handle's Move up / Move down (Alt+Up / Down
 *   with a hardware keyboard), switches the view to Manual.
 * - The order is a list of task ids. Within each group the rows follow it; tasks not in it come after, by due date.
 * - Saved views keep it in their query (`order`, at most 1500 top-level ids), saved at once with sort "manual" when you may change the
 *   view (yours, or a shared one as owner or admin); otherwise on this device by view id.
 * - Built-in views (Today, Upcoming, My Tasks, All tasks, Team) keep it on this device by workspace and base, with a flag so the view
 *   reopens sorted Manual; another sort turns the flag off (the order is kept).
 * - Dragging follows docs/design/drag-drop-rules.md: 6 dp slop, the finger's height alone picks the gap (the row under it: top half
 *   above, bottom half below), one accent indicator line (2 dp, a small ring at its start), a drop in place does nothing; moves stay in
 *   the row's group.
 */

/** A device-kept order: whether the view opens sorted Manual, and the task ids. */
data class DeviceOrder(val on: Boolean, val order: List<String>)

/** The device orders as one preference (a JSON object of key to `{"on": bool, "order": [...]}`). */
object DeviceOrders {
    fun encode(all: Map<String, DeviceOrder>): String =
        Json.write(all.mapValues { (_, v) -> mapOf("on" to v.on, "order" to v.order) })

    fun decode(text: String?): Map<String, DeviceOrder> {
        val root = text?.let { Json.parse(it) } as? Map<*, *> ?: return emptyMap()
        val out = LinkedHashMap<String, DeviceOrder>()
        for ((k, v) in root) {
            val m = v as? Map<*, *> ?: continue
            if (k !is String) continue
            out[k] = DeviceOrder(m["on"] == true, (m["order"] as? List<*>)?.filterIsInstance<String>()?.take(ManualOrder.MAX) ?: emptyList())
        }
        return out
    }
}

/** Pure rules of the manual order (tested in ManualOrderTest). */
object ManualOrder {
    /** At most this many ids are kept. */
    const val MAX = 1500

    /** [list] in [order]; the tasks not in it after, by due date. */
    fun apply(list: List<Task>, order: List<String>): List<Task> {
        if (order.isEmpty()) return TaskView.sorted(list, TaskSort.Due)
        val at = HashMap<String, Int>(order.size * 2)
        order.forEachIndexed { i, id -> at.putIfAbsent(id, i) }
        val (known, rest) = list.partition { it.id in at }
        return known.sortedBy { at.getValue(it.id) } + TaskView.sorted(rest, TaskSort.Due)
    }

    /**
     * The gap a finger at height [y] picks among rows spanning [rows] (top to bottom, the dragged row left out): the row under it, or
     * the nearest one; in its top half the gap above it, in its bottom half the gap below it. 0 is above the first row.
     */
    fun gap(rows: List<ClosedFloatingPointRange<Float>>, y: Float): Int {
        if (rows.isEmpty()) return 0
        var best = 0
        var bestD = Float.MAX_VALUE
        rows.forEachIndexed { i, r ->
            val d = if (y < r.start) r.start - y else if (y > r.endInclusive) y - r.endInclusive else 0f
            if (d < bestD) {
                bestD = d
                best = i
            }
        }
        val r = rows[best]
        return if (y < (r.start + r.endInclusive) / 2f) best else best + 1
    }

    /** [group] with [id] put in gap [gap] of the other rows; null when that is where it already is (a drop in place). */
    fun moveTo(group: List<String>, id: String, gap: Int): List<String>? {
        if (id !in group) return null
        val others = group - id
        val out = others.toMutableList().apply { add(gap.coerceIn(0, others.size), id) }
        return if (out == group) null else out
    }

    /** Move up ([by] -1) or down (+1) within [group]; null at the end of the group. */
    fun step(group: List<String>, id: String, by: Int): List<String>? {
        val i = group.indexOf(id)
        val j = i + by
        if (i < 0 || j < 0 || j > group.lastIndex) return null
        return group.toMutableList().apply { removeAt(i); add(j, id) }
    }

    /** The order to keep: the rows as now shown (every group, top to bottom), then the old order's ids not shown, at most [MAX]. */
    fun merged(shown: List<String>, old: List<String>): List<String> {
        val seen = LinkedHashSet<String>(shown)
        for (id in old) seen.add(id)
        return seen.take(MAX)
    }

    /** The device key of a built-in view: workspace and base ("today", "upcoming", "my", "all", "team"). */
    fun builtInKey(workspaceId: String?, list: TaskList): String = (workspaceId ?: "") + ":" + list.name.lowercase()

    /** The device key of a saved view you may not change. */
    fun viewKey(viewId: String): String = "view:$viewId"
}

/** The open Tasks view's manual order: whether it is sorted Manual, its order, and how a move or a Sort pick is kept. */
class TaskOrder(
    val on: Boolean,
    val order: List<String>,
    /** The sort the Sort menu shows ticked. */
    val sort: TaskSort,
    /** A drop or a Move up / down: the new order (the view switches to Manual). */
    val save: (List<String>) -> Unit,
    /** A Sort menu pick. */
    val pickSort: (TaskSort) -> Unit,
    /** Reset view: back to how the saved view (or the list) opens; null when nothing is changed. */
    val reset: (() -> Unit)?,
)

/** You may change a saved view: the core says (your own, or a shared one as owner or admin of its workspace). */
fun AppState.canChangeView(v: com.notivelo.core.SavedViewInfo): Boolean = v.canEdit

@Composable
fun rememberTaskOrder(state: AppState, actions: ShellActions): TaskOrder {
    val ui = LocalShellUi.current
    val list = state.taskList
    val view = state.currentView()
    val canSave = view != null && state.canChangeView(view)
    val key = if (view != null) ManualOrder.viewKey(view.id) else ManualOrder.builtInKey(state.workspaceId, list)
    val dev = ui.manualOrders[key]
    val v = state.taskView
    // A built-in view left sorted Manual on this device is sorted Manual again when it opens.
    val kept = view == null && dev?.on == true && v.sort == TaskSort.Due
    val sort = if (kept) TaskSort.Manual else v.sort
    val order = when {
        view != null && canSave -> v.order
        view != null -> dev?.order ?: v.order
        else -> dev?.order.orEmpty()
    }
    LaunchedEffect(key, kept) {
        if (kept) actions.setTaskView(v.copy(sort = TaskSort.Manual))
    }
    // What Reset view goes back to: the opened saved view, else the list as it starts.
    val opened = state.savedViews.firstOrNull { it.id == state.openViewId && ViewQuery.baseOf(it.queryJson) == list }
    val start = opened?.let { ViewQuery.decode(it.queryJson) } ?: TaskView.of(list)
    return TaskOrder(
        on = sort == TaskSort.Manual,
        order = order,
        sort = sort,
        save = { next ->
            if (view != null && canSave) actions.saveViewOrder(view.id, next)
            else {
                ui.setManualOrder(key, true, next)
                if (v.sort != TaskSort.Manual) actions.setTaskView(v.copy(sort = TaskSort.Manual))
            }
        },
        pickSort = { s ->
            actions.setTaskView(v.copy(sort = s))
            if (view == null || !canSave) ui.setManualOrder(key, s == TaskSort.Manual, dev?.order ?: order)
        },
        reset = if (ViewQuery.same(v.copy(sort = sort), start)) null else ({
            if (view == null) ui.setManualOrder(key, false, dev?.order ?: order)
            actions.setTaskView(start)
        }),
    )
}

/** Alt+Up / Alt+Down on the task list (TaskKeys.kt): the shown list registers how it moves a row. */
object TaskOrderKeys {
    var move: ((id: String, by: Int) -> Boolean)? = null
}

/**
 * The drag handle at the left of a task row (always shown, touch first): drag it (6 dp slop; the list does not scroll meanwhile) to move
 * the row in its group; a tap opens Move up / Move down. [onMove] gets the finger's height in root px.
 */
@Composable
internal fun OrderHandle(
    id: String,
    dragging: Boolean,
    canUp: Boolean,
    canDown: Boolean,
    onStep: (Int) -> Unit,
    onStart: () -> Unit,
    onMove: (Float) -> Unit,
    onEnd: () -> Unit,
    onCancel: () -> Unit,
) {
    val p = pal()
    var menu by remember { mutableStateOf(false) }
    val coords = remember { arrayOfNulls<LayoutCoordinates>(1) }
    val start by rememberUpdatedState(onStart)
    val move by rememberUpdatedState(onMove)
    val end by rememberUpdatedState(onEnd)
    val cancel by rememberUpdatedState(onCancel)
    Box {
        Box(
            Modifier
                .testTag("task-order-$id")
                .size(22.dp, 44.dp)
                .onGloballyPositioned { coords[0] = it }
                .pointerInput(id) {
                    awaitEachGesture {
                        val down = awaitFirstDown(requireUnconsumed = false)
                        down.consume()
                        val slop = 6.dp.toPx()
                        var started = false
                        var finished = false
                        var total = Offset.Zero
                        try {
                            while (true) {
                                val ev = awaitPointerEvent()
                                val ch = ev.changes.firstOrNull { it.id == down.id } ?: break
                                if (!ch.pressed) {
                                    ch.consume()
                                    finished = true
                                    if (started) end() else menu = true
                                    break
                                }
                                total += ch.positionChange()
                                ch.consume()
                                if (!started && total.getDistance() > slop) {
                                    started = true
                                    start()
                                }
                                if (started) coords[0]?.takeIf { it.isAttached }?.let { c -> move(c.localToRoot(ch.position).y) }
                            }
                        } finally {
                            if (started && !finished) cancel()
                        }
                    }
                },
            contentAlignment = Alignment.TopCenter,
        ) {
            Box(Modifier.padding(top = 10.dp).clip(RoundedCornerShape(5.dp)).background(if (dragging) p.bgHover else Color.Transparent)) {
                GripDots(if (dragging) p.text2 else p.textMuted, Modifier.size(20.dp, 24.dp))
            }
        }
        Menu(menu, { menu = false }) {
            if (canUp) MenuRow("Move up", false) { menu = false; onStep(-1) }
            if (canDown) MenuRow("Move down", false) { menu = false; onStep(1) }
            if (!canUp && !canDown) MenuRow("Only task in this group", false) { menu = false }
        }
    }
}
