package com.notivelo.app.ui.workspace

import androidx.compose.runtime.Immutable
import com.notivelo.app.ui.settings.AccountController
import com.notivelo.core.ActivityEntry
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** The workspace's activity feed, newest first: the entries loaded so far and whether an older page may exist. */
@Immutable
data class ActivityState(
    val workspaceId: String? = null,
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val entries: List<ActivityEntry> = emptyList(),
    val more: Boolean = false,
    val loadingMore: Boolean = false,
)

object ActivityRules {
    const val PAGE = 50

    /** "Today", "Yesterday" or "Tuesday, 1 December" (the web's `dayLabel`). */
    fun dayLabel(iso: String, today: LocalDate, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): String {
        val day = try {
            Instant.parse(iso).atZone(zone).toLocalDate()
        } catch (e: Exception) {
            return ""
        }
        return when (day) {
            today -> "Today"
            today.minusDays(1) -> "Yesterday"
            else -> DateTimeFormatter.ofPattern("EEEE, d MMMM", locale).format(day)
        }
    }

    /** HH:mm of an instant in [zone]. */
    fun time(iso: String, zone: ZoneId = ZoneId.systemDefault()): String = try {
        DateTimeFormatter.ofPattern("HH:mm").format(Instant.parse(iso).atZone(zone))
    } catch (e: Exception) {
        ""
    }

    /** The entries in runs of one day, in the order given: the label, then its entries. */
    fun byDay(entries: List<ActivityEntry>, today: LocalDate, zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): List<Pair<String, List<ActivityEntry>>> {
        val out = mutableListOf<Pair<String, MutableList<ActivityEntry>>>()
        for (e in entries) {
            val label = dayLabel(e.createdAt, today, zone, locale)
            if (out.isEmpty() || out.last().first != label) out += label to mutableListOf(e)
            else out.last().second += e
        }
        return out
    }

    /** A page the tree still has, or a task, opens when tapped; the rest are just read. */
    fun clickable(e: ActivityEntry, pageIds: Set<String>) = (e.targetType == "page" && e.targetId in pageIds) || e.targetType == "task"

    /** Older entries after the ones shown; any already there are dropped. */
    fun append(shown: List<ActivityEntry>, older: List<ActivityEntry>): List<ActivityEntry> {
        val have = shown.map { it.id }.toSet()
        return shown + older.filter { it.id !in have }
    }
}

/** The feed's calls: the newest page, and older ones after the oldest id shown. */
internal class ActivityCalls(private val c: AccountController) {
    private fun activity(f: (ActivityState) -> ActivityState) = c.update { it.copy(activity = f(it.activity)) }

    fun load() {
        val ws = c.state.value.workspaceId ?: return
        c.run(
            "Could not load the activity.",
            { c.backend.activity(ws, ActivityRules.PAGE.toUInt(), null) },
            onError = { e ->
                activity { ActivityState(workspaceId = ws, failed = true) }
                c.fail(e, "Could not load the activity.")
            },
        ) { list ->
            if (c.state.value.workspaceId == ws) activity { ActivityState(workspaceId = ws, loaded = true, entries = list, more = list.size >= ActivityRules.PAGE) }
        }
    }

    fun loadOlder() {
        val ws = c.state.value.workspaceId ?: return
        val now = c.state.value.account.activity
        val oldest = now.entries.lastOrNull()?.id ?: return
        if (now.loadingMore || now.workspaceId != ws) return
        activity { it.copy(loadingMore = true) }
        c.run(
            "Could not load older activity.",
            { c.backend.activity(ws, ActivityRules.PAGE.toUInt(), oldest) },
            onError = { e ->
                activity { it.copy(loadingMore = false) }
                c.fail(e, "Could not load older activity.")
            },
        ) { list ->
            activity { it.copy(loadingMore = false, entries = ActivityRules.append(it.entries, list), more = list.size >= ActivityRules.PAGE) }
        }
    }
}
