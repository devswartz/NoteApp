package com.notivelo.app.ui.page

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import com.notivelo.app.edit.EditorFocus
import com.notivelo.app.edit.RibbonMenuItem
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.palette.LocalShellUi
import com.notivelo.core.TaskClipOp
import com.notivelo.core.TaskPlace

// The note's Task menu (docs/design/notes-task-dropdown.md; the web's src/editor/TaskMenu.tsx, v1.5.37; Apple's TaskMenu.swift): the arrow
// beside the tablet ribbon's Task button, and the top of the phone's page ⋯ menu. The web's list, order and groups:
//   1 Make task (Ctrl+Enter) · New task · Plain checkbox
//   2 Select tasks / Done selecting · Select all tasks on page (Ctrl+Shift+A)
//   3 Add subtask · Add checklist (a subtask: Make checklist item), for the current task
//   4 Cut (Ctrl+X) · Copy (Ctrl+C) · Paste task (Ctrl+V) · Copy link: the picked lines, else the current task
//   5 Break free from page · Move to page…
//   6 Show completed tasks (per page, on this device)
//   7 Open in Tasks (All tasks filtered to this page)
// Every item runs a command that already exists (TaskModelOps.kt, EditorFocus). Items that don't apply stay, greyed.

private class TaskMenuEntry(
    val key: String,
    val group: Int,
    val title: String,
    val icon: Int,
    val hint: String? = null,
    val enabled: Boolean = true,
    val checked: Boolean = false,
    val run: () -> Unit,
)

/**
 * The Task menu's rows for [pageId] (shortcut hints with [hints]); [close] runs before an item does. "Move to page…" opens the page
 * picker here, so the caller keeps this composable on screen until [close].
 */
@Composable
fun ColumnScope.TaskMenuRows(state: AppState, actions: ShellActions, pageId: String?, hints: Boolean, close: () -> Unit) {
    val p = pal()
    val shellUi = LocalShellUi.current
    val tm = actions.taskModel
    val model = state.taskModel
    // read once, when the menu opens
    val current = remember { EditorFocus.currentTaskId() }
    var moving by remember { mutableStateOf<List<String>?>(null) }
    val focused = EditorFocus.editing
    val task = current?.let { id -> state.tasks.firstOrNull { it.id == id } }
    val canEdit = !state.preview && (pageId == null || state.canEdit(state.tree?.pages?.firstOrNull { it.id == pageId }?.sectionId?.let { s -> state.tree?.sections?.firstOrNull { it.id == s }?.notebookId }))
    val editable = canEdit && task?.locked != true
    val picked = model.picks(pageId)
    val selectMode = model.selectMode(pageId)
    val lines = if (pageId == null) emptyList() else state.tasks.filter { it.pageId == pageId && !it.locked }.map { it.id }
    val targets = picked.ifEmpty { listOfNotNull(current) }
    val some = targets.isNotEmpty()
    val on = model.supported
    val sub = task?.parentId != null
    val hidden = pageId != null && pageId in shellUi.hideDoneTasks
    val afterPick = { if (picked.isNotEmpty()) tm.afterAction() }

    val items = listOf(
        TaskMenuEntry("make", 1, "Make task", Ic.circleCheck, "Ctrl+Enter", focused && canEdit && EditorFocus.codeLanguage == null) { EditorFocus.run("convertToTask") },
        TaskMenuEntry("new", 1, "New task", Ic.plus, enabled = focused && canEdit) { EditorFocus.run("insertTask", """{"title":""}""") },
        TaskMenuEntry("checkbox", 1, "Plain checkbox", Ic.squareCheck, enabled = focused && canEdit) { EditorFocus.run("toggleChecklist") },
        TaskMenuEntry("select", 2, if (selectMode) "Done selecting" else "Select tasks", Ic.squareCheckBig, if (selectMode) "Esc" else null, selectMode || lines.isNotEmpty()) {
            if (pageId != null) { if (selectMode) tm.clearPicks() else tm.startSelectMode(pageId) }
        },
        TaskMenuEntry("selectAll", 2, "Select all tasks on page", Ic.checkCheck, "Ctrl+Shift+A", lines.isNotEmpty()) { if (pageId != null) tm.pickAll(lines, pageId) },
        TaskMenuEntry("subtask", 3, "Add subtask", Ic.listTree, enabled = editable && current != null && !sub) { current?.let { tm.addSubtask(it) } },
        TaskMenuEntry("checklist", 3, if (sub) "Make checklist item" else "Add checklist", if (sub) Ic.listChecks else Ic.listPlus, enabled = editable && current != null) {
            current?.let { id -> if (sub) tm.makeChecklistItem(id) else EditorFocus.run("addChecklist", """{"id":"$id"}""") }
        },
        TaskMenuEntry("cut", 4, "Cut", Ic.scissors, "Ctrl+X", on && editable && some) { tm.clip(TaskClipOp.CUT, targets, pageId); afterPick() },
        TaskMenuEntry("copy", 4, "Copy", Ic.copy, "Ctrl+C", on && some) { tm.clip(TaskClipOp.COPY, targets, pageId); afterPick() },
        TaskMenuEntry("paste", 4, "Paste task", Ic.clipboardPaste, "Ctrl+V", on && editable && (task != null || focused)) {
            val clip = if (task != null) tm.readClip() else null
            if (task != null && clip != null && clip.op != TaskClipOp.LINK) {
                // after the current task's line (a subtask's under the same parent)
                val s = task.parentId != null
                tm.paste(clip, TaskPlace(pageId = if (s) null else task.pageId ?: pageId, boxId = if (s) null else task.boxId, afterTaskId = task.id, parentTaskId = task.parentId))
            } else {
                EditorFocus.pasteTaskClip()
            }
        },
        TaskMenuEntry("link", 4, if (picked.size > 1) "Copy links" else "Copy link", Ic.link2, enabled = on && some) { tm.clip(TaskClipOp.LINK, targets, pageId); afterPick() },
        TaskMenuEntry("free", 5, "Break free from page", Ic.link2Off, enabled = on && editable && some) { tm.detach(targets); afterPick() },
        TaskMenuEntry("move", 5, "Move to page…", Ic.folderInput, enabled = on && editable && some) { moving = targets },
        TaskMenuEntry("completed", 6, "Show completed tasks", Ic.eye, enabled = pageId != null, checked = !hidden) { if (pageId != null) shellUi.setHideDone(pageId, !hidden) },
        TaskMenuEntry("open", 7, "Open in Tasks", Ic.listTodo, enabled = pageId != null) {
            if (pageId != null) {
                actions.goTasks()
                actions.selectTaskList(TaskList.All)
                actions.setTaskView(com.notivelo.app.ui.tasks.TaskView.of(TaskList.All).copy(pages = setOf(pageId)))
            }
        },
    )
    items.forEachIndexed { i, it ->
        if (i > 0 && items[i - 1].group != it.group) Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
        RibbonMenuItem(it.title, it.icon, p, hint = if (hints) it.hint else null, current = it.checked, enabled = it.enabled, tag = "task-menu-${it.key}") {
            if (it.key != "move") close()
            it.run()
        }
    }
    moving?.let { ids ->
        TaskMovePicker(state, pageId) { page ->
            moving = null
            if (page != null) {
                tm.moveToPage(ids, page)
                afterPick()
            }
            close()
        }
    }
}

/** The phone's page ⋯ menu: the Task menu's rows under a "Tasks" heading (no shortcut hints), then a separator. */
@Composable
fun ColumnScope.TaskMenuSection(state: AppState, actions: ShellActions, pageId: String, close: () -> Unit) {
    val p = pal()
    WText("TASKS", 11.5f, p.textMuted, Modifier.padding(start = 10.dp, top = 6.dp, bottom = 4.dp), weight = 600)
    TaskMenuRows(state, actions, pageId, hints = false, close = close)
    Box(Modifier.padding(vertical = 4.dp).fillMaxWidth().height(1.dp).background(p.border))
}
