package com.notivelo.app.ui.tasks

import androidx.compose.runtime.Immutable
import com.notivelo.app.data.Due
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TasksAcross
import com.notivelo.core.Task
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.core.Tree
import com.notivelo.core.WorkspaceMember
import java.text.Collator
import java.time.LocalDate

/*
 * How the task views are filtered, sorted and grouped: the web's `taskViews.ts` / `taskViewState.ts` and the Apple app's
 * `TaskViewState`, as one immutable value in `AppState.taskView`. Filters, search, sort, group and Completed apply to every view;
 * what a view starts with is [TaskView.of], what it shows is ViewContents.kt.
 */

enum class TaskStatusFilter(val key: String, val label: String) { Open("open", "Open"), Done("done", "Completed"), Any("any", "All") }

enum class TaskDueFilter(val key: String, val label: String) {
    Any("any", "Any"), Overdue("overdue", "Overdue"), Today("today", "Today or earlier"), Week("week", "Next 7 days"), None("none", "No date"),
}

/** Manual (last): the rows follow the view's order (ManualOrder.kt); tasks not in it come after, by due date. */
enum class TaskSort(val key: String, val label: String) {
    Due("due", "Due date"), Priority("priority", "Priority"), Created("created", "Newest"), Title("title", "Name"), Manual("manual", "Manual"),
}

enum class TaskGrouping(val key: String, val label: String) {
    None("none", "None"), Due("due", "Due date"), Assignee("assignee", "Assignee"), Team("team", "Team"), Note("note", "Page"), Place("place", "Workspace & page"), Priority("priority", "Priority"),
}

enum class FilterKind(val label: String, val negatable: Boolean) {
    Status("Status", false), Assignee("Assignee", true), AssignedBy("Assigned by", true), Tags("Tags", false), NoTags("Without tags", false),
    Team("Team", true), Priority("Priority", true), Due("Due", false), Source("Source", true), Notebook("Notebook", true), Section("Section", true),
    /** One page's tasks: set by the note's Task menu ("Open in Tasks", the web's `?page=`) or a saved view, not in the filter menus. */
    Page("Page", true),
}

/**
 * One heading and its rows. [date]: the day it stands for; [canAdd]: "Add task" under it (with that day). The group's "Add task" also
 * starts with what the group stands for (TaskRow.tsx `InlineAdd`): its person [assigneeId] or [unassigned], and its team [teamId].
 * [workspaceId], [workspace]: the workspace the group stands under ("Workspace & page"), with a heading of its own over its first group.
 */
class TaskBlock(
    val key: String,
    val title: String,
    val overdue: Boolean,
    val date: String?,
    val canAdd: Boolean,
    val tasks: List<Task>,
    val assigneeId: String? = null,
    val unassigned: Boolean = false,
    val teamId: String? = null,
    val workspaceId: String? = null,
    val workspace: String? = null,
) {
    /** The same group with other rows (manual order). */
    fun withTasks(rows: List<Task>) = TaskBlock(key, title, overdue, date, canAdd, rows, assigneeId, unassigned, teamId, workspaceId, workspace)
}

/** What filtering and grouping read besides the tasks. */
class TaskContext(
    val me: String?,
    val today: LocalDate,
    val details: Map<String, TaskDetail> = emptyMap(),
    val teams: List<TaskTeam> = emptyList(),
    val tree: Tree? = null,
    val members: List<WorkspaceMember> = emptyList(),
    val tags: List<TaskTag> = emptyList(),
    /** The workspace chips that are on (empty: every workspace). */
    val workspaces: Set<String> = emptySet(),
    /** Every workspace's id and name, in the workspace list's order. */
    val workspaceNames: List<Pair<String, String>> = emptyList(),
)

@Immutable
data class TaskView(
    val status: TaskStatusFilter = TaskStatusFilter.Open,
    /** me, others, unassigned, or a user id. */
    val assignee: Set<String> = emptySet(),
    /** me or a user id: who set the assignee. */
    val assignedBy: Set<String> = emptySet(),
    val tags: Set<String> = emptySet(),
    val noTags: Set<String> = emptySet(),
    /** Team ids or "none". */
    val teams: Set<String> = emptySet(),
    val priority: Set<Int> = emptySet(),
    val due: TaskDueFilter = TaskDueFilter.Any,
    /** notes, standalone. */
    val source: Set<String> = emptySet(),
    val notebooks: Set<String> = emptySet(),
    val sections: Set<String> = emptySet(),
    /** Page ids: the tasks on one of these pages (the Task menu's "Open in Tasks"). */
    val pages: Set<String> = emptySet(),
    val includeSubteams: Boolean = true,
    /** The kinds flipped to "is not". */
    val negated: Set<FilterKind> = emptySet(),
    val q: String = "",
    val sort: TaskSort = TaskSort.Due,
    val group: TaskGrouping = TaskGrouping.None,
    /** The finished tasks too, under the list ("Completed"). */
    val showCompleted: Boolean = false,
    /** A saved view's manual order (its query's `order`: top-level task ids), used when [sort] is Manual. */
    val order: List<String> = emptyList(),
) {
    fun isOn(kind: FilterKind): Boolean = when (kind) {
        FilterKind.Status -> status != TaskStatusFilter.Open
        FilterKind.Assignee -> assignee.isNotEmpty()
        FilterKind.AssignedBy -> assignedBy.isNotEmpty()
        FilterKind.Tags -> tags.isNotEmpty()
        FilterKind.NoTags -> noTags.isNotEmpty()
        FilterKind.Team -> teams.isNotEmpty()
        FilterKind.Priority -> priority.isNotEmpty()
        FilterKind.Due -> due != TaskDueFilter.Any
        FilterKind.Source -> source.isNotEmpty()
        FilterKind.Notebook -> notebooks.isNotEmpty()
        FilterKind.Section -> sections.isNotEmpty()
        FilterKind.Page -> pages.isNotEmpty()
    }

    /** The conditions that are on (search text is separate). */
    val activeKinds: List<FilterKind> get() = FilterKind.entries.filter { isOn(it) }

    /** The conditions other than Status. */
    val activeFilters: List<FilterKind> get() = activeKinds.filter { it != FilterKind.Status }

    fun negate(kind: FilterKind, on: Boolean) = copy(negated = if (on) negated + kind else negated - kind)

    fun cleared(kind: FilterKind): TaskView {
        val v = copy(negated = negated - kind)
        return when (kind) {
            FilterKind.Status -> v.copy(status = TaskStatusFilter.Open)
            FilterKind.Assignee -> v.copy(assignee = emptySet())
            FilterKind.AssignedBy -> v.copy(assignedBy = emptySet())
            FilterKind.Tags -> v.copy(tags = emptySet())
            FilterKind.NoTags -> v.copy(noTags = emptySet())
            FilterKind.Team -> v.copy(teams = emptySet())
            FilterKind.Priority -> v.copy(priority = emptySet())
            FilterKind.Due -> v.copy(due = TaskDueFilter.Any)
            FilterKind.Source -> v.copy(source = emptySet())
            FilterKind.Notebook -> v.copy(notebooks = emptySet())
            FilterKind.Section -> v.copy(sections = emptySet())
            FilterKind.Page -> v.copy(pages = emptySet())
        }
    }

    /** Whether a menu value is ticked: the key of a Status or Due choice, a priority as "1", else the id or word. */
    fun has(kind: FilterKind, value: String): Boolean = when (kind) {
        FilterKind.Status -> status.key == value
        FilterKind.Assignee -> value in assignee
        FilterKind.AssignedBy -> value in assignedBy
        FilterKind.Tags -> value in tags
        FilterKind.NoTags -> value in noTags
        FilterKind.Team -> value in teams
        FilterKind.Priority -> value.toIntOrNull()?.let { it in priority } == true
        FilterKind.Due -> due.key == value
        FilterKind.Source -> value in source
        FilterKind.Notebook -> value in notebooks
        FilterKind.Section -> value in sections
        FilterKind.Page -> value in pages
    }

    /** Ticks or unticks a value (Status and Due pick one). */
    fun toggled(kind: FilterKind, value: String): TaskView {
        fun Set<String>.flip() = if (value in this) this - value else this + value
        return when (kind) {
            FilterKind.Status -> copy(status = TaskStatusFilter.entries.firstOrNull { it.key == value } ?: status)
            FilterKind.Assignee -> copy(assignee = assignee.flip())
            FilterKind.AssignedBy -> copy(assignedBy = assignedBy.flip())
            FilterKind.Tags -> copy(tags = tags.flip())
            FilterKind.NoTags -> copy(noTags = noTags.flip())
            FilterKind.Team -> copy(teams = teams.flip())
            FilterKind.Priority -> value.toIntOrNull()?.let { n -> copy(priority = if (n in priority) priority - n else priority + n) } ?: this
            FilterKind.Due -> copy(due = TaskDueFilter.entries.firstOrNull { it.key == value } ?: due)
            FilterKind.Source -> copy(source = source.flip())
            FilterKind.Notebook -> copy(notebooks = notebooks.flip())
            FilterKind.Section -> copy(sections = sections.flip())
            FilterKind.Page -> copy(pages = pages.flip())
        }
    }

    /** Every condition off and Status back to Open (the ribbon's Clear filters). */
    fun clearedAll(): TaskView = FilterKind.entries.fold(this) { v, k -> v.cleared(k) }

    /** [list] with the conditions applied (not Status: the caller picks open or done tasks first). */
    fun filter(all: List<Task>, ctx: TaskContext, includeSearch: Boolean = false): List<Task> {
        val list = if (ctx.workspaces.isEmpty()) all else all.filter { it.workspaceId in ctx.workspaces }
        val me = ctx.me
        val today = ctx.today.toString()
        val weekEnd = ctx.today.plusDays(7).toString()
        val query = if (includeSearch) q.trim().lowercase() else ""
        // Tags and teams match by name across the selected workspaces (§4): a stored id stands for every id of that name; a team
        // matches by its full name ("Sales › North"), so a subteam is never the same-named one of another team.
        val teamNames = ctx.teams.map { it.id to TaskEdit.teamLabel(it, ctx.teams) }
        val scope = teams.filter { it != "none" }.associateWith { id ->
            val same = com.notivelo.app.data.TasksAcross.expandByName(listOf(id), teamNames)
            if (includeSubteams) same + ctx.teams.filter { it.parentId != null && it.parentId in same }.map { it.id } else same
        }
        val tagNames = ctx.tags.map { it.id to it.name }
        val anyTags = if (tags.isEmpty()) tags else com.notivelo.app.data.TasksAcross.expandByName(tags, tagNames)
        val noneTags = if (noTags.isEmpty()) noTags else com.notivelo.app.data.TasksAcross.expandByName(noTags, tagNames)
        val pageNotebook = HashMap<String, String>()
        val pageSections = HashMap<String, Set<String>>()
        val tree = ctx.tree
        if ((notebooks.isNotEmpty() || sections.isNotEmpty()) && tree != null) {
            val byId = tree.sections.associateBy { it.id }
            for (p in tree.pages) {
                byId[p.sectionId]?.let { pageNotebook[p.id] = it.notebookId }
                val chain = LinkedHashSet<String>()
                var at: String? = p.sectionId
                while (at != null && chain.add(at)) at = byId[at]?.parentId
                pageSections[p.id] = chain
            }
        }
        fun hit(kind: FilterKind, values: Collection<String>, test: (String) -> Boolean): Boolean =
            values.isEmpty() || values.any(test) != (kind in negated)
        return list.filter { t ->
            if (query.isNotEmpty() && !t.title.lowercase().contains(query) && !t.description.lowercase().contains(query)) return@filter false
            val ok = hit(FilterKind.Assignee, assignee) { v ->
                when (v) {
                    "me" -> com.notivelo.app.data.CalendarGrid.isMine(t, me, ctx.details[t.id]?.createdBy)
                    "unassigned" -> t.assigneeId == null
                    "others" -> t.assigneeId != null && t.assigneeId != me
                    else -> t.assigneeId == v
                }
            } && hit(FilterKind.AssignedBy, assignedBy) { v ->
                val who = if (v == "me") me else v
                who != null && t.assignedBy == who
            } && hit(FilterKind.Priority, priority.map { it.toString() }) { it == t.priority.toInt().toString() } &&
                when (due) {
                    TaskDueFilter.Any -> true
                    TaskDueFilter.Overdue -> t.dueDate != null && t.dueDate!! < today
                    TaskDueFilter.Today -> t.dueDate != null && t.dueDate!! <= today
                    TaskDueFilter.Week -> t.dueDate != null && t.dueDate!! <= weekEnd
                    TaskDueFilter.None -> t.dueDate == null
                } &&
                hit(FilterKind.Source, source) { v -> if (v == "notes") t.pageId != null else t.pageId == null } &&
                hit(FilterKind.Notebook, notebooks) { v -> t.pageId?.let { pageNotebook[it] } == v } &&
                hit(FilterKind.Section, sections) { v -> t.pageId?.let { pageSections[it] }?.contains(v) == true } &&
                hit(FilterKind.Page, pages) { v -> t.pageId == v } &&
                (anyTags.isEmpty() || t.tagIds.any { it in anyTags }) &&
                (noneTags.isEmpty() || t.tagIds.none { it in noneTags }) &&
                hit(FilterKind.Team, teams) { v ->
                    val team = ctx.details[t.id]?.teamId
                    if (v == "none") team == null else team != null && scope[v]?.contains(team) == true
                }
            ok
        }
    }

    /** "Assignee: Me, Sam" (the tablet summary line); "Team is not Staff". */
    fun summary(kind: FilterKind, ctx: TaskContext): String =
        kind.label + (if (kind in negated) " is not " else ": ") + valueNames(kind, ctx).joinToString(", ") + onlySuffix(kind)

    /** A phone chip: the name, the word between ("is", "is not", "is any of"), the values ("Alice, Bob +2"). */
    fun chip(kind: FilterKind, ctx: TaskContext): Triple<String, String, String> {
        val names = valueNames(kind, ctx)
        val text = if (names.size > 2) names[0] + ", " + names[1] + " +${names.size - 2}" else names.joinToString(", ")
        val joiner = when {
            kind == FilterKind.Tags -> "is any of"
            kind == FilterKind.NoTags -> ""
            kind in negated -> "is not"
            else -> "is"
        }
        return Triple(kind.label, joiner, text + onlySuffix(kind))
    }

    private fun onlySuffix(kind: FilterKind) =
        if (kind == FilterKind.Team && !includeSubteams && teams.isNotEmpty() && !teams.all { it == "none" }) " only" else ""

    fun valueNames(kind: FilterKind, ctx: TaskContext): List<String> = when (kind) {
        FilterKind.Status -> listOf(status.label)
        FilterKind.Assignee -> assignee.sorted().map { v ->
            when (v) {
                "me" -> "Me"
                "others" -> "Someone else"
                "unassigned" -> "Unassigned"
                else -> ctx.members.firstOrNull { it.id == v }?.name ?: "Someone"
            }
        }
        FilterKind.AssignedBy -> assignedBy.sorted().map { v -> if (v == "me") "Me" else ctx.members.firstOrNull { it.id == v }?.name ?: "Someone" }
        FilterKind.Tags -> tags.mapNotNull { id -> ctx.tags.firstOrNull { it.id == id }?.name }.distinctBy { it.trim().lowercase() }.sorted()
        FilterKind.NoTags -> noTags.mapNotNull { id -> ctx.tags.firstOrNull { it.id == id }?.name }.distinctBy { it.trim().lowercase() }.sorted()
        FilterKind.Team -> teams.map { id -> if (id == "none") "No team" else ctx.teams.firstOrNull { it.id == id }?.let { TaskEdit.teamLabel(it, ctx.teams) } ?: "Team" }.distinct().sorted()
        FilterKind.Priority -> priority.sorted().map { if (it == 4) "No priority" else "Priority $it" }
        FilterKind.Due -> listOf(due.label)
        FilterKind.Source -> source.sorted().map { if (it == "notes") "On pages" else "Standalone" }
        FilterKind.Notebook -> notebooks.mapNotNull { id -> ctx.tree?.notebooks?.firstOrNull { it.id == id }?.name }.sorted()
        FilterKind.Section -> sections.mapNotNull { id -> ctx.tree?.sections?.firstOrNull { it.id == id }?.name }.sorted()
        FilterKind.Page -> pages.map { id -> ctx.tree?.pages?.firstOrNull { it.id == id }?.title?.ifEmpty { "Untitled" } ?: "Page" }.sorted()
    }

    companion object {
        /** What a view starts with (the web's defaults): sorted by due date, Team by person, My tasks by workspace and page, the others by day. */
        fun of(list: TaskList): TaskView = TaskView(
            group = when (list) {
                TaskList.All -> TaskGrouping.None
                TaskList.Team -> TaskGrouping.Assignee
                TaskList.My -> TaskGrouping.Place
                TaskList.Today, TaskList.Upcoming -> TaskGrouping.Due
            },
        )

        fun sorted(list: List<Task>, by: TaskSort, order: List<String> = emptyList()): List<Task> = when (by) {
            TaskSort.Manual -> ManualOrder.apply(list, order)
            TaskSort.Due -> list.sortedWith(compareBy<Task>({ it.dueDate ?: "9999" }, { it.dueTime ?: "99" }, { it.priority.toInt() }, { it.createdAt }))
            TaskSort.Priority -> list.sortedWith(compareBy<Task>({ it.priority.toInt() }, { it.dueDate ?: "9999" }))
            TaskSort.Created -> list.sortedByDescending { it.createdAt }
            TaskSort.Title -> list.sortedWith(compareBy(Collator.getInstance()) { it.title })
        }

        /** "Today · Sat 21 Nov", "Tomorrow · Sun 22 Nov", a weekday, then "Mon 30 Nov". */
        fun dayTitle(date: String, today: LocalDate): String {
            val d = Due.date(date) ?: return date
            val n = Due.days(date, today) ?: return date
            return when (n) {
                0 -> "Today · " + Due.fmt(d, "EEE d MMM")
                1 -> "Tomorrow · " + Due.fmt(d, "EEE d MMM")
                in 2..6 -> Due.fmt(d, "EEEE")
                else -> Due.fmt(d, "EEE d MMM")
            }
        }

        /** [list] sorted, then grouped as the web's `groupBy`: Overdue first; No date, Unassigned, No team, Not on a page last. */
        fun grouped(list: List<Task>, by: TaskGrouping, sort: TaskSort, ctx: TaskContext, order: List<String> = emptyList()): List<TaskBlock> {
            if (by == TaskGrouping.Place) return places(list, sort, ctx, order)
            val items = sorted(list, sort, order)
            if (by == TaskGrouping.None) return listOf(TaskBlock("all", "", false, null, false, items))
            // Two people (or pages) of the same name are two groups: the key holds the id, [Head.order] only what they are sorted by.
            class Head(val block: TaskBlock, val order: String)
            val heads = LinkedHashMap<String, Head>()
            val rows = HashMap<String, MutableList<Task>>()
            // "Add task" under every group but Overdue (TaskRow.tsx), with the group's day, person or team.
            fun add(k: String, title: String, t: Task, order: String = k, overdue: Boolean = false, date: String? = null, assignee: String? = null, unassigned: Boolean = false, team: String? = null) {
                if (k !in heads) heads[k] = Head(TaskBlock(k, title, overdue, date, !overdue, emptyList(), assignee, unassigned, team), order)
                rows.getOrPut(k) { mutableListOf() } += t
            }
            val today = ctx.today.toString()
            val teamOrder = orderedTeams(ctx.teams)
            val teamKeys = teamOrder.map { TasksAcross.nameKey(TaskEdit.teamLabel(it, ctx.teams)) }
            for (t in items) {
                when (by) {
                    TaskGrouping.None, TaskGrouping.Place -> {}
                    TaskGrouping.Due -> {
                        val d = t.dueDate
                        if (d == null) add("~none", "No date", t)
                        else if (d < today) add("!overdue", "Overdue", t, overdue = true)
                        else add(d, dayTitle(d, ctx.today), t, date = d)
                    }
                    TaskGrouping.Assignee -> {
                        val m = ctx.members.firstOrNull { it.id == t.assigneeId }
                        if (m != null) add("a" + m.id, m.name, t, order = m.name, assignee = m.id) else add("~", "Unassigned", t, unassigned = true)
                    }
                    TaskGrouping.Priority -> add(t.priority.toString(), if (t.priority.toInt() == 4) "No priority" else "Priority ${t.priority}", t)
                    TaskGrouping.Team -> {
                        // By merged full name (§4): the same team in two workspaces is one group; same-named subteams of two teams are two.
                        val id = ctx.details[t.id]?.teamId
                        val own = if (id == null) -1 else teamOrder.indexOfFirst { it.id == id }
                        val i = if (own < 0) -1 else teamKeys.indexOf(teamKeys[own])
                        if (i >= 0) add("t" + i.toString().padStart(5, '0'), TaskEdit.teamLabel(teamOrder[i], ctx.teams), t, team = teamOrder[i].id) else add("~", "No team", t)
                    }
                    TaskGrouping.Note -> {
                        val page = t.pageId?.let { id -> ctx.tree?.pages?.firstOrNull { it.id == id } }
                        val title = page?.title.orEmpty().ifEmpty { "Untitled" }
                        if (page != null) add("p" + page.id, title, t, order = title) else add("~", "Not on a page", t)
                    }
                }
            }
            fun rank(k: String) = if (k.startsWith("!")) 0 else if (k.startsWith("~")) 2 else 1
            val collator = Collator.getInstance()
            val byName = by == TaskGrouping.Assignee || by == TaskGrouping.Note
            val sortedHeads = heads.entries.sortedWith { (ka, a), (kb, b) ->
                (rank(ka) - rank(kb)).takeIf { it != 0 }
                    ?: (if (byName) collator.compare(a.order, b.order) else a.order.compareTo(b.order)).takeIf { it != 0 }
                    // Pages of one title stay in the order of their first task; people of one name go by id.
                    ?: if (by == TaskGrouping.Note) 0 else ka.compareTo(kb)
            }
            return sortedHeads.map { (k, h) -> h.block.withTasks(rows.getValue(k)) }
        }

        /**
         * "Workspace & page" (the web's `placeGroups`): each workspace in the workspace list's order; in it its pages ("Notebook › Page", by
         * name), then the tasks on pages this device has not ("Other pages"), then those on no page ("Standalone").
         */
        private fun places(list: List<Task>, sort: TaskSort, ctx: TaskContext, order: List<String>): List<TaskBlock> {
            class Place(val rank: Int, val part: Int, val label: String, val key: String, val workspaceId: String, val tasks: MutableList<Task> = mutableListOf())
            val pages = ctx.tree?.pages.orEmpty().associateBy { it.id }
            val sections = ctx.tree?.sections.orEmpty().associateBy { it.id }
            val notebooks = ctx.tree?.notebooks.orEmpty().associateBy { it.id }
            val names = ctx.workspaceNames.toMap()
            val places = LinkedHashMap<String, Place>()
            for (t in list) {
                val page = t.pageId?.let { pages[it] }
                val part = if (page != null) 0 else if (t.pageId != null) 1 else 2
                val key = t.workspaceId + ":" + (page?.id ?: if (part == 1) "~page" else "~none")
                places.getOrPut(key) {
                    val label = when {
                        page != null -> {
                            val notebook = sections[page.sectionId]?.let { notebooks[it.notebookId] }?.name
                            (if (notebook.isNullOrEmpty()) "" else "$notebook › ") + page.title.ifEmpty { "Untitled" }
                        }
                        part == 1 -> "Other pages"
                        else -> "Standalone"
                    }
                    val rank = ctx.workspaceNames.indexOfFirst { it.first == t.workspaceId }.let { if (it < 0) Int.MAX_VALUE else it }
                    Place(rank, part, label, key, t.workspaceId)
                }.tasks += t
            }
            val collator = Collator.getInstance()
            return places.values
                .sortedWith(compareBy<Place>({ it.rank }, { it.workspaceId }, { it.part }).thenBy(collator) { it.label.lowercase() }.thenBy { it.key })
                .map { p ->
                    val rows = if (sort == TaskSort.Due) {
                        p.tasks.sortedWith(compareBy<Task>({ it.dueDate ?: "9999" }, { it.priority.toInt() }, { it.dueTime ?: "99" }, { it.createdAt }))
                    } else sorted(p.tasks, sort, order)
                    TaskBlock(p.key, p.label, false, null, false, rows, workspaceId = p.workspaceId, workspace = names[p.workspaceId] ?: "Shared with you")
                }
        }
    }
}
