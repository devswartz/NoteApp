package com.notivelo.app.data

import com.notivelo.app.ui.tasks.Json
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskStatusFilter
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewQuery
import com.notivelo.core.PageMeta

/**
 * Where you were, kept on this device (SessionStore.navMemory; no server prefs store, and the server schema is frozen): the main area
 * (Notes or Tasks; Tasks as a list or a calendar, week or month), the notebook / section / page open in Notes, the Tasks view (Today, Upcoming, My Tasks, All, Team or a saved
 * view, with its filters, search, group and sort) and the page last open in each notebook. The app writes it as you move and reads it
 * at launch (the web's navState.ts / sidebarState.ts keep the same in localStorage).
 */
data class NavMemory(
    val user: String? = null,
    val tab: Tab = Tab.Notes,
    val notebookId: String? = null,
    val phoneNotebookId: String? = null,
    val sectionId: String? = null,
    val pageId: String? = null,
    val taskList: TaskList = TaskList.Today,
    val everyone: Boolean = false,
    val openViewId: String? = null,
    /** The Tasks view's conditions, sort, group and Completed as a saved-view query (ViewQuery). */
    val view: String? = null,
    val taskWorkspaces: List<String> = emptyList(),
    /** Your own workspace chips while a saved view's are on; null: the chips are yours. */
    val ownTaskWorkspaces: List<String>? = null,
    /** Tasks shown as a calendar, and its week or month (the old Calendar tab reads as Tasks shown as a calendar). */
    val calendar: Boolean = false,
    val calendarWeek: Boolean = false,
    /** Notebook id → the page last open in it (any section), newest last. */
    val lastPages: Map<String, String> = emptyMap(),
) {
    fun encode(): String = Json.write(
        linkedMapOf(
            "v" to VERSION,
            "user" to user,
            "tab" to tab.name,
            "notebookId" to notebookId,
            "phoneNotebookId" to phoneNotebookId,
            "sectionId" to sectionId,
            "pageId" to pageId,
            "taskList" to taskList.name,
            "everyone" to everyone,
            "openViewId" to openViewId,
            "view" to view,
            "taskWorkspaces" to taskWorkspaces,
            "ownTaskWorkspaces" to ownTaskWorkspaces,
            "calendar" to calendar,
            "calendarWeek" to calendarWeek,
            "lastPages" to lastPages,
        ),
    )

    /** The main area and the Tasks view put back (before the tree is there; the Notes place needs it, see [applyNotes]). */
    fun applyTasks(s: AppState): AppState {
        return s.copy(
            // Search is a palette over the main area, not a place to come back to.
            tab = if (tab == Tab.Search) Tab.Notes else tab,
            taskList = taskList,
            everyone = everyone,
            openViewId = openViewId,
            taskView = view?.let(ViewQuery::decode) ?: TaskView.of(taskList),
            taskWorkspaces = taskWorkspaces.toSet(),
            ownTaskWorkspaces = ownTaskWorkspaces?.toSet(),
            tasksCalendar = calendar,
            calendar = s.calendar.copy(mode = if (calendarWeek) CalendarMode.Week else CalendarMode.Month),
            lastPages = s.lastPages + lastPages,
        )
    }

    /** The notebook, section and page put back where they still exist in [s]'s tree; nothing when something is already open (a link). */
    fun applyNotes(s: AppState): AppState {
        val tree = s.tree ?: return s
        if (s.pageId != null || s.sectionId != null || s.phoneNotebookId != null) return s
        val index = TreeIndex(tree)
        val page = index.page(pageId)
        val section = index.section(page?.sectionId ?: sectionId)
        val notebook = index.notebook(section?.notebookId ?: notebookId)
        val phoneNotebook = index.notebook(phoneNotebookId)?.id ?: if (section != null) notebook?.id else null
        return s.copy(
            notebookId = notebook?.id ?: s.notebookId,
            phoneNotebookId = phoneNotebook,
            sectionId = section?.id,
            pageId = page?.id,
            workspaceId = notebook?.id?.let { s.notebookWs[it] } ?: s.workspaceId,
        )
    }

    companion object {
        /** 2: the Tasks view is stored with its list, and sort, group, search and Completed are every list's. */
        private const val VERSION = 2.0

        /**
         * The Tasks view as version 1 stored it. Status, search, sort and group were All tasks' only, whatever list was open, so another
         * list keeps its conditions and starts with its own grouping; My Tasks keeps By page and By priority ([myGroup]; By date was how
         * it always started).
         */
        private fun fromV1(view: String?, list: TaskList, myGroup: String?): String? {
            if (list == TaskList.All) return view
            val start = TaskView.of(list)
            val group = TaskGrouping.entries.firstOrNull { it.key == myGroup }
                ?.takeIf { list == TaskList.My && (it == TaskGrouping.Note || it == TaskGrouping.Priority) } ?: start.group
            val old = view?.let(ViewQuery::decode) ?: start
            return ViewQuery.encode(
                old.copy(status = TaskStatusFilter.Open, showCompleted = false, q = "", sort = TaskSort.Due, order = emptyList(), group = group), list,
            )
        }

        /** At most this many notebooks remember their last page. */
        const val MAX_NOTEBOOKS = 300

        fun of(s: AppState): NavMemory = NavMemory(
            user = s.user?.id,
            tab = s.tab,
            notebookId = s.notebookId,
            phoneNotebookId = s.phoneNotebookId,
            sectionId = s.sectionId,
            pageId = s.pageId,
            taskList = s.taskList,
            everyone = s.everyone,
            openViewId = s.openViewId,
            view = ViewQuery.encode(s.taskView, s.taskList),
            taskWorkspaces = s.taskWorkspaces.sorted(),
            ownTaskWorkspaces = s.ownTaskWorkspaces?.sorted(),
            calendar = s.tasksCalendar,
            calendarWeek = s.calendar.mode == CalendarMode.Week,
            lastPages = s.lastPages,
        )

        /** Null for nothing stored or text that is not ours. Unknown names fall back to the defaults. */
        fun decode(text: String?): NavMemory? {
            val root = text?.let { Json.parse(it) } as? Map<*, *> ?: return null
            fun str(k: String) = (root[k] as? String)?.takeIf { it.isNotEmpty() && it.length <= 200 }
            val v1 = (root["v"] as? Double ?: 1.0) < VERSION
            val list = TaskList.entries.firstOrNull { it.name == root["taskList"] } ?: TaskList.Today
            val view = root["view"] as? String
            val pages = (root["lastPages"] as? Map<*, *>).orEmpty().entries
                .mapNotNull { (k, v) -> if (k is String && v is String) k to v else null }
                .takeLast(MAX_NOTEBOOKS).toMap(LinkedHashMap<String, String>())
            return NavMemory(
                user = str("user"),
                // "Calendar" (before Calendar moved into Tasks): Tasks, shown as a calendar.
                tab = if (root["tab"] == "Calendar") Tab.Tasks else Tab.entries.firstOrNull { it.name == root["tab"] } ?: Tab.Notes,
                notebookId = str("notebookId"),
                phoneNotebookId = str("phoneNotebookId"),
                sectionId = str("sectionId"),
                pageId = str("pageId"),
                taskList = list,
                everyone = root["everyone"] == true,
                // Version 1 kept it after leaving the saved view for another list.
                openViewId = str("openViewId")?.takeIf { !v1 || list == TaskList.All },
                view = if (v1) fromV1(view, list, root["myGroup"] as? String) else view,
                taskWorkspaces = (root["taskWorkspaces"] as? List<*>).orEmpty().filterIsInstance<String>().take(50),
                ownTaskWorkspaces = (root["ownTaskWorkspaces"] as? List<*>)?.filterIsInstance<String>()?.take(50),
                calendar = root["calendar"] == true || root["tab"] == "Calendar",
                calendarWeek = root["calendarWeek"] == true,
                lastPages = pages,
            )
        }

        /** [pages] with [page] as [notebook]'s last page, moved to the end (the oldest are dropped past [MAX_NOTEBOOKS]). */
        fun remember(pages: Map<String, String>, notebook: String, page: String): Map<String, String> {
            if (pages[notebook] == page && pages.keys.lastOrNull() == notebook) return pages
            val out = LinkedHashMap(pages)
            out.remove(notebook)
            out[notebook] = page
            while (out.size > MAX_NOTEBOOKS) out.remove(out.keys.first())
            return out
        }
    }
}

/** Settings › "When opening a notebook" (per device). */
enum class NotebookOpen(val key: String, val label: String) {
    LastPage("last", "Last page I had open"),
    Overview("overview", "Notebook overview"),
    FirstPage("first", "First page"),
    ;

    /** The page to open with [notebookId], or null for the notebook's overview. */
    fun target(index: TreeIndex, notebookId: String, lastPages: Map<String, String>): PageMeta? {
        val notebook = index.notebook(notebookId) ?: return null
        return when (this) {
            Overview -> null
            LastPage -> index.page(lastPages[notebookId])?.takeIf { p -> index.section(p.sectionId)?.notebookId == notebookId }
            FirstPage -> {
                fun first(sections: List<com.notivelo.core.Section>): PageMeta? {
                    for (s in sections) {
                        index.pages(s).firstOrNull()?.let { return it }
                        first(index.sections(s))?.let { return it }
                    }
                    return null
                }
                first(index.sections(notebook))
            }
        }
    }

    companion object {
        fun of(key: String?): NotebookOpen = entries.firstOrNull { it.key == key } ?: LastPage
    }
}
