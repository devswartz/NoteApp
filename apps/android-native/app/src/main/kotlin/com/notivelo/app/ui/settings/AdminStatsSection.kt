package com.notivelo.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.core.AdminStats
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * Settings > Admin stats: [admin] once the server said this user runs it (asked when Settings opens; any failure hides the
 * section), the last numbers read, a read in flight, and the line to show when the last read failed.
 */
@Immutable
data class AdminStatsState(
    val admin: Boolean = false,
    val loading: Boolean = false,
    val stats: AdminStats? = null,
    val error: String? = null,
)

/** How the numbers read on screen. */
object AdminStatsRules {
    /** "3 d 4 h", "4 h 12 min" or "12 min". */
    fun uptime(seconds: ULong): String {
        val s = seconds.toLong()
        val d = s / 86_400
        val h = (s % 86_400) / 3_600
        val m = (s % 3_600) / 60
        return when {
            d > 0 -> "$d d $h h"
            h > 0 -> "$h h $m min"
            else -> "$m min"
        }
    }

    /** A count with thousands separators: "12,345". */
    fun count(n: ULong): String = String.format(Locale.US, "%,d", n.toLong())

    /** Bytes as MB (10^6 bytes), one decimal: "12.3 MB". */
    fun megabytes(bytes: ULong): String = String.format(Locale.US, "%.1f MB", bytes.toDouble() / 1_000_000.0)

    /** Milliseconds, one decimal: "4.2 ms". */
    fun ms(value: Double): String = String.format(Locale.US, "%.1f ms", value)

    /** The counters' start in local time ("2 Dec 2026, 14:05"), or the server's text when it is not an ISO instant. */
    fun since(iso: String, zone: ZoneId = ZoneId.systemDefault()): String = try {
        DateTimeFormatter.ofPattern("d MMM yyyy, HH:mm", Locale.US).withZone(zone).format(Instant.parse(iso))
    } catch (e: Exception) {
        iso
    }

    /** The error line under Refresh. */
    fun error(e: Exception): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        is BackendError.Other -> e.message?.takeIf { it.isNotBlank() } ?: "Could not load the server stats."
        else -> "Could not load the server stats."
    }

    /** The label and value rows of each card, in order. */
    fun groups(s: AdminStats): List<Pair<String, List<Pair<String, String>>>> = listOf(
        "Server" to listOf(
            "Version" to s.version,
            "Uptime" to uptime(s.uptimeSeconds),
            "Memory (RSS)" to "${count(s.memoryRssMb)} MB",
            "Memory (heap used)" to "${count(s.memoryHeapUsedMb)} MB",
            "Database size" to megabytes(s.dbBytes),
        ),
        "Content" to listOf(
            "Users" to count(s.users),
            "Workspaces" to count(s.workspaces),
            "Notebooks" to count(s.notebooks),
            "Pages" to count(s.pages),
            "Open tasks" to count(s.tasksOpen),
            "Done tasks" to count(s.tasksDone),
            "Signed-in devices" to count(s.activeSessions),
        ),
        "Live" to listOf(
            "Open pages" to count(s.collabOpenPages),
            "Page connections" to count(s.collabConnections),
            "Event users" to count(s.eventUsers),
            "Event sockets" to count(s.eventSockets),
            "Sync updates" to "${count(s.syncUpdates)} (${megabytes(s.syncUpdateBytes)})",
            "Saves" to count(s.syncSaves),
            "Slowest apply" to ms(s.syncApplyMsMax),
            "Slowest save" to ms(s.syncSaveMsMax),
            "Largest page" to megabytes(s.syncDocBytesMax),
        ),
        "Requests" to listOf(
            "Since" to since(s.requestsSince),
            "Total" to count(s.requestsTotal),
            "Health checks" to count(s.healthChecks),
        ) + s.requestsByStatus.map { "${it.status} responses" to count(it.count) } + listOf(
            "Response time p50" to "${count(s.latencyP50Ms)} ms",
            "Response time p95" to "${count(s.latencyP95Ms)} ms",
            "Response time p99" to "${count(s.latencyP99Ms)} ms",
            "Samples" to count(s.latencySamples),
        ),
    )
}

/** The calls behind Settings > Admin stats, written onto the controller's state. */
internal class AdminStatsCalls(private val c: AccountController) {
    private fun admin(f: (AdminStatsState) -> AdminStatsState) = c.update { it.copy(adminStats = f(it.adminStats)) }

    /** Asks the server whether this user runs it. Not an admin, or any failure: the section stays hidden, nothing is said. */
    fun check() {
        c.run(
            "",
            { c.backend.isServerAdmin() },
            onError = { _ -> admin { AdminStatsState() } },
        ) { yes ->
            admin { if (yes) it.copy(admin = true) else AdminStatsState() }
        }
    }

    fun load() {
        if (c.state.value.account.adminStats.loading) return
        admin { it.copy(loading = true, error = null) }
        c.run(
            "Could not load the server stats.",
            { c.backend.serverAdminStats() },
            onError = { e ->
                admin { it.copy(loading = false, error = AdminStatsRules.error(e)) }
                if (e is BackendError.SignedOut) c.fail(e, "Could not load the server stats.")
            },
        ) { s ->
            admin { it.copy(loading = false, stats = s, error = null) }
        }
    }
}

/** Settings > Admin stats (server admins only): the server's health and usage in four cards, read again with Refresh. */
@Composable
internal fun AdminStatsSection(state: AppState, actions: ShellActions) {
    val a = state.account.adminStats
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(Unit) { actions.account.loadAdminStats() }
    val stats = a.stats
    if (stats == null) {
        SettingsCard {
            WText(if (a.loading || a.error == null) "Loading…" else a.error, 14f * k, p.textMuted, lineHeight = 1.45f, maxLines = 3)
            if (!a.loading && a.error != null) {
                Box(Modifier.padding(top = 12.dp))
                SettingsButton("Try again", actions.account::loadAdminStats)
            }
        }
        return
    }
    Row(
        Modifier.fillMaxWidth().padding(bottom = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        SettingsButton("Refresh", actions.account::loadAdminStats, enabled = !a.loading, icon = Ic.rotateCw)
        val line = when {
            a.loading -> "Loading…"
            a.error != null -> a.error
            else -> null
        }
        if (line != null) {
            WText(line, 13f * k, if (a.error != null && !a.loading) p.danger else p.textMuted, Modifier.weight(1f), lineHeight = 1.4f, maxLines = 3)
        }
    }
    for ((title, rows) in AdminStatsRules.groups(stats)) {
        SettingsCard(title = title) {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                for ((label, value) in rows) StatRow(label, value)
            }
        }
    }
}

/** One number: the label at the left, the value at the right. */
@Composable
private fun StatRow(label: String, value: String) {
    val p = pal()
    val k = bodyScale()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
        WText(label, 14f * k, p.text2, Modifier.weight(1f), lineHeight = 1.3f, maxLines = 2)
        WText(value, 14f * k, p.text, weight = 500, lineHeight = 1.3f, align = TextAlign.End)
    }
}
