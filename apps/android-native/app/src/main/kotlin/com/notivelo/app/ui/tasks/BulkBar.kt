package com.notivelo.app.ui.tasks

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges
import kotlinx.coroutines.delay

/** How long the "Completed · 3 tasks  Undo" toast stays (the web's UNDO_WINDOW_MS). */
const val UNDO_WINDOW_MS = 7000L

/** The bulk bar's writes and their one Undo (the web's `bulkUpdate`). */
object BulkUndo {
    /** The change that puts back what [c] changes on [before]. */
    /** The toast of the row's swipe "Tomorrow" (the web's text). */
    const val MOVED_TO_TOMORROW = "Moved to tomorrow"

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
        )
    }

    /** "Completed · 3 tasks". */
    fun label(what: String, n: Int) = "$what · $n task${if (n == 1) "" else "s"}"

    /** The selected ids that are still writable rows. */
    fun selectable(state: AppState): List<String> = state.selection.filter { id -> state.tasks.any { it.id == id && !it.locked } }
}

/** The select bar and the Undo toast together: the toast is stacked above the bar, so it never covers the bar's Done. */
object SelectBarRules {
    /** The bar shows while rows are picked or in "Select tasks" mode. */
    fun barShown(picked: Int, mode: Boolean): Boolean = picked > 0 || mode

    /** The space under the toast, in dp: 8 above a bar, none when it sits alone at the bottom. */
    fun toastGap(bar: Boolean): Int = if (bar) 8 else 0

    /**
     * The height, in px, of what the layer shows now (the bar, with the Undo toast above it): 0 when it shows nothing. The shell's
     * plain notices ("Link copied…", "Could not change the tasks.") read it to sit above the bar instead of on it.
     */
    var layerPx by androidx.compose.runtime.mutableIntStateOf(0)

    /** How far a notice is lifted from its own place, in dp, over a layer [layerDp] high: clear of it with 8 between, or not at all. */
    fun noticeLift(layerDp: Float): Float = if (layerDp > 0f) layerDp + 8f else 0f
}

/** Tells the shell how high the select bar's layer is ([SelectBarRules.layerPx]) while it is on screen. */
@Composable
fun Modifier.reportsSelectLayer(): Modifier {
    androidx.compose.runtime.DisposableEffect(Unit) { onDispose { SelectBarRules.layerPx = 0 } }
    return onSizeChanged { SelectBarRules.layerPx = it.height }
}

/** A notice's own bottom padding plus the lift over the select bar's layer. */
@Composable
fun noticeBottom(base: androidx.compose.ui.unit.Dp): androidx.compose.ui.unit.Dp {
    val layerDp = with(androidx.compose.ui.platform.LocalDensity.current) { SelectBarRules.layerPx.toDp() }
    return base + SelectBarRules.noticeLift(layerDp.value).dp
}

/**
 * Where the select bar (and the Undo toast) sits over the bottom of its view, on the Tasks screen and over a note alike: 16 dp in from the
 * sides, 12 dp up on phones and 24 dp on tablets (the web's `.bulk-bar { bottom: 24px }`), centred.
 */
fun Modifier.selectBarInsets(phone: Boolean): Modifier = padding(start = 16.dp, end = 16.dp, bottom = if (phone) 12.dp else 24.dp)

/**
 * Over the task views: the select bar ([TaskSelectBar], the same one a note uses) while rows are picked (a long-press) or in "Select
 * tasks" mode (the ⋯ menu), and the Undo toast of the last write for [UNDO_WINDOW_MS]. The toast sits above the bar, never over it (its
 * Done stays in reach). [visible]: the rows the view shows (Select all,
 * All). Leaving the view ends the selection and the mode.
 */
@Composable
fun BulkLayer(state: AppState, actions: ShellActions, phone: Boolean, modifier: Modifier = Modifier, visible: List<String> = emptyList()) {
    val p = pal()
    LaunchedEffect(state.tab, state.taskList, state.workspaceId, state.openViewId) {
        if (state.selection.isNotEmpty() || state.taskSelectMode) actions.endTaskSelect()
    }
    val undo = state.undoLabel
    if (undo != null) LaunchedEffect(undo) {
        delay(UNDO_WINDOW_MS)
        actions.clearUndo()
    }
    val ids = BulkUndo.selectable(state)
    val mode = state.taskSelectMode
    val bar = SelectBarRules.barShown(ids.size, mode)
    Column(modifier.selectBarInsets(phone).reportsSelectLayer(), horizontalAlignment = Alignment.CenterHorizontally) {
        if (undo != null) {
            val shape = RoundedCornerShape(10.dp)
            Row(
                Modifier.testTag("undo-toast").padding(bottom = SelectBarRules.toastGap(bar).dp)
                    .shadow(12.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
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
        if (bar) {
            val all = visible.filter { id -> state.tasks.any { it.id == id && !it.locked } }
            TaskSelectBar(
                state, actions, ids, all, mode, phone, null,
                onPickAll = { for (id in all) if (id !in state.selection) actions.toggleSelect(id) },
                onAfter = { actions.clearSelection() },
                onEnd = { actions.endTaskSelect() },
                tag = "tasks-bulk-bar",
            )
        }
    }
}
