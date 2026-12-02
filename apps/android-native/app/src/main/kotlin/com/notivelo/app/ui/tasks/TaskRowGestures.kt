package com.notivelo.app.ui.tasks

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.core.Task

/**
 * A task row's taps: a tap opens the task, a long-press picks it for the bulk bar (the iPhone app's long-press to select);
 * while rows are picked, a tap picks or unpicks. Locked tasks do nothing.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun Modifier.taskRowGestures(task: Task, state: AppState, actions: ShellActions): Modifier {
    val source = remember { MutableInteractionSource() }
    val selecting = state.selection.isNotEmpty()
    return combinedClickable(
        interactionSource = source,
        indication = null,
        onLongClick = { if (!task.locked) actions.toggleSelect(task.id) },
        onClick = {
            if (!task.locked) {
                if (selecting) actions.toggleSelect(task.id) else actions.openTask(task.id)
            }
        },
    )
}
