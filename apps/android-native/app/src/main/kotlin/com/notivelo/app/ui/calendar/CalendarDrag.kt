package com.notivelo.app.ui.calendar

import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.core.Task
import java.time.LocalDate
import com.notivelo.app.ui.tasks.canEditTask

/** The drop target key of the "No date" tray (days are their YYYY-MM-DD). */
internal const val NO_DATE = "none"

/**
 * A chip being dragged to another day (the web's drag and drop, by long-press on touch screens): the task, the finger in
 * root coordinates, and the drop targets' bounds. The target under the finger is highlighted; letting go reschedules.
 */
@Stable
class CalendarDrag {
    var taskId: String? by mutableStateOf(null)
        private set
    var title: String by mutableStateOf("")
        private set
    var finger: Offset by mutableStateOf(Offset.Zero)
        private set
    /** Not state: they only matter while the finger (state) moves. */
    internal val targets = HashMap<String, Rect>()
    internal val chips = HashMap<String, Offset>()

    /** What a drop does; the host sets it (it knows the actions). */
    internal var dropped: ((Task, String?) -> Unit)? = null

    /** The target under the finger while dragging. */
    val over: String? get() = if (taskId == null) null else CalendarDrop.targetAt(targets, finger)

    fun start(t: Task, at: Offset) {
        taskId = t.id
        title = t.title.ifEmpty { "Untitled" }
        finger = at
    }

    fun move(by: Offset) {
        finger += by
    }

    /** Ends the drag; the target it ended on (none when it ended outside every target). */
    fun end(): String? = over.also { taskId = null }

    fun cancel() {
        taskId = null
    }
}

/** Where a drop lands (pure, for the tests). */
object CalendarDrop {
    fun targetAt(targets: Map<String, Rect>, at: Offset): String? = targets.entries.firstOrNull { it.value.contains(at) }?.key

    /**
     * The change for dropping [task] on [target] (a day or [NO_DATE]), or none when nothing changes: the same day, or an
     * undated task back on the tray.
     */
    fun changeFor(task: Task, target: String?) = when {
        target == null -> null
        target == NO_DATE -> if (task.dueDate == null) null else CalendarGrid.moveTo(null)
        target == task.dueDate -> null
        else -> runCatching { LocalDate.parse(target) }.getOrNull()?.let { CalendarGrid.moveTo(it) }
    }
}

@Composable
fun rememberCalendarDrag(): CalendarDrag = remember { CalendarDrag() }

/** Registers a day cell or the tray as a drop target. */
internal fun Modifier.dropTarget(drag: CalendarDrag, key: String): Modifier = onGloballyPositioned { drag.targets[key] = it.boundsInRoot() }

/** Long-press a chip and drag it. */
internal fun Modifier.dragSource(drag: CalendarDrag, t: Task): Modifier =
    onGloballyPositioned { drag.chips[t.id] = it.positionInRoot() }
        .pointerInput(t.id) {
            detectDragGesturesAfterLongPress(
                onDragStart = { at -> drag.start(t, (drag.chips[t.id] ?: Offset.Zero) + at) },
                onDrag = { change, amount ->
                    change.consume()
                    drag.move(amount)
                },
                onDragEnd = { drag.dropped?.invoke(t, drag.end()) },
                onDragCancel = { drag.cancel() },
            )
        }

/** The calendar's box: hands drops to the actions and draws the dragged chip under the finger. */
@Composable
internal fun CalendarDragHost(drag: CalendarDrag, state: AppState, actions: ShellActions, modifier: Modifier, content: @Composable () -> Unit) {
    val p = pal()
    var origin by remember { mutableStateOf(Offset.Zero) }
    drag.dropped = { t, target ->
        val now = state.tasks.firstOrNull { it.id == t.id } ?: t
        // Each task follows its own workspace's edit rule (a viewer's task stays where it is).
        if (state.canEditTask(now)) CalendarDrop.changeFor(now, target)?.let { actions.updateTask(t.id, it) }
    }
    Box(modifier.onGloballyPositioned { origin = it.positionInRoot() }) {
        content()
        if (drag.taskId != null) {
            val density = LocalDensity.current
            val lift = with(density) { 24.dp.toPx() }
            Box(
                Modifier
                    .offset { IntOffset((drag.finger.x - origin.x - lift).toInt(), (drag.finger.y - origin.y - lift * 1.5f).toInt()) }
                    .widthIn(max = 200.dp)
                    .alpha(0.92f)
                    .shadow(8.dp, RoundedCornerShape(5.dp), clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                    .background(p.bgElevated, RoundedCornerShape(5.dp))
                    .padding(horizontal = 8.dp, vertical = 4.dp),
            ) { WText(drag.title, 12f, p.text, lineHeight = 1.4f) }
        }
    }
}
