package com.notivelo.app.data

import com.notivelo.core.SnippetRun

/** What a palette row opens. */
enum class SearchKind { Page, Task, Create }

/** One palette row: a page (path and the matched text), a task (tick state, due date) or "Create task". */
class SearchRow(
    val kind: SearchKind,
    val id: String,
    val label: String,
    /** A page's "Notebook › Section" and, when its text matched, the snippet after it. */
    val path: String = "",
    val snippet: List<SnippetRun> = emptyList(),
    val done: Boolean = false,
    val dueDate: String? = null,
    val dueTime: String? = null,
    val icon: String? = null,
)

class SearchGroup(val title: String, val rows: List<SearchRow>)

/** The palette's contents (the web's CommandPalette, without commands): recent pages when nothing is typed, else the core's hits. */
object SearchView {
    const val RECENT = 6
    const val MAX_TASKS = 8

    /** "Notebook › Section › Subsection" for a section of the tree (what the palette shows beside a recent page). */
    fun crumb(index: TreeIndex, sectionId: String): String {
        val names = mutableListOf<String>()
        var section = index.section(sectionId)
        while (section != null) {
            names.add(0, section.name)
            if (section.parentId == null) index.notebook(section.notebookId)?.let { names.add(0, it.name) }
            section = index.section(section.parentId)
        }
        return names.joinToString(" › ")
    }

    fun groups(state: AppState): List<SearchGroup> {
        val s = state.search ?: return emptyList()
        val index = state.tree?.let(::TreeIndex)
        val q = s.query.trim()
        if (q.isEmpty()) {
            val recent = index?.recent(RECENT).orEmpty().map {
                SearchRow(SearchKind.Page, it.id, it.title.ifEmpty { "Untitled" }, path = crumb(index!!, it.sectionId), icon = it.icon)
            }
            return if (recent.isEmpty()) emptyList() else listOf(SearchGroup("Recent pages", recent))
        }
        val out = mutableListOf<SearchGroup>()
        val r = s.results
        if (r != null) {
            // Several workspaces: the hit's workspace leads its path (unified workspaces).
            val many = state.workspaces.size > 1
            fun where(pageId: String, path: String): String {
                val ws = if (many) state.workspaceNamed(s.pageWorkspace[pageId] ?: state.workspaceOfPage(pageId))?.name else null
                return if (ws.isNullOrEmpty()) path else if (path.isEmpty()) ws else "$ws › $path"
            }
            val pages = r.pages.map { SearchRow(SearchKind.Page, it.pageId, it.title.ifEmpty { "Untitled" }, path = where(it.pageId, it.path), snippet = it.snippet, icon = it.icon) }
            if (pages.isNotEmpty()) out += SearchGroup("Pages", pages)
            // Open tasks first, as the web; the core's order kept within each.
            val tasks = r.tasks.sortedBy { it.task.done }.take(MAX_TASKS).map {
                SearchRow(SearchKind.Task, it.task.id, it.task.title.ifEmpty { "Untitled task" }, snippet = it.snippet.orEmpty(), done = it.task.done, dueDate = it.task.dueDate, dueTime = it.task.dueTime)
            }
            if (tasks.isNotEmpty()) out += SearchGroup("Tasks", tasks)
        }
        out += SearchGroup("", listOf(SearchRow(SearchKind.Create, "create", q)))
        return out
    }

    /** "No results" shows once the core has answered with nothing. */
    fun empty(state: AppState): Boolean {
        val s = state.search ?: return false
        val r = s.results ?: return false
        return s.query.isNotBlank() && !s.busy && r.pages.isEmpty() && r.tasks.isEmpty()
    }
}
