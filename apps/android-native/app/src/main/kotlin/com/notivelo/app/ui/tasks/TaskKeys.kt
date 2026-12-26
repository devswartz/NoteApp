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
import com.notivelo.app.data.TaskModelRules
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

    /** Shift+Down / Up (Shift+J / K): the focused row and the next one are picked, the focus moving there. */
    data class Extend(val by: Int) : TaskKeyAction

    /** Shift+G: the rows of the focused row's group are picked (or let go, when all of them were). */
    object SelectGroup : TaskKeyAction

    /** Delete / Backspace: the picked rows (or the focused one) go to the Trash. */
    object Trash : TaskKeyAction

    /** M: the picked rows (or the focused one) move to a page, picked in "Move to page". */
    object MoveToPage : TaskKeyAction
}

/** The focused row and the picker a key asked for (D: due date, A: assignee), which the opened task detail shows first. */
object TaskFocus {
    var id: String? by mutableStateOf(null)
    var picker: String? = null

    /** The tasks the M key is moving: the Tasks screen shows "Move to page" for them. */
    var moving: List<String>? by mutableStateOf(null)
}

/**
 * The parents whose subtasks show under them in the task lists ("▸ N subtasks" is folded by default), for this run of the app. Tab
 * opens the parent a task went under, so the task stays in sight.
 */
object TaskSubs {
    var open: Set<String> by mutableStateOf(emptySet())
}

/** Pure rules of the task list's keys (tested in `TaskKeysTest`). [name] is lower case: "j", "space", "enter", "esc", "up", "f2", "1". */
object TaskKeys {
    fun action(name: String, ctrl: Boolean, shift: Boolean = false): TaskKeyAction? {
        if (ctrl) return if (name == "a") TaskKeyAction.SelectAll else null
        if (shift) {
            when (name) {
                "j", "down" -> return TaskKeyAction.Extend(1)
                "k", "up" -> return TaskKeyAction.Extend(-1)
                "g" -> return TaskKeyAction.SelectGroup
            }
        }
        return when (name) {
            "delete", "backspace" -> TaskKeyAction.Trash
            "m" -> TaskKeyAction.MoveToPage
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

    /**
     * Shift+Down / Up from [focused] (selection.ts `extend`): it is picked, the focus moves [by] and that row is picked too.
     * Gives the picks and the focused row after it.
     */
    fun extend(ids: List<String>, selection: Set<String>, focused: String, by: Int): Pair<Set<String>, String> {
        val to = move(ids, focused, by) ?: focused
        return (selection + focused + to) to to
    }

    /** Shift+G (selection.ts `toggleMany`): every row of [group] is picked; when they all were, they are let go. */
    fun toggleMany(selection: Set<String>, group: List<String>): Set<String> =
        if (group.isNotEmpty() && group.all { it in selection }) selection - group.toSet() else selection + group

    /** What Delete and M act on: the picked rows in list order, else the focused row. */
    fun targets(ids: List<String>, selection: Set<String>, focused: String?): List<String> =
        ids.filter { it in selection }.ifEmpty { listOfNotNull(focused?.takeIf { it in ids }) }

    /** The key's name for [action], from a compose key. */
    fun nameOf(key: Key): String? = when (key) {
        Key.J -> "j"; Key.K -> "k"; Key.X -> "x"; Key.D -> "d"; Key.A -> "a"; Key.R -> "r"; Key.S -> "s"; Key.G -> "g"; Key.M -> "m"
        Key.Delete -> "delete"; Key.Backspace -> "backspace"
        Key.DirectionDown -> "down"; Key.DirectionUp -> "up"; Key.Spacebar -> "space"; Key.F2 -> "f2"
        Key.Enter, Key.NumPadEnter -> "enter"; Key.Escape -> "esc"
        Key.One -> "1"; Key.Two -> "2"; Key.Three -> "3"; Key.Four -> "4"
        else -> null
    }
}

/**
 * Hardware keys on a task list, while the list itself has focus (not a text field): J/K and the arrows move the focused row, X / Space
 * completes it, 1 to 4 set the priority, D and A open the task's date and assignee menus, R / F2 and Enter open the task, S picks it for the
 * bulk bar, Ctrl+A picks every row, Esc clears. Shift+Down / Up extend the picks, Shift+G picks the row's group ([groups]: the rows of each
 * group on screen), Delete / Backspace move the picked rows (or the focused one) to the Trash and M moves them to a page.
 */
@Composable
fun Modifier.taskListKeys(ids: List<String>, state: AppState, actions: ShellActions, groups: List<List<String>> = emptyList()): Modifier {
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
                        // One change with Undo (it stays on the view's Undo after the toast), under a row that is on screen: never a
                        // task the list hides. Its subtasks unfold, so the tasks stay in sight.
                        val parent = TaskModelRules.parentAbove(ids, state.tasks, editable)
                        if (parent != null) TaskSubs.open = TaskSubs.open + parent
                        actions.taskModel.makeSubtasks(editable, parent)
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
            val act = TaskKeys.action(name, e.isCtrlPressed, e.isShiftPressed) ?: return@onPreviewKeyEvent false
            val id = TaskFocus.id?.takeIf { it in ids }
            // The picks become [next]: only the rows that change are toggled.
            fun pick(next: Set<String>) {
                for (t in ids) if ((t in next) != (t in state.selection)) actions.toggleSelect(t)
            }
            when (act) {
                is TaskKeyAction.Extend -> {
                    if (id == null) return@onPreviewKeyEvent false
                    val (next, to) = TaskKeys.extend(ids, state.selection, id, act.by)
                    pick(next)
                    TaskFocus.id = to
                    true
                }
                TaskKeyAction.SelectGroup -> {
                    val group = groups.firstOrNull { id != null && id in it }?.filter { it in ids } ?: return@onPreviewKeyEvent false
                    pick(TaskKeys.toggleMany(state.selection, group))
                    true
                }
                TaskKeyAction.Trash, TaskKeyAction.MoveToPage -> {
                    // Editors only, on a server with the task model (its Trash has an Undo), as the select bar's Delete and Move.
                    val targets = TaskKeys.targets(ids, state.selection, id)
                        .filter { t -> state.tasks.firstOrNull { it.id == t }?.let { state.canEditTask(it) } == true }
                    if (targets.isEmpty() || !state.taskModel.supported || state.preview) return@onPreviewKeyEvent false
                    if (act == TaskKeyAction.Trash) {
                        actions.clearSelection()
                        actions.taskModel.trash(targets)
                    } else {
                        TaskFocus.moving = targets
                    }
                    true
                }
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
