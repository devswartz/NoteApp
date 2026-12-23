package com.notivelo.app.data

import com.notivelo.core.Task
import com.notivelo.core.TaskDetail
import java.time.LocalDate
import java.time.LocalTime
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import java.util.Locale

/** The task views (the web's Tasks sidebar; Team is not in the native preview). */
enum class TaskList(val title: String, val subtitle: String) {
    Today("Today", "What to do now: overdue and due today, assigned to you."),
    My("My Tasks", "Everything that’s yours, by notebook and page, dated or not."),
    Upcoming("Upcoming", "What’s coming: your tasks due from tomorrow through the next two weeks."),
    All("All tasks", "Every task in the workspace."),
    Team("Team", "Who’s working on what across the workspace."),
    ;

    /** The line under the title, for someone with [workspaces] workspaces. */
    fun subtitleFor(workspaces: Int): String = when {
        workspaces > 1 && this == My -> "Everything that’s yours, by workspace and page, dated or not."
        workspaces > 1 && this == All -> "Every task across your workspaces."
        workspaces > 1 && this == Team -> "Who’s working on what across your workspaces."
        else -> subtitle
    }
}

/** The bottom tabs (phone) and rail buttons (tablet). */
enum class Tab { Notes, Tasks, Search }

enum class DueTone { Overdue, Today, Soon, Later }

/** Dates as the web words them (LOOK.md 6): Today, Tomorrow, Yesterday, weekday names within 6 days, else "30 Nov". */
object Due {
    private val uk = Locale.UK

    fun date(s: String?): LocalDate? = try {
        if (s.isNullOrEmpty()) null else LocalDate.parse(s)
    } catch (e: Exception) {
        null
    }

    /** Days from [today] (negative: past). */
    fun days(s: String?, today: LocalDate): Int? = date(s)?.let { (it.toEpochDay() - today.toEpochDay()).toInt() }

    fun fmt(d: LocalDate, pattern: String): String = DateTimeFormatter.ofPattern(pattern, uk).format(d)

    /** A task time ("15:00") in the locale's format: "3:00 PM" in the US, "15:00" in the UK (the web's `formatTime`). */
    fun time(t: String?, locale: Locale = Locale.getDefault()): String? {
        if (t.isNullOrEmpty()) return null
        return try {
            DateTimeFormatter.ofLocalizedTime(FormatStyle.SHORT).withLocale(locale).format(LocalTime.parse(t))
        } catch (e: Exception) {
            t
        }
    }

    fun words(s: String?, time: String?, today: LocalDate, locale: Locale = Locale.getDefault()): String? {
        val d = date(s) ?: return null
        val n = days(s, today) ?: return null
        val w = when {
            n == 0 -> "Today"
            n == 1 -> "Tomorrow"
            n == -1 -> "Yesterday"
            n in 2..6 -> fmt(d, "EEEE")
            d.year == today.year -> fmt(d, "d MMM")
            else -> fmt(d, "d MMM yyyy")
        }
        return if (time.isNullOrEmpty()) w else "$w ${time(time, locale)}"
    }

    /** Overdue danger, today success, within 6 days warn, later text-2. */
    fun tone(s: String?, today: LocalDate): DueTone {
        val n = days(s, today) ?: return DueTone.Later
        return when {
            n < 0 -> DueTone.Overdue
            n == 0 -> DueTone.Today
            n <= 6 -> DueTone.Soon
            else -> DueTone.Later
        }
    }
}

/**
 * The task lists' contents and counts, as the web's Tasks views (`inBase`, `baseCount`): only open tasks, with those on locked pages (their text withheld);
 * Today = [meId]'s and due today or earlier; Upcoming = [meId]'s and due from tomorrow to 14 days on (overdue and today are
 * Today's); My Tasks = [meId]'s; All = everything open.
 */
class TaskBuckets(
    tasks: List<Task>,
    private val meId: String?,
    private val today: LocalDate,
    /** Who made a task (its details): an unassigned task is its maker's. No default, so that no caller forgets it. */
    private val createdBy: (Task) -> String?,
) {
    private val open = tasks.filter { !it.done }
    private val mine = open.filter { CalendarGrid.isMine(it, meId, createdBy(it)) }

    val overdue: Int get() = mine.count { (Due.days(it.dueDate, today) ?: 0) < 0 && it.dueDate != null }

    /** [everyone]: Upcoming for everyone's tasks instead of only yours. */
    fun list(l: TaskList, everyone: Boolean = false): List<Task> = when (l) {
        TaskList.Today -> mine.filter { it.dueDate != null && (Due.days(it.dueDate, today) ?: 1) <= 0 }
        TaskList.My -> mine
        TaskList.Upcoming -> (if (everyone) open else mine).filter { t -> Due.days(t.dueDate, today)?.let { it in 1..UPCOMING_DAYS } ?: false }
        TaskList.All -> open
        TaskList.Team -> open
    }

    /** The count beside a view in the sidebar (All has none): the rows the view shows (a subtask folded under its listed parent is not one). */
    fun count(l: TaskList): Int = when (l) {
        TaskList.All, TaskList.Team -> 0
        else -> ownRows(list(l)).size
    }

    companion object {
        /** Upcoming reaches this many days past today. */
        const val UPCOMING_DAYS = 14

        /** [rows] without the undated subtasks whose parent is one of them: those show folded under it (the web's `ownRows`). */
        fun ownRows(rows: List<Task>): List<Task> = TaskModelRules.visible(rows, rows.mapTo(HashSet()) { it.id })
    }
}

/** The task list as the user ticks one: the task with `done` flipped (the core sets `completedAt` on the server). */
fun List<Task>.withDone(id: String, done: Boolean, completedAt: String?): List<Task> =
    map { if (it.id == id) it.copy(done = done, completedAt = if (done) completedAt else null) else it }

/** The full records after the viewer's own change turned [before] into [after]: a task just ticked was finished by [me] (Done today counts it at once). */
fun Map<String, TaskDetail>.ticked(before: List<Task>, after: List<Task>, me: String?): Map<String, TaskDetail> {
    val was = before.associate { it.id to it.done }
    val changed = after.mapNotNull { t ->
        val d = this[t.id]
        if (d == null || was[t.id] == null || was[t.id] == t.done) null
        else t.id to d.copy(done = t.done, completedAt = t.completedAt, completedBy = if (t.done) me else null)
    }
    return if (changed.isEmpty()) this else this + changed
}
