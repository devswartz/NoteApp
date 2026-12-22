package com.notivelo.app.ui.tasks

import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.CalendarTasks
import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.core.Task
import java.time.LocalDate
import java.time.ZoneId

/**
 * Tasks shown as a calendar (docs/rewrite/tasks-workspaces-calendar.md §4 Calendar; the web's tasks/CalendarView.tsx): the same set as
 * the list — the view's base (Today, Upcoming, My Tasks, Team, All tasks or a saved view), the workspace filter, every filter and the
 * search — with the dated tasks on the grid and the undated open ones in the "No date" tray. All tasks follows its Status (finished
 * tasks only when Status asks for them); the other bases are open tasks. Locked tasks are left out (their titles are withheld).
 */
object CalendarSet {
    fun of(
        tasks: List<Task>,
        list: TaskList,
        view: TaskView,
        ctx: TaskContext,
        everyone: Boolean,
        zone: ZoneId = ZoneId.systemDefault(),
    ): CalendarTasks {
        val today: LocalDate = ctx.today
        val filtered = view.filter(tasks.filter { !it.locked }, ctx, includeSearch = list == TaskList.All)
        val set: List<Task> = when (list) {
            TaskList.All -> when (view.status) {
                TaskStatusFilter.Open -> filtered.filter { !it.done }
                TaskStatusFilter.Done -> filtered.filter { it.done }
                TaskStatusFilter.Any -> filtered
            }
            TaskList.Team -> filtered.filter { !it.done }
            else -> TaskBuckets(filtered, ctx.me, today, zone) { ctx.details[it.id]?.createdBy }.list(list, everyone)
        }
        return CalendarTasks(CalendarGrid.byDay(set), CalendarGrid.undated(set.filter { !it.done }))
    }
}
