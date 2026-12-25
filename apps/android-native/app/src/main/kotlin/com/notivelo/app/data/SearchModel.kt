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

/** The palette's contents (the web's CommandPalette, without commands): recent pages when nothing is typed, else the title matches found on the device joined by the core's hits. */
object SearchView {
    const val RECENT = 6
    const val MAX_TASKS = 8

    /** The most title matches listed from the device's tree (the web's slice(0, 8)). */
    const val MAX_TITLES = 8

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
        val needle = q.lowercase()
        val chips = state.searchWorkspaces
        fun inChips(ws: String?) = chips.isEmpty() || (ws != null && ws in chips)
        // Several workspaces: the hit's workspace leads its path (unified workspaces).
        val many = state.workspaces.size > 1
        fun where(pageId: String, path: String): String {
            val ws = if (many) state.workspaceNamed(s.pageWorkspace[pageId] ?: state.workspaceOfPage(pageId))?.name else null
            return if (ws.isNullOrEmpty()) path else if (path.isEmpty()) ws else "$ws › $path"
        }
        // Title matches come from the tree on the device: at once, and without a connection (the web's palette does the same).
        // The core's answer adds the pages whose text matched; a title match is never replaced by it.
        val titled = index?.pages.orEmpty().asSequence()
            .filter { it.title.ifEmpty { "untitled" }.lowercase().contains(needle) && inChips(state.workspaceOfSection(it.sectionId)) }
            .take(MAX_TITLES).toList()
        val seen = titled.mapTo(HashSet()) { it.id }
        val pages = titled.map { SearchRow(SearchKind.Page, it.id, it.title.ifEmpty { "Untitled" }, path = where(it.id, crumb(index!!, it.sectionId)), icon = it.icon) } +
            r?.pages.orEmpty().filter { seen.add(it.pageId) }.map {
                SearchRow(SearchKind.Page, it.pageId, it.title.ifEmpty { "Untitled" }, path = where(it.pageId, it.path), snippet = it.snippet, icon = it.icon)
            }
        if (pages.isNotEmpty()) out += SearchGroup("Pages", pages)
        // Tasks: the device's title matches and the core's hits, each task once (the device's copy wins: a tick may not have been sent yet).
        val tasks = LinkedHashMap<String, SearchRow>()
        for (t in state.tasks) {
            if (t.locked || !t.title.lowercase().contains(needle) || !inChips(t.workspaceId)) continue
            tasks.getOrPut(t.id) { SearchRow(SearchKind.Task, t.id, t.title.ifEmpty { "Untitled task" }, done = t.done, dueDate = t.dueDate, dueTime = t.dueTime) }
        }
        for (h in r?.tasks.orEmpty()) {
            tasks.getOrPut(h.task.id) {
                SearchRow(SearchKind.Task, h.task.id, h.task.title.ifEmpty { "Untitled task" }, snippet = h.snippet.orEmpty(), done = h.task.done, dueDate = h.task.dueDate, dueTime = h.task.dueTime)
            }
        }
        // Open tasks first, as the web; the order found kept within each.
        val shown = tasks.values.sortedBy { it.done }.take(MAX_TASKS)
        if (shown.isNotEmpty()) out += SearchGroup("Tasks", shown)
        out += SearchGroup("", listOf(SearchRow(SearchKind.Create, "create", q)))
        return out
    }

    /** "No results" shows once the core has answered and neither it nor the device found anything. */
    fun empty(state: AppState): Boolean {
        val s = state.search ?: return false
        if (s.results == null || s.query.isBlank() || s.busy) return false
        return groups(state).none { it.title == "Pages" || it.title == "Tasks" }
    }
}
