package com.notivelo.app.data

import androidx.compose.runtime.Immutable
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskTeam
import java.time.LocalDate
import java.time.format.TextStyle
import java.util.Locale

enum class CalendarMode { Month, Week }

/** The calendar's Status (the web's shared Status filter): Open, Completed or All. Undated tasks are always open ones. */
enum class CalendarStatus(val label: String) { Open("Open"), Done("Completed"), All("All") }

/** The Calendar view: month or week, the day it is on (none: today), and whose tasks it shows. */
@Immutable
data class CalendarState(
    val mode: CalendarMode = CalendarMode.Month,
    val cursor: String? = null,
    val everyone: Boolean = false,
    val status: CalendarStatus = CalendarStatus.Open,
    /** Tasks with any of these tags (none: no tag filter). */
    val tags: Set<String> = emptySet(),
    /** A team (its subteams included), [NO_TEAM] for tasks without one, none: every team. */
    val team: String? = null,
)

/** [CalendarState.team] for tasks without a team. */
const val NO_TEAM = "none"

/** What the calendar draws: the dated tasks by day (earliest, then priority) and the "No date" tray. */
class CalendarTasks(val byDay: Map<String, List<Task>>, val undated: List<Task>)

/** The day grids and task buckets of the web's `CalendarView` (weeks start on Monday). */
object CalendarGrid {
    private val uk = Locale.UK

    /** The Monday on or before [d]. */
    fun weekStart(d: LocalDate): LocalDate = d.minusDays((d.dayOfWeek.value - 1).toLong())

    /** The 42 days (six weeks, Monday first) shown for the month containing [d]. */
    fun monthGrid(d: LocalDate): List<LocalDate> {
        val start = weekStart(d.withDayOfMonth(1))
        return List(42) { start.plusDays(it.toLong()) }
    }

    fun weekDays(d: LocalDate): List<LocalDate> {
        val start = weekStart(d)
        return List(7) { start.plusDays(it.toLong()) }
    }

    fun days(d: LocalDate, mode: CalendarMode): List<LocalDate> = if (mode == CalendarMode.Month) monthGrid(d) else weekDays(d)

    /** A week or a month before (n = -1) or after (n = 1); a month steps to its first day. */
    fun step(d: LocalDate, mode: CalendarMode, n: Int): LocalDate =
        if (mode == CalendarMode.Week) d.plusWeeks(n.toLong()) else d.withDayOfMonth(1).plusMonths(n.toLong())

    /** "November 2026", or "16 Nov – 22 Nov, 2026" for a week. */
    fun title(d: LocalDate, mode: CalendarMode): String {
        if (mode == CalendarMode.Month) return Due.fmt(d, "MMMM yyyy")
        val w = weekDays(d)
        return Due.fmt(w.first(), "d MMM") + " – " + Due.fmt(w.last(), "d MMM") + ", " + w.last().year
    }

    /** Mon, Tue, ... */
    val weekdays: List<String> = (1..7).map { java.time.DayOfWeek.of(it).getDisplayName(TextStyle.SHORT, uk) }

    /** "Saturday 21 Nov" for the phone's week list. */
    fun dayLabel(d: LocalDate): String = Due.fmt(d, "EEEE d MMM")

    private val order = compareBy<Task>({ it.dueDate ?: "9999" }, { it.dueTime ?: "99" }, { it.priority.toInt() }, { it.createdAt })

    /** What the calendar shows: open tasks, [mine] only unless [everyone]; and the dated ones by day (earliest, then priority). */
    fun scope(tasks: List<Task>, everyone: Boolean, mine: (Task) -> Boolean): List<Task> =
        tasks.filter { !it.done && !it.locked && (everyone || mine(it)) }

    fun byDay(tasks: List<Task>): Map<String, List<Task>> = tasks.filter { it.dueDate != null }.sortedWith(order).groupBy { it.dueDate!! }

    /** The "No date" tray: by priority, then creation. */
    fun undated(tasks: List<Task>): List<Task> = tasks.filter { it.dueDate == null }.sortedWith(compareBy({ it.priority.toInt() }, { it.createdAt }))

    /** The change that drops a task on [day], or on "No date" (null): a new date keeps its time, no date drops both. */
    fun moveTo(day: LocalDate?): TaskChanges = if (day != null) TaskChanges(dueDate = day.toString()) else TaskChanges(clearDueDate = true, clearDueTime = true)

    /** Week of the cursor containing [d] as the cursor of a day tapped in the month. */
    fun parse(s: String?, fallback: LocalDate): LocalDate = Due.date(s) ?: fallback

    /** The web's `isMine`: assigned to [me], or unassigned and created by [me] (a personal to-do). */
    fun isMine(t: Task, me: String?, createdBy: String?): Boolean =
        me != null && (t.assigneeId == me || (t.assigneeId == null && createdBy == me))

    /**
     * The web's `CalendarView` lists: dated tasks of the Status (Open, Completed, All) and undated open ones, Mine (assigned
     * to me or my unassigned to-dos) unless [CalendarState.everyone]. Locked tasks are left out (their titles are withheld).
     */
    fun visible(tasks: List<Task>, state: CalendarState, me: String?, details: Map<String, TaskDetail>, teams: List<TaskTeam>): CalendarTasks {
        // The team and all its subteams, however deep (Mac audit 69).
        val scope = state.team?.takeIf { it != NO_TEAM }?.let { id ->
            val all = mutableSetOf(id)
            var grew = true
            while (grew) {
                val more = teams.filter { t -> t.parentId?.let { pid -> pid in all } == true && t.id !in all }.map { it.id }
                grew = all.addAll(more)
            }
            all
        }
        val inScope = { t: Task ->
            val team = details[t.id]?.teamId
            !t.locked && (state.everyone || isMine(t, me, details[t.id]?.createdBy)) &&
                (state.tags.isEmpty() || t.tagIds.any { it in state.tags }) &&
                (state.team == null || (if (state.team == NO_TEAM) team == null else team != null && scope!!.contains(team)))
        }
        val dated = tasks.filter { t ->
            t.dueDate != null && inScope(t) && when (state.status) {
                CalendarStatus.Open -> !t.done
                CalendarStatus.Done -> t.done
                CalendarStatus.All -> true
            }
        }
        return CalendarTasks(byDay(dated), undated(tasks.filter { it.dueDate == null && !it.done && inScope(it) }))
    }

    /** The days the mini month marks with a dot: any open task is due then. */
    fun busyDays(tasks: List<Task>): Set<String> = tasks.filter { !it.done && it.dueDate != null }.mapNotNull { it.dueDate }.toSet()

    /** The cursor value for showing [d]: today is stored as none (as the web drops `?d=`). */
    fun cursorFor(d: LocalDate, today: LocalDate): String? = if (d == today) null else d.toString()

    /** A chip's time in the locale's format (the web's `formatTime`): "9:30 AM" in the US, "09:30" in the UK. */
    fun time(t: String?, locale: java.util.Locale = java.util.Locale.getDefault()): String? = t?.takeIf { it.length >= 4 }?.let { Due.time(it, locale) }

    /** A month chip list shows this many, then "+N more". */
    const val MONTH_LIMIT = 4
}
