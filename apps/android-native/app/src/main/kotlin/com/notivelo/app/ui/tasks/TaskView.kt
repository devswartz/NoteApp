package com.notivelo.app.ui.tasks

import androidx.compose.runtime.Immutable
import com.notivelo.app.data.Due
import com.notivelo.app.data.TaskEdit
import com.notivelo.app.data.TaskGroup
import com.notivelo.core.Task
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.core.Tree
import com.notivelo.core.WorkspaceMember
import java.time.LocalDate

/*
 * How the task views are filtered, sorted and grouped: the web's `taskViews.ts` / `taskViewState.ts` and the Apple app's
 * `TaskViewState`, as one immutable value in `AppState.taskView`. Filters apply to every view (the views other than All tasks
 * are always open tasks); Status, Sort and search apply to All tasks; Group to All tasks and My Tasks.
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
    None("none", "None"), Due("due", "Due date"), Assignee("assignee", "Assignee"), Team("team", "Team"), Note("note", "Page"), Priority("priority", "Priority"),
}

enum class FilterKind(val label: String, val negatable: Boolean) {
    Status("Status", false), Assignee("Assignee", true), AssignedBy("Assigned by", true), Tags("Tags", false), NoTags("Without tags", false),
    Team("Team", true), Priority("Priority", true), Due("Due", false), Source("Source", true), Notebook("Notebook", true), Section("Section", true),
    /** One page's tasks: set by the note's Task menu ("Open in Tasks", the web's `?page=`), not in the filter menus. */
    Page("Page", false),
}

/**
 * One heading and its rows. [date]: the day it stands for; [canAdd]: "Add task" under it (with that day). The group's "Add task" also
 * starts with what the group stands for (TaskRow.tsx `InlineAdd`): its person [assigneeId] or [unassigned], and its team [teamId].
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
) {
    /** The same group with other rows (manual order). */
    fun withTasks(rows: List<Task>) = TaskBlock(key, title, overdue, date, canAdd, rows, assigneeId, unassigned, teamId)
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
    /** My Tasks: by date (the day groups), page or priority. */
    val myGroup: TaskGrouping = TaskGrouping.Due,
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

    /** The conditions other than Status (the views other than All tasks are always open). */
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
        // with the same name in two workspaces matches its own subteams in each.
        val teamNames = ctx.teams.map { it.id to it.name }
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
                (pages.isEmpty() || t.pageId in pages) &&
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
        fun sorted(list: List<Task>, by: TaskSort, order: List<String> = emptyList()): List<Task> = when (by) {
            TaskSort.Manual -> ManualOrder.apply(list, order)
            TaskSort.Due -> list.sortedWith(compareBy<Task>({ it.dueDate ?: "9999" }, { it.dueTime ?: "99" }, { it.priority.toInt() }, { it.createdAt }))
            TaskSort.Priority -> list.sortedWith(compareBy<Task>({ it.priority.toInt() }, { it.dueDate ?: "9999" }))
            TaskSort.Created -> list.sortedByDescending { it.createdAt }
            TaskSort.Title -> list.sortedWith(compareBy(String.CASE_INSENSITIVE_ORDER) { it.title })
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
            val items = sorted(list, sort, order)
            if (by == TaskGrouping.None) return listOf(TaskBlock("all", "", false, null, false, items))
            val order = mutableListOf<String>()
            val heads = HashMap<String, TaskBlock>()
            val rows = HashMap<String, MutableList<Task>>()
            // "Add task" under every group but Overdue (TaskRow.tsx), with the group's day, person or team.
            fun add(k: String, title: String, t: Task, overdue: Boolean = false, date: String? = null, assignee: String? = null, unassigned: Boolean = false, team: String? = null) {
                if (k !in heads) {
                    heads[k] = TaskBlock(k, title, overdue, date, !overdue, emptyList(), assignee, unassigned, team)
                    order += k
                }
                rows.getOrPut(k) { mutableListOf() } += t
            }
            val today = ctx.today.toString()
            val teamOrder = orderedTeams(ctx.teams)
            for (t in items) {
                when (by) {
                    TaskGrouping.None -> {}
                    TaskGrouping.Due -> {
                        val d = t.dueDate
                        if (d == null) add("~none", "No date", t)
                        else if (d < today) add("!overdue", "Overdue", t, overdue = true)
                        else add(d, dayTitle(d, ctx.today), t, date = d)
                    }
                    TaskGrouping.Assignee -> {
                        val m = ctx.members.firstOrNull { it.id == t.assigneeId }
                        if (m != null) add("a" + m.name + m.id, m.name, t, assignee = m.id) else add("~", "Unassigned", t, unassigned = true)
                    }
                    TaskGrouping.Priority -> add(t.priority.toString(), if (t.priority.toInt() == 4) "No priority" else "Priority ${t.priority}", t)
                    TaskGrouping.Team -> {
                        // By merged name (§4): the same team name in two workspaces is one group.
                        val id = ctx.details[t.id]?.teamId
                        val own = teamOrder.firstOrNull { it.id == id }
                        val i = if (own == null) -1 else teamOrder.indexOfFirst { com.notivelo.app.data.TasksAcross.nameKey(it.name) == com.notivelo.app.data.TasksAcross.nameKey(own.name) && it.parentId == null == (own.parentId == null) }
                        if (id != null && i >= 0) add("t" + i.toString().padStart(5, '0'), TaskEdit.teamLabel(teamOrder[i], ctx.teams), t, team = teamOrder[i].id) else add("~", "No team", t)
                    }
                    TaskGrouping.Note -> {
                        val page = t.pageId?.let { id -> ctx.tree?.pages?.firstOrNull { it.id == id } }
                        if (page != null) add("p" + page.title + page.id, page.title.ifEmpty { "Untitled" }, t) else add("~", "Not on a page", t)
                    }
                }
            }
            fun rank(k: String) = if (k.startsWith("!")) 0 else if (k.startsWith("~")) 2 else 1
            return order.sortedWith(compareBy<String>({ rank(it) }, { it })).map { k ->
                val h = heads.getValue(k)
                h.withTasks(rows.getValue(k))
            }
        }

        /** The day groups of Today, Upcoming and My Tasks as blocks ("Add task" under every group but Overdue). */
        fun fromGroups(groups: List<TaskGroup>): List<TaskBlock> =
            groups.map { TaskBlock(it.title, it.title, it.overdue, it.date, !it.overdue, it.tasks) }
    }
}
