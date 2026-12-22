package com.notivelo.app.ui.tasks

import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.CalendarTasks
import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.core.Task

/**
 * Tasks shown as a calendar (docs/rewrite/tasks-workspaces-calendar.md §4 Calendar; the web's tasks/CalendarView.tsx): the same set as
 * the list — the view's base (Today, Upcoming, My Tasks, Team, All tasks or a saved view), the workspace filter, every filter and the
 * search — with the dated tasks on the grid and the undated open ones in the "No date" tray. Finished tasks are on it when Completed is
 * on or Status asks for them. Locked tasks are left out (their titles are withheld).
 */
object CalendarSet {
    fun of(
        tasks: List<Task>,
        list: TaskList,
        view: TaskView,
        ctx: TaskContext,
        everyone: Boolean,
    ): CalendarTasks {
        val open = if (view.status == TaskStatusFilter.Done) emptyList() else ViewContents.open(tasks, list, view, ctx, everyone)
        val done = if (!ViewContents.showsCompleted(view)) emptyList() else {
            // By the view's own days, a finished task is where it was due; the calendar has no "finished today".
            val base = TaskBuckets(tasks.map { if (it.done) it.copy(done = false) else it }, ctx.me, ctx.today) { ctx.details[it.id]?.createdBy }.list(list, everyone).mapTo(HashSet()) { it.id }
            ViewContents.conditions(view, list, everyone).filter(tasks.filter { it.done && it.id in base }, ctx, includeSearch = true)
        }
        val set = open + done
        return CalendarTasks(CalendarGrid.byDay(set), CalendarGrid.undated(set.filter { !it.done }))
    }
}
