package com.notivelo.app.ui.workspace

import androidx.compose.runtime.Immutable
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.TrashedPage
import com.notivelo.app.ui.settings.AccountController
import com.notivelo.core.TrashEntry
import com.notivelo.core.TrashKind
import com.notivelo.core.TrashedTask
import kotlinx.coroutines.flow.update
import java.time.Duration
import java.time.Instant

/** A row of the Trash: a page, section or notebook (`Core.trash`), or a task deleted on its own (`Core.trashedTasks`). */
sealed interface TrashRow {
    val deletedAt: String

    data class Entry(val entry: TrashEntry) : TrashRow {
        override val deletedAt get() = entry.deletedAt
    }

    data class Task(val task: TrashedTask) : TrashRow {
        override val deletedAt get() = task.deletedAt
    }
}

/** The workspace's Trash, loaded when its settings section opens: [entries] are the pages, sections and notebooks, [tasks] the tasks deleted on their own. [busy] is the key of the row being restored or deleted (or "all" for Empty Trash). */
@Immutable
data class TrashState(
    val workspaceId: String? = null,
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val entries: List<TrashEntry> = emptyList(),
    val tasks: List<TrashedTask> = emptyList(),
    val busy: String? = null,
)

object TrashRules {
    fun key(e: TrashEntry) = "${e.kind}:${e.id}"

    fun key(t: TrashedTask) = "TASK:${t.id}"

    fun key(r: TrashRow) = when (r) {
        is TrashRow.Entry -> key(r.entry)
        is TrashRow.Task -> key(r.task)
    }

    /** Both lists in one, newest first (the server's order; ISO instants sort as text). Equal instants keep pages, sections and notebooks first. */
    fun rows(entries: List<TrashEntry>, tasks: List<TrashedTask>): List<TrashRow> =
        (entries.map(TrashRow::Entry) + tasks.map(TrashRow::Task)).sortedByDescending { it.deletedAt }

    fun title(e: TrashEntry) = e.name.ifBlank { "Untitled" }

    /** Only owners and admins empty the Trash. */
    fun canEmpty(role: String?) = role == "owner" || role == "admin"

    private fun plural(n: Int, one: String) = "$n $one" + if (n == 1) "" else "s"

    /** The line under a name: where it was, what went with it, who deleted it when, and when it goes for good (the web's `describe`). */
    fun describe(e: TrashEntry, now: Instant): String {
        val bits = if (e.kind == TrashKind.PAGE) emptyList() else listOfNotNull(
            e.sections.toInt().takeIf { it > 0 }?.let { plural(it, "subsection") },
            e.pages.toInt().takeIf { it > 0 }?.let { plural(it, "page") },
        )
        return describe(e.path, bits.joinToString(", "), e.deletedAt, e.deletedByName, e.daysLeft.toInt(), now)
    }

    /** The same line for a task; [subtasks] is the worded count of the subtasks that went with it ("2 subtasks"), null when it had none. */
    fun describe(t: TrashedTask, subtasks: String?, now: Instant): String =
        describe(t.path, subtasks.orEmpty(), t.deletedAt, t.deletedByName, t.daysLeft.toInt(), now)

    private fun describe(path: String, with: String, deletedAt: String, deletedByName: String?, daysLeft: Int, now: Instant): String {
        val parts = mutableListOf<String>()
        if (path.isNotBlank()) parts += "from $path"
        if (with.isNotEmpty()) parts += with
        val days = try {
            maxOf(0L, Duration.between(Instant.parse(deletedAt), now).toDays())
        } catch (ex: Exception) {
            0L
        }
        val by = deletedByName?.let { " by $it" } ?: ""
        parts += "deleted " + (if (days == 0L) "today" else plural(days.toInt(), "day") + " ago") + by
        parts += "removed in " + plural(daysLeft, "day")
        return parts.joinToString(" · ")
    }

    fun restoredToast(movedTo: String?) = if (movedTo.isNullOrEmpty()) "Restored" else "Restored to $movedTo"

    fun emptiedToast(removed: Int) = "Deleted $removed item${if (removed == 1) "" else "s"} forever"
}

/** The Trash's calls: list, restore, delete forever, empty. */
internal class TrashCalls(private val c: AccountController, private val onTreeChanged: () -> Unit, private val onTasksChanged: () -> Unit = {}) {
    private fun trash(f: (TrashState) -> TrashState) = c.update { it.copy(trash = f(it.trash)) }

    private fun workspaceId(): String? = c.state.value.workspaceId

    fun load() {
        val ws = workspaceId() ?: return
        c.run(
            "Could not load the Trash.",
            { c.backend.trash(ws) to c.backend.trashedTasks(ws) },
            onError = { e ->
                trash { it.copy(workspaceId = ws, loaded = false, failed = true) }
                c.fail(e, "Could not load the Trash.")
            },
        ) { (list, tasks) ->
            if (workspaceId() == ws) trash { TrashState(workspaceId = ws, loaded = true, entries = list, tasks = tasks) }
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
            // Its tasks came back with it.
            onTasksChanged()
        }
    }

    /** The same call as a delete's Undo: back from the server's Trash with its subtasks and its line. */
    fun restoreTask(t: TrashedTask) {
        var back = false
        write(TrashRules.key(t), "Could not restore it.", { back = c.backend.restoreTask(t.id) }) {
            if (back) c.state.update { it.copy(notice = TrashRules.restoredToast(null)) } else c.fail(BackendError.Other(""), "Could not restore it.")
            onTasksChanged()
        }
    }

    fun deleteTaskForever(t: TrashedTask) {
        write(TrashRules.key(t), "Could not delete it.", { c.backend.deleteTaskForever(t.id) }) {}
    }

    private fun trashed(f: (TrashedPage) -> TrashedPage) = c.state.update { s ->
        val open = s.settings ?: return@update s
        val t = open.trashedPage ?: return@update s
        s.copy(settings = open.copy(trashedPage = f(t)))
    }

    /** Read a trashed page without a live connection; the screen shows it under the Trash banner. */
    fun openPage(id: String, title: String) {
        c.state.update { s -> s.settings?.let { s.copy(settings = it.copy(trashedPage = TrashedPage(id, title.ifBlank { "Untitled" }))) } ?: s }
        c.run(
            "This page can’t be read.", { c.backend.trashedPage(id) },
            onError = { e -> trashed { if (it.id == id) it.copy(failed = (e as? BackendError.Other)?.message?.takeIf { m -> m.isNotBlank() } ?: "This page can’t be read.") else it } },
        ) { info -> trashed { if (it.id == id) it.copy(info = info) else it } }
    }

    fun closePage() = c.state.update { s -> s.settings?.let { s.copy(settings = it.copy(trashedPage = null)) } ?: s }

    /** Put the page back (the server says no while its notebook is in the Trash too) and open it. */
    fun restorePage() {
        val t = c.state.value.settings?.trashedPage ?: return
        val ws = workspaceId() ?: return
        if (t.restoring) return
        trashed { it.copy(restoring = true) }
        var movedTo: String? = null
        c.run(
            "Could not restore it.", { movedTo = c.backend.restoreFromTrash(ws, TrashKind.PAGE, t.id) },
            onError = { e ->
                trashed { it.copy(restoring = false) }
                c.fail(e, "Could not restore it.")
            },
        ) {
            c.state.update { s -> s.copy(notice = TrashRules.restoredToast(movedTo), settings = null, tab = com.notivelo.app.data.Tab.Notes, pageId = t.id) }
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
