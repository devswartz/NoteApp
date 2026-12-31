package com.notivelo.app.ui.tasks

import com.notivelo.app.data.AppState
import com.notivelo.app.data.CalendarMode
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TasksAcross
import com.notivelo.core.SavedViewInfo
import com.notivelo.core.SavedViewPresentation

/** What Reset puts back; a null field stays as it is on screen. */
data class TaskReset(
    val view: TaskView,
    val workspaces: Set<String>? = null,
    val calendar: Boolean? = null,
    val mode: CalendarMode? = null,
) {
    fun apply(state: AppState, actions: ShellActions) {
        actions.setTaskView(view)
        workspaces?.let { actions.setTaskWorkspaces(it) }
        calendar?.let { if (it != state.tasksCalendar) actions.showTasksAs(it) }
        mode?.let { if (it != state.calendar.mode) actions.setCalendar(state.calendar.copy(mode = it)) }
    }
}

/** The saved view that was opened and is still on its own list. */
fun AppState.openedView(): SavedViewInfo? = savedViews.firstOrNull { it.id == openViewId && ViewQuery.baseOf(it.queryJson) == taskList }

/**
 * The one condition behind every Reset (the tablet ribbon's button and the ⋯ menu's "Reset view"); null: nothing to reset.
 * [sort] is the sort on screen (a built-in view's Manual is kept on the device).
 */
fun AppState.taskReset(sort: TaskSort = taskView.sort): TaskReset? {
    // What Reset goes back to: the opened saved view, else the list as it starts.
    val start = openedView()?.let { ViewQuery.decode(it.queryJson) } ?: TaskView.of(taskList)
    return if (ViewQuery.same(taskView.copy(sort = sort), start)) null else TaskReset(start)
}
