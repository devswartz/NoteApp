package com.notivelo.app.ui.tasks

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.border
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.pal
import com.notivelo.core.Task

/**
 * A task row's taps (on empty row space: its parts act in place, TaskRow.kt): a tap opens the task, a long-press picks it for the bar;
 * while rows are picked, a tap picks or unpicks. Locked tasks do nothing. The row the keys act on ([TaskFocus]) has an accent outline.
 * Selecting with a mouse: the hand over a row that can be picked, and an unpicked row under the pointer gets the hover wash
 * (`--bg-hover`; a picked row keeps its accent wash, `.task-row.is-selected:hover`). Neither changes the row's size or padding.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Modifier.taskRowGestures(task: Task, state: AppState, actions: ShellActions): Modifier {
    val source = remember { MutableInteractionSource() }
    val selecting = state.selection.isNotEmpty() || state.taskSelectMode
    val keyed = TaskFocus.id == task.id
    val p = pal()
    val hoverSource = remember { MutableInteractionSource() }
    val hovered by hoverSource.collectIsHoveredAsState()
    val pickable = selecting && !task.locked
    val wash = pickable && hovered && task.id !in state.selection
    return then(if (keyed) Modifier.border(2.dp, p.accent) else Modifier)
        .hoverable(hoverSource, enabled = pickable)
        .then(if (wash) Modifier.drawBehind { drawRect(p.bgHover) } else Modifier)
        // Selecting: the hand over the whole row (a mouse), showing it can be picked.
        .then(if (pickable) Modifier.pointerHoverIcon(PointerIcon.Hand, overrideDescendants = true) else Modifier)
        .combinedClickable(
        interactionSource = source,
        indication = null,
        onLongClick = { if (!task.locked) actions.toggleSelect(task.id) },
        onClick = {
            if (!task.locked) {
                TaskFocus.id = task.id
                if (selecting) actions.toggleSelect(task.id) else actions.openTask(task.id)
            }
        },
    )
}
