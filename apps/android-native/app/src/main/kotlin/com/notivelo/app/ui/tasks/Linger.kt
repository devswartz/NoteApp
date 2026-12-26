package com.notivelo.app.ui.tasks

import com.notivelo.core.Task

/**
 * A task ticked a moment ago keeps its row on the Tasks lists, dimmed, before it leaves the open tasks (the web's `lingering`:
 * `toggleTask` in store/tasks.ts, `visibleOpen` in lib/taskViews.ts, `.task-row.is-lingering`).
 */
object Linger {
    /** How long the ticked row stays (the web's 1400 ms). */
    const val MILLIS = 1400L

    /** The row's opacity while it stays (the web's 0.55). */
    const val ALPHA = 0.55f

    /** The tasks as the open lists read them: a finished task that lingers counts as open, so it keeps its group and its place. */
    fun asOpen(tasks: List<Task>, lingering: Set<String>): List<Task> =
        if (lingering.isEmpty() || tasks.none { it.done && it.id in lingering }) tasks
        else tasks.map { if (it.done && it.id in lingering) it.copy(done = false) else it }

    /** The row to draw for a listed task: a lingering one is drawn finished, which it is. */
    fun drawn(task: Task, lingering: Set<String>): Task = if (!task.done && task.id in lingering) task.copy(done = true) else task
}
