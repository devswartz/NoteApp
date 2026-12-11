package com.notivelo.app.ui.tasks

import androidx.compose.foundation.focusable
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.isAltPressed
import androidx.compose.ui.input.key.isCtrlPressed
import androidx.compose.ui.input.key.isMetaPressed
import androidx.compose.ui.input.key.isShiftPressed
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.core.TaskChanges

/** What a key does on the task list (the web's `tasks/commands.tsx` row keys). */
sealed interface TaskKeyAction {
    data class Move(val by: Int) : TaskKeyAction
    object Complete : TaskKeyAction
    object Due : TaskKeyAction
    object Assign : TaskKeyAction
    object Rename : TaskKeyAction
    object Select : TaskKeyAction
    object Open : TaskKeyAction
    object SelectAll : TaskKeyAction
    object Clear : TaskKeyAction
    data class Priority(val level: Int) : TaskKeyAction
}

/** The focused row and the picker a key asked for (D: due date, A: assignee), which the opened task detail shows first. */
object TaskFocus {
    var id: String? by mutableStateOf(null)
    var picker: String? = null
}

/** Pure rules of the task list's keys (tested in `TaskKeysTest`). [name] is lower case: "j", "space", "enter", "esc", "up", "f2", "1". */
object TaskKeys {
    fun action(name: String, ctrl: Boolean): TaskKeyAction? {
        if (ctrl) return if (name == "a") TaskKeyAction.SelectAll else null
        return when (name) {
            "j", "down" -> TaskKeyAction.Move(1)
            "k", "up" -> TaskKeyAction.Move(-1)
            "x", "space" -> TaskKeyAction.Complete
            "d" -> TaskKeyAction.Due
            "a" -> TaskKeyAction.Assign
            "r", "f2" -> TaskKeyAction.Rename
            "s" -> TaskKeyAction.Select
            "enter" -> TaskKeyAction.Open
            "esc" -> TaskKeyAction.Clear
            "1", "2", "3", "4" -> TaskKeyAction.Priority(name.toInt())
            else -> null
        }
    }

    /** The row after moving [by] from [current] (the first or last when none is focused), clamped to the list. */
    fun move(ids: List<String>, current: String?, by: Int): String? {
        if (ids.isEmpty()) return null
        val at = ids.indexOf(current)
        if (at < 0) return if (by > 0) ids.first() else ids.last()
        return ids[(at + by).coerceIn(0, ids.lastIndex)]
    }

    /** The key's name for [action], from a compose key. */
    fun nameOf(key: Key): String? = when (key) {
        Key.J -> "j"; Key.K -> "k"; Key.X -> "x"; Key.D -> "d"; Key.A -> "a"; Key.R -> "r"; Key.S -> "s"
        Key.DirectionDown -> "down"; Key.DirectionUp -> "up"; Key.Spacebar -> "space"; Key.F2 -> "f2"
        Key.Enter, Key.NumPadEnter -> "enter"; Key.Escape -> "esc"
        Key.One -> "1"; Key.Two -> "2"; Key.Three -> "3"; Key.Four -> "4"
        else -> null
    }
}

/**
 * Hardware keys on a task list, while the list itself has focus (not a text field): J/K and the arrows move the focused row, X / Space
 * completes it, 1 to 4 set the priority, D and A open the task's date and assignee menus, R / F2 and Enter open the task, S picks it for the
 * bulk bar, Ctrl+A picks every row, Esc clears.
 */
@Composable
fun Modifier.taskListKeys(ids: List<String>, state: AppState, actions: ShellActions): Modifier {
    val focus = remember { FocusRequester() }
    var focused by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() } }
    return this
        .onPreviewKeyEvent { e ->
            if (!focused || e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
            // Task model (Mac audit 66/67): Shift+Ctrl+C copies the tasks' links; Tab makes them subtasks of the row above, Shift+Tab
            // promotes them (editors only).
            if (state.taskModel.supported && !state.preview) {
                val ctrl = e.isCtrlPressed || e.isMetaPressed
                val targets = state.selection.filter { it in ids }.ifEmpty { listOfNotNull(TaskFocus.id?.takeIf { it in ids }) }
                if (ctrl && e.isShiftPressed && e.key == Key.C) {
                    if (targets.isEmpty()) return@onPreviewKeyEvent false
                    actions.taskModel.clip(com.notivelo.core.TaskClipOp.LINK, targets, null)
                    return@onPreviewKeyEvent true
                }
                if (!ctrl && !e.isAltPressed && e.key == Key.Tab && targets.isNotEmpty()) {
                    val editable = targets.filter { t -> state.tasks.firstOrNull { it.id == t }?.let { state.canEditTask(it) } == true }
                    if (editable.isEmpty()) return@onPreviewKeyEvent false
                    if (e.isShiftPressed) {
                        val sub = editable.filter { t -> state.tasks.firstOrNull { it.id == t }?.parentId != null }
                        if (sub.isNotEmpty()) actions.taskModel.promote(sub)
                    } else {
                        val first = ids.indexOfFirst { it in editable }
                        val above = ids.getOrNull(first - 1)?.let { a -> state.tasks.firstOrNull { it.id == a } } ?: return@onPreviewKeyEvent true
                        val top = above.parentId ?: above.id
                        for (t in editable) if (t != top) actions.updateTask(t, TaskChanges(parentId = top))
                    }
                    return@onPreviewKeyEvent true
                }
            }
            // Task model: Ctrl+X / C / V on the selected rows (or the focused one); a paste here takes cut tasks off their pages and
            // makes copies of their own. Esc ends a pending cut.
            if ((e.isCtrlPressed || e.isMetaPressed) && state.taskModel.supported && (e.key == Key.X || e.key == Key.C || e.key == Key.V)) {
                val picked = state.selection.filter { it in ids }.ifEmpty { listOfNotNull(TaskFocus.id?.takeIf { it in ids }) }
                val tm = actions.taskModel
                val done = when (e.key) {
                    Key.X -> tm.clip(com.notivelo.core.TaskClipOp.CUT, picked, null)
                    Key.C -> tm.clip(com.notivelo.core.TaskClipOp.COPY, picked, null)
                    else -> tm.readClip()?.let { tm.paste(it, null); true } ?: false
                }
                if (done) actions.clearSelection()
                return@onPreviewKeyEvent done
            }
            if (e.key == Key.Escape && state.taskModel.cut.isNotEmpty()) {
                actions.taskModel.cancelCut()
                return@onPreviewKeyEvent true
            }
            // Alt+Up / Alt+Down: the focused row moves within its group (manual order, ManualOrder.kt).
            if (e.isAltPressed && (e.key == Key.DirectionUp || e.key == Key.DirectionDown)) {
                val id = TaskFocus.id?.takeIf { it in ids } ?: return@onPreviewKeyEvent false
                return@onPreviewKeyEvent TaskOrderKeys.move?.invoke(id, if (e.key == Key.DirectionUp) -1 else 1) ?: false
            }
            if (e.isMetaPressed) return@onPreviewKeyEvent false
            val name = TaskKeys.nameOf(e.key) ?: return@onPreviewKeyEvent false
            val act = TaskKeys.action(name, e.isCtrlPressed) ?: return@onPreviewKeyEvent false
            val id = TaskFocus.id?.takeIf { it in ids }
            when (act) {
                is TaskKeyAction.Move -> { TaskFocus.id = TaskKeys.move(ids, id, act.by); true }
                TaskKeyAction.SelectAll -> { for (t in ids) if (t !in state.selection) actions.toggleSelect(t); true }
                TaskKeyAction.Clear -> { TaskFocus.id = null; actions.endTaskSelect(); true }
                else -> {
                    if (id == null) return@onPreviewKeyEvent false
                    when (act) {
                        TaskKeyAction.Complete -> actions.toggleTask(id)
                        is TaskKeyAction.Priority -> actions.updateTask(id, TaskChanges(priority = act.level.toUByte()))
                        TaskKeyAction.Due -> { TaskFocus.picker = "due"; actions.openTask(id) }
                        TaskKeyAction.Assign -> { TaskFocus.picker = "assignee"; actions.openTask(id) }
                        TaskKeyAction.Rename, TaskKeyAction.Open -> actions.openTask(id)
                        TaskKeyAction.Select -> actions.toggleSelect(id)
                        else -> {}
                    }
                    true
                }
            }
        }
        .focusRequester(focus)
        .onFocusChanged { focused = it.isFocused }
        .focusable()
}
