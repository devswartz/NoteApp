package com.notivelo.app.system

import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.core.Task
import java.time.LocalDate

/** One row of the Today widget. [path] is the app link that opens the task. */
data class TodayItem(val id: String, val title: String, val time: String?, val overdue: Boolean, val path: String)

/**
 * What the Today widget and the app icon's badge show: my open tasks due today or overdue (the Today list), as today's
 * app's `widgetSnapshot` and Apple's TodayWidgetFeed. With the app lock on, only the count, never titles.
 */
data class TodaySnapshot(
    val signedIn: Boolean,
    val locked: Boolean,
    /** The day it was made (YYYY-MM-DD): on a later day every row reads as overdue. */
    val date: String,
    val total: Int,
    /** The app link of the Today list. */
    val path: String?,
    val items: List<TodayItem>,
)

object TodayFeed {
    /** Rows the widget has room for. */
    const val ROWS = 5

    fun signedOut(today: LocalDate) = TodaySnapshot(false, false, today.toString(), 0, null, emptyList())

    fun build(tasks: List<Task>, meId: String?, workspaceId: String, appLock: Boolean, today: LocalDate, createdBy: (Task) -> String?): TodaySnapshot {
        val due = TaskBuckets(tasks, meId, today, createdBy = createdBy).list(TaskList.Today)
            .sortedWith(compareBy({ it.dueDate.orEmpty() }, { it.dueTime ?: "99" }, { it.priority.toInt() }, { it.createdAt }))
        val base = "notivelo://w/${enc(workspaceId)}/tasks/today"
        val items = if (appLock) emptyList() else due.take(ROWS).map { t ->
            TodayItem(t.id, t.title.take(200), t.dueTime, (t.dueDate ?: today.toString()) < today.toString(), "$base?task=${enc(t.id)}")
        }
        return TodaySnapshot(true, appLock, today.toString(), due.size, base, items)
    }

    /** A widget row: an open circle, the title, then Overdue or the time. */
    fun rowText(item: TodayItem, snap: TodaySnapshot, today: LocalDate, locale: java.util.Locale = java.util.Locale.getDefault()): String {
        val stale = snap.date != today.toString()
        val suffix = when {
            item.overdue || stale -> "  · Overdue"
            item.time != null -> "  · ${com.notivelo.app.data.Due.time(item.time, locale)}"
            else -> ""
        }
        return "○  ${item.title.ifBlank { "Untitled task" }}$suffix"
    }

    /** The line where there are no rows: sign in, locked, or all clear. */
    fun emptyText(snap: TodaySnapshot): String = when {
        !snap.signedIn -> "Open the app to sign in"
        snap.locked -> "🔒 Locked"
        else -> "All clear"
    }

    private fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")

    // Stored in the app's preferences for the widget: header and items split by RS, fields by US.
    private const val RS = '\u001E'
    private const val US = '\u001F'
    private fun clean(s: String?) = s.orEmpty().filter { it != RS && it != US }

    fun encode(s: TodaySnapshot): String {
        val head = listOf(if (s.signedIn) "1" else "0", if (s.locked) "1" else "0", s.date, s.total.toString(), clean(s.path)).joinToString(US.toString())
        val rows = s.items.map { i -> listOf(clean(i.id), clean(i.title), clean(i.time), if (i.overdue) "1" else "0", clean(i.path)).joinToString(US.toString()) }
        return (listOf(head) + rows).joinToString(RS.toString())
    }

    fun decode(s: String?): TodaySnapshot? {
        if (s.isNullOrEmpty()) return null
        val recs = s.split(RS)
        val h = recs[0].split(US)
        if (h.size != 5) return null
        val items = recs.drop(1).mapNotNull { r ->
            val f = r.split(US)
            if (f.size != 5) null else TodayItem(f[0], f[1], f[2].ifEmpty { null }, f[3] == "1", f[4])
        }
        return TodaySnapshot(h[0] == "1", h[1] == "1", h[2], h[3].toIntOrNull() ?: 0, h[4].ifEmpty { null }, items)
    }
}
