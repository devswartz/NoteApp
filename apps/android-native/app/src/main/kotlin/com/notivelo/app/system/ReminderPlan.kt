package com.notivelo.app.system

import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.Due
import com.notivelo.core.Task
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId

/**
 * One local reminder the system will show: a reminder of a task (its [id] is the core's reminder id; a snoozed one has
 * [SNOOZED] after it), when it fires ([atMs], epoch ms) and what the notification says. Planned from the core's
 * `taskReminders` (`nextFireAt`), as Windows' ReminderToasts: Android has no push here (that needs Firebase), so the
 * app hands the next few reminders to AlarmManager whenever the task list changes.
 */
data class PlannedReminder(
    val id: String,
    val taskId: String,
    val workspaceId: String,
    val title: String,
    val dueDate: String?,
    val dueTime: String?,
    val locked: Boolean,
    val atMs: Long,
)

/** The pure rules of local reminders (JVM-tested in ReminderPlanTest). */
object ReminderPlan {
    /** How many alarms are handed to the system at once (the rest follow when the app plans again). */
    const val MAX_ALARMS = 20

    /** How many tasks' reminders are read per plan (each is a call to the server). */
    const val MAX_TASKS = 60

    const val SNOOZED = "~s"

    /** The snooze choices of the notification (as the push reminders' `SnoozeReceiver`): label and option. */
    val snoozeOptions = listOf("10 min" to "10m", "1 hour" to "1h", "Tomorrow" to "tomorrow")

    /** Tasks whose reminders to read: mine as the task lists have it (assigned to [meId], or unassigned and made by [meId]), open, with a due date (a reminder without one never fires), soonest first. */
    fun tasksToRead(tasks: List<Task>, meId: String?, max: Int = MAX_TASKS, createdBy: (Task) -> String?): List<Task> =
        tasks.filter { !it.done && it.dueDate != null && CalendarGrid.isMine(it, meId, createdBy(it)) }
            .sortedWith(compareBy({ it.dueDate }, { it.dueTime ?: "99" }))
            .take(max)

    /** What goes to the system: in the future, soonest first, at most [max]. */
    fun next(all: List<PlannedReminder>, nowMs: Long, max: Int = MAX_ALARMS): List<PlannedReminder> =
        all.filter { it.atMs > nowMs }.sortedBy { it.atMs }.take(max)

    /** A plan kept while the server can't be asked: without reminders of tasks that are now done or gone. */
    fun keepOpen(plan: List<PlannedReminder>, tasks: List<Task>): List<PlannedReminder> {
        val open = tasks.filter { !it.done }.map { it.id }.toSet()
        return plan.filter { it.taskId in open }
    }

    /** What stays planned for open unassigned tasks whose maker isn't known yet (the list came from the offline store, without details). */
    fun keepUnsure(plan: List<PlannedReminder>, tasks: List<Task>, known: (Task) -> Boolean): List<PlannedReminder> {
        val unsure = tasks.filter { !it.done && it.assigneeId == null && !known(it) }.map { it.id }.toSet()
        return plan.filter { it.taskId in unsure }
    }

    fun parseInstant(s: String?): Long? = if (s.isNullOrEmpty()) null else try { Instant.parse(s).toEpochMilli() } catch (e: Exception) { null }

    /** When a snoozed reminder comes back: in 10 minutes, in an hour, or tomorrow at 09:00 local time. Null for an unknown option. */
    fun snoozeAt(option: String, nowMs: Long, zone: ZoneId): Long? = when (option) {
        "10m" -> nowMs + 10 * 60_000L
        "1h" -> nowMs + 60 * 60_000L
        "tomorrow" -> Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate().plusDays(1).atTime(LocalTime.of(9, 0)).atZone(zone).toInstant().toEpochMilli()
        else -> null
    }

    /** The reminder a snooze makes (one per original reminder: snoozing again replaces it). */
    fun snoozed(r: PlannedReminder, atMs: Long): PlannedReminder = r.copy(id = baseId(r.id) + SNOOZED, atMs = atMs)

    fun baseId(id: String): String = id.removeSuffix(SNOOZED)

    /** The notification's title: the task's, withheld on a locked page and while the app lock is on (as the Today widget). */
    fun shownTitle(r: PlannedReminder, appLock: Boolean): String = when {
        r.locked -> "A task on a locked page"
        appLock -> "Task reminder"
        else -> r.title.ifBlank { "Untitled task" }
    }

    /** The notification's text: when the task is due ("Due Today 14:00"), or "Reminder". */
    fun body(r: PlannedReminder, today: LocalDate): String = Due.words(r.dueDate, r.dueTime, today)?.let { "Due $it" } ?: "Reminder"

    /** The app link that opens the task (DeepLink: /w/<workspace>/tasks/today?task=<id>). */
    fun taskLink(workspaceId: String, taskId: String): String = "notivelo://w/${enc(workspaceId)}/tasks/today?task=${enc(taskId)}"

    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    /** A stable positive number for a reminder: its notification id. */
    fun number(id: String): Int = (baseId(id).hashCode() and 0x3fffffff) + 1000

    // The plan is kept in the app's preferences (boot reschedules from it): records split by RS, fields by US.
    private const val RS = '\u001E'
    private const val US = '\u001F'

    private fun clean(s: String?) = s.orEmpty().filter { it != RS && it != US }

    fun encode(plan: List<PlannedReminder>): String = plan.joinToString(RS.toString()) { r ->
        listOf(clean(r.id), clean(r.taskId), clean(r.workspaceId), clean(r.title), clean(r.dueDate), clean(r.dueTime), if (r.locked) "1" else "0", r.atMs.toString())
            .joinToString(US.toString())
    }

    fun decode(s: String?): List<PlannedReminder> {
        if (s.isNullOrEmpty()) return emptyList()
        return s.split(RS).mapNotNull { rec ->
            val f = rec.split(US)
            if (f.size != 8) return@mapNotNull null
            val at = f[7].toLongOrNull() ?: return@mapNotNull null
            PlannedReminder(f[0], f[1], f[2], f[3], f[4].ifEmpty { null }, f[5].ifEmpty { null }, f[6] == "1", at)
        }
    }
}
