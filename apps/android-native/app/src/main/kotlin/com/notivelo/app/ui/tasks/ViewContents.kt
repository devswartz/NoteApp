package com.notivelo.app.ui.tasks

import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.Due
import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.core.Task
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId

/**
 * What a task view shows, for the list on screen, its counts, print and the calendar alike (the web's `useViewModel` and
 * `CompletedList`): the open tasks of its base in groups, and the finished ones when Completed is on or Status asks for them.
 */
class ViewContents(
    /** The open tasks in their groups; empty groups are not listed. */
    val blocks: List<TaskBlock>,
    /** The finished tasks, latest first; null when the view does not show them. */
    val completed: List<Task>?,
) {
    /** The open tasks on screen, in order. */
    val ids: List<String> get() = blocks.flatMap { b -> b.tasks.map { it.id } }

    companion object {
        /** Whose tasks the list holds is fixed ("you"), so an Assignee condition has nothing to add there. */
        fun ownOnly(list: TaskList, everyone: Boolean = false): Boolean = when (list) {
            TaskList.Today, TaskList.My -> true
            TaskList.Upcoming -> !everyone
            TaskList.All, TaskList.Team -> false
        }

        /** The conditions of [view] that count in [list]. */
        fun conditions(view: TaskView, list: TaskList, everyone: Boolean = false): TaskView =
            if (ownOnly(list, everyone)) view.cleared(FilterKind.Assignee) else view

        /** The open tasks of [list] that pass [view]'s conditions and search, subtasks that fold under a listed parent included. */
        fun open(tasks: List<Task>, list: TaskList, view: TaskView, ctx: TaskContext, everyone: Boolean = false): List<Task> =
            conditions(view, list, everyone).filter(
                TaskBuckets(tasks, ctx.me, ctx.today) { ctx.details[it.id]?.createdBy }.list(list, everyone), ctx, includeSearch = true,
            )

        /** The finished tasks of [list] that pass [view]'s conditions and search, latest first: Today those finished today, Upcoming those due in its days. */
        fun completed(tasks: List<Task>, list: TaskList, view: TaskView, ctx: TaskContext, zone: ZoneId, everyone: Boolean = false): List<Task> {
            fun mine(t: Task) = CalendarGrid.isMine(t, ctx.me, ctx.details[t.id]?.createdBy)
            val from = ctx.today.plusDays(1).toString()
            val to = ctx.today.plusDays(TaskBuckets.UPCOMING_DAYS.toLong()).toString()
            val done = tasks.filter { t ->
                t.done && t.completedAt != null && when (list) {
                    TaskList.Today -> mine(t) && completedOn(t, zone) == ctx.today
                    TaskList.Upcoming -> (everyone || mine(t)) && t.dueDate?.let { it in from..to } == true
                    TaskList.My -> mine(t)
                    TaskList.All, TaskList.Team -> true
                }
            }
            return conditions(view, list, everyone).filter(done, ctx, includeSearch = true).sortedByDescending { it.completedAt }
        }

        /** The day a task was finished, here. */
        fun completedOn(t: Task, zone: ZoneId): LocalDate? = try {
            t.completedAt?.let { Instant.parse(it).atZone(zone).toLocalDate() }
        } catch (e: Exception) {
            null
        }

        /** Finished rows drawn at a time (the web's page of finished tasks). */
        const val COMPLETED_PAGE = 100

        /** Finished tasks (latest first) under the day they were finished: Today, Yesterday, else its date. */
        fun byDay(done: List<Task>, today: LocalDate, zone: ZoneId): List<Pair<String, List<Task>>> =
            done.groupBy { completedOn(it, zone) }.map { (d, rows) ->
                when (d) {
                    null -> ""
                    today -> "Today"
                    today.minusDays(1) -> "Yesterday"
                    else -> Due.fmt(d, "EEE d MMM")
                } to rows
            }

        /** Whether [view] shows finished tasks: Completed is on, or Status is Completed or All. */
        fun showsCompleted(view: TaskView): Boolean = view.showCompleted || view.status != TaskStatusFilter.Open

        /** [fold]: undated subtasks of a listed parent have no row of their own (they fold under it). [lingering]: the tasks ticked a moment ago. */
        fun of(
            tasks: List<Task>,
            list: TaskList,
            view: TaskView,
            ctx: TaskContext,
            zone: ZoneId,
            everyone: Boolean = false,
            order: List<String> = view.order,
            fold: Boolean = true,
            lingering: Set<String> = emptySet(),
        ): ViewContents {
            // A task ticked a moment ago is still among the open ones (Linger.kt); Completed lists it too, as on the web.
            val open = if (view.status == TaskStatusFilter.Done) emptyList() else open(Linger.asOpen(tasks, lingering), list, view, ctx, everyone)
            val rows = if (fold) TaskBuckets.ownRows(open) else open
            return ViewContents(
                blocks = if (rows.isEmpty()) emptyList() else TaskView.grouped(rows, view.group, view.sort, ctx, order),
                completed = if (showsCompleted(view)) completed(tasks, list, view, ctx, zone, everyone) else null,
            )
        }
    }
}
