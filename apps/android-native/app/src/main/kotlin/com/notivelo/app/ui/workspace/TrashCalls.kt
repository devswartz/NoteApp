package com.notivelo.app.ui.workspace

import androidx.compose.runtime.Immutable
import com.notivelo.app.ui.settings.AccountController
import com.notivelo.core.TrashEntry
import com.notivelo.core.TrashKind
import kotlinx.coroutines.flow.update
import java.time.Duration
import java.time.Instant

/** The workspace's Trash, loaded when its settings section opens. [busy] is the key of the entry being restored or deleted (or "all" for Empty Trash). */
@Immutable
data class TrashState(
    val workspaceId: String? = null,
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val entries: List<TrashEntry> = emptyList(),
    val busy: String? = null,
)

object TrashRules {
    fun key(e: TrashEntry) = "${e.kind}:${e.id}"

    fun title(e: TrashEntry) = e.name.ifBlank { "Untitled" }

    /** Only owners and admins empty the Trash. */
    fun canEmpty(role: String?) = role == "owner" || role == "admin"

    private fun plural(n: Int, one: String) = "$n $one" + if (n == 1) "" else "s"

    /** The line under a name: where it was, what went with it, who deleted it when, and when it goes for good (the web's `describe`). */
    fun describe(e: TrashEntry, now: Instant): String {
        val parts = mutableListOf<String>()
        if (e.path.isNotBlank()) parts += "from ${e.path}"
        if (e.kind != TrashKind.PAGE) {
            val bits = listOfNotNull(
                e.sections.toInt().takeIf { it > 0 }?.let { plural(it, "subsection") },
                e.pages.toInt().takeIf { it > 0 }?.let { plural(it, "page") },
            )
            if (bits.isNotEmpty()) parts += bits.joinToString(", ")
        }
        val days = try {
            maxOf(0L, Duration.between(Instant.parse(e.deletedAt), now).toDays())
        } catch (ex: Exception) {
            0L
        }
        val by = e.deletedByName?.let { " by $it" } ?: ""
        parts += "deleted " + (if (days == 0L) "today" else plural(days.toInt(), "day") + " ago") + by
        parts += "removed in " + plural(e.daysLeft.toInt(), "day")
        return parts.joinToString(" · ")
    }

    fun restoredToast(movedTo: String?) = if (movedTo.isNullOrEmpty()) "Restored" else "Restored to $movedTo"

    fun emptiedToast(removed: Int) = "Deleted $removed item${if (removed == 1) "" else "s"} forever"
}

/** The Trash's calls: list, restore, delete forever, empty. */
internal class TrashCalls(private val c: AccountController, private val onTreeChanged: () -> Unit) {
    private fun trash(f: (TrashState) -> TrashState) = c.update { it.copy(trash = f(it.trash)) }

    private fun workspaceId(): String? = c.state.value.workspaceId

    fun load() {
        val ws = workspaceId() ?: return
        c.run(
            "Could not load the Trash.",
            { c.backend.trash(ws) },
            onError = { e ->
                trash { it.copy(workspaceId = ws, loaded = false, failed = true) }
                c.fail(e, "Could not load the Trash.")
            },
        ) { list ->
            if (workspaceId() == ws) trash { TrashState(workspaceId = ws, loaded = true, entries = list) }
        }
    }

    private fun write(key: String, what: String, call: (String) -> Unit, done: () -> Unit) {
        val ws = workspaceId() ?: return
        if (c.state.value.account.trash.busy != null) return
        trash { it.copy(busy = key) }
        c.run(
            what, { call(ws) },
            onError = { e ->
                trash { it.copy(busy = null) }
                c.fail(e, what)
            },
        ) {
            trash { it.copy(busy = null) }
            done()
            load()
        }
    }

    fun restore(e: TrashEntry) {
        var movedTo: String? = null
        write(TrashRules.key(e), "Could not restore it.", { ws -> movedTo = c.backend.restoreFromTrash(ws, e.kind, e.id) }) {
            c.state.update { it.copy(notice = TrashRules.restoredToast(movedTo)) }
            onTreeChanged()
        }
    }

    fun deleteForever(e: TrashEntry) {
        write(TrashRules.key(e), "Could not delete it.", { ws -> c.backend.deleteForever(ws, e.kind, e.id) }) {
            onTreeChanged()
        }
    }

    fun empty() {
        var removed = 0
        write("all", "Could not empty the Trash.", { ws -> removed = c.backend.emptyTrash(ws) }) {
            c.state.update { it.copy(notice = TrashRules.emptiedToast(removed)) }
            onTreeChanged()
        }
    }
}
