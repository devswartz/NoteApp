package com.notivelo.app.ui.tasks

import com.notivelo.app.data.Due
import com.notivelo.app.data.TaskList
import com.notivelo.core.Task
import java.time.Instant
import java.time.LocalDate

/** What an empty view offers (tasks-page.md §4.8): at most one button. */
enum class EmptyAction { Upcoming, NewTask, Reset, AllWorkspaces }

/** An empty view: emoji, bold line, one muted sentence, at most one button. */
data class EmptyText(val emoji: String?, val title: String, val text: String?, val action: EmptyAction?)

/** The workspace chips off: every workspace's tasks ("Nothing in Work · 14 tasks in other workspaces"). */
fun TaskContext.allWorkspaces(): TaskContext = TaskContext(me, today, details, teams, tree, members, tags, emptySet(), wsOrder, zone)

/**
 * The task views' rules (docs/design/tasks-page.md, the web's `viewSetup.ts`, `taskViews.ts` and `ListViews.tsx`), pure so the JVM
 * tests load them. A view is a starting set (its base: [TaskList]) plus a setup ([TaskView]: filters, search, sort, group, Completed);
 * the setup it opens with is "opened" (a built-in view's [defaults], or what a saved view stores). Filters narrow it, Reset goes back.
 */
object TaskViews {
    /** Upcoming covers tomorrow through this many days ahead (today belongs to Today). */
    const val UPCOMING_DAYS = 14L

    /** How a built-in view opens: no filters, sorted by due date, My Tasks by workspace and page, Team by assignee, All ungrouped. */
    fun defaults(base: TaskList): TaskView = TaskView(
        group = when (base) {
            TaskList.All -> TaskGrouping.None
            TaskList.Team -> TaskGrouping.Assignee
            TaskList.My -> TaskGrouping.Place
            TaskList.Today, TaskList.Upcoming -> TaskGrouping.Due
        },
    )

    /** Today, Upcoming and My Tasks only show your tasks: their Me chip is locked and the Assignee filter doesn't apply. */
    fun lockedMe(base: TaskList) = base == TaskList.Today || base == TaskList.Upcoming || base == TaskList.My

    /** The filters as they apply to [base]. */
    fun effective(base: TaskList, v: TaskView): TaskView =
        if (lockedMe(base)) v.copy(assignee = emptySet(), negated = v.negated - FilterKind.Assignee) else v

    fun isMine(t: Task, me: String?) = me != null && t.assigneeId == me

    /** A view's starting set: Today = mine due today or earlier; Upcoming = mine due tomorrow through 14 days; My = mine; All, Team = all. */
    fun inBase(base: TaskList, me: String?, today: LocalDate): (Task) -> Boolean {
        val t = today.toString()
        val last = today.plusDays(UPCOMING_DAYS).toString()
        return when (base) {
            TaskList.Today -> { x -> isMine(x, me) && x.dueDate?.let { it <= t } == true }
            TaskList.Upcoming -> { x -> isMine(x, me) && x.dueDate?.let { it > t && it <= last } == true }
            TaskList.My -> { x -> isMine(x, me) }
            TaskList.All, TaskList.Team -> { _ -> true }
        }
    }

    /** The rows a list has: an undated subtask whose parent is listed sits under it, not in a row of its own (`ownRows`). */
    fun ownRows(list: List<Task>): List<Task> {
        val shown = list.mapTo(HashSet()) { it.id }
        return list.filter { it.parentId == null || it.dueDate != null || it.parentId !in shown }
    }

    /**
     * The open tasks a view lists: its base, the workspace chips (in [ctx]), the filters and the search. [fold]: the task model's
     * subtask rule is on, so each task counts once ([ownRows]).
     */
    fun shown(tasks: List<Task>, base: TaskList, v: TaskView, ctx: TaskContext, fold: Boolean): List<Task> {
        val fits = inBase(base, ctx.me, ctx.today)
        val open = tasks.filter { !it.done && !it.locked && fits(it) }
        val list = effective(base, v).filter(open, ctx, includeSearch = true)
        return if (fold) ownRows(list) else list
    }

    /** The panel's count: what the view lists as it opens. */
    fun count(tasks: List<Task>, base: TaskList, ctx: TaskContext, fold: Boolean): Int = shown(tasks, base, defaults(base), ctx, fold).size

    /** Filters or search narrow the view beyond how it opened (not only its layout). */
    fun narrowed(current: TaskView, opened: TaskView): Boolean =
        current.copy(q = current.q.trim(), sort = opened.sort, group = opened.group, showCompleted = opened.showCompleted) != opened

    /** Anything differs from how it opened (filters, search, group, sort, Completed). */
    fun dirty(current: TaskView, opened: TaskView): Boolean = current != opened

    /** The ribbon Filter button's badge: the conditions on (not the locked Me), and search. */
    fun filterCount(base: TaskList, v: TaskView): Int = effective(base, v).activeKinds.size + (if (v.q.isNotBlank()) 1 else 0)

    /** The Me chip: Assignee is exactly me. */
    fun meOn(v: TaskView): Boolean = v.assignee == setOf("me") && FilterKind.Assignee !in v.negated

    fun toggleMe(v: TaskView): TaskView =
        if (meOn(v)) v.copy(assignee = emptySet(), negated = v.negated - FilterKind.Assignee) else v.copy(assignee = setOf("me"), negated = v.negated - FilterKind.Assignee)

    /** Today's groups: Overdue (when there is any), then "Today · Sat 21 Nov" (always, with its "Add task"). */
    fun todayGroups(rows: List<Task>, ctx: TaskContext, sort: TaskSort): List<TaskBlock> {
        val t = ctx.today.toString()
        val over = TaskView.sorted(rows.filter { it.dueDate?.let { d -> d < t } == true }, sort)
        val due = TaskView.sorted(rows.filter { it.dueDate == t }, sort)
        val out = mutableListOf<TaskBlock>()
        if (over.isNotEmpty()) out += TaskBlock("!overdue", "Overdue", true, null, false, over)
        out += TaskBlock(t, "Today · " + Due.fmt(ctx.today, "EEE d MMM"), false, t, true, due)
        return out
    }

    /** The days Upcoming covers: tomorrow through [UPCOMING_DAYS] ahead. */
    fun upcomingDays(today: LocalDate): List<LocalDate> = (1..UPCOMING_DAYS).map { today.plusDays(it) }

    /** "Tomorrow", then "Wed 10 Dec". */
    fun upcomingTitle(d: LocalDate, today: LocalDate): String = if (d == today.plusDays(1)) "Tomorrow" else Due.fmt(d, "EEE d MMM")

    /** Upcoming: one group per day that has tasks, tomorrow first. */
    fun upcomingGroups(rows: List<Task>, ctx: TaskContext, sort: TaskSort): List<TaskBlock> = upcomingDays(ctx.today).mapNotNull { d ->
        val ds = d.toString()
        val tasks = rows.filter { it.dueDate == ds }
        if (tasks.isEmpty()) null else TaskBlock(ds, upcomingTitle(d, ctx.today), false, ds, true, TaskView.sorted(tasks, sort))
    }

    /** Upcoming's strip: tasks per day of the next 14. */
    fun dayCounts(rows: List<Task>, today: LocalDate): List<Pair<LocalDate, Int>> {
        val by = rows.groupingBy { it.dueDate }.eachCount()
        return upcomingDays(today).map { it to (by[it.toString()] ?: 0) }
    }

    private val byDueThenPriority = compareBy<Task>({ it.dueDate ?: "9999" }, { it.priority.toInt() }, { it.dueTime ?: "99" }, { it.createdAt })

    /**
     * My Tasks (`placeGroups`): by workspace (in the user's order), then notebook › page by name, tasks on no page last in each
     * workspace ("Standalone"). Inside a group: due date (undated last), then priority, unless another sort is picked.
     */
    fun placeGroups(list: List<Task>, ctx: TaskContext, sort: TaskSort): List<TaskBlock> {
        val tree = ctx.tree
        val pages = tree?.pages?.associateBy { it.id } ?: emptyMap()
        val sectionNb = tree?.sections?.associate { it.id to it.notebookId } ?: emptyMap()
        val nbName = tree?.notebooks?.associate { it.id to it.name } ?: emptyMap()
        val wsRank = ctx.wsOrder.mapIndexed { i, w -> w.first to i }.toMap()
        val wsName = ctx.wsOrder.toMap()
        class G(val key: String, val label: String, val ws: String, val r0: Int, val r1: Int, val tasks: MutableList<Task>)
        val map = LinkedHashMap<String, G>()
        for (t in list) {
            val page = t.pageId?.let { pages[it] }
            val nb = page?.let { p -> sectionNb[p.sectionId]?.let { nbName[it] } }
            val pageKey = page?.id ?: if (t.pageId != null) "~page" else "~none"
            val key = t.workspaceId + ":" + pageKey
            val g = map.getOrPut(key) {
                val label = when {
                    page != null -> (if (nb != null) "$nb › " else "") + page.title.ifEmpty { "Untitled" }
                    t.pageId != null -> "Other pages"
                    else -> "Standalone"
                }
                G(key, label, t.workspaceId, wsRank[t.workspaceId] ?: 1_000_000, if (page != null) 0 else if (t.pageId != null) 1 else 2, mutableListOf())
            }
            g.tasks += t
        }
        return map.values.sortedWith(compareBy<G>({ it.r0 }, { it.ws }, { it.r1 }, { it.label.lowercase() }, { it.key })).map { g ->
            val rows = if (sort == TaskSort.Due) g.tasks.sortedWith(byDueThenPriority) else TaskView.sorted(g.tasks, sort)
            TaskBlock(g.key, g.label, false, null, false, rows, section = wsName[g.ws] ?: "Shared with you")
        }
    }

    /** The groups a view shows: Today and Upcoming have their own day groups when grouped by due date. */
    fun blocks(rows: List<Task>, base: TaskList, v: TaskView, ctx: TaskContext): List<TaskBlock> = when {
        v.group == TaskGrouping.Due && base == TaskList.Today -> todayGroups(rows, ctx, v.sort)
        v.group == TaskGrouping.Due && base == TaskList.Upcoming -> upcomingGroups(rows, ctx, v.sort)
        else -> {
            val bs = TaskView.grouped(rows, v.group, v.sort, ctx)
            // "Add task" under a group: not in All tasks, Team or the workspace-and-page groups.
            if (base == TaskList.All || base == TaskList.Team || v.group == TaskGrouping.Place) bs.map { it.with(canAdd = false) } else bs
        }
    }

    /** "7 open · 2 overdue · 3 done this week". */
    fun statsNote(s: MemberStats): String =
        "${s.open} open" + (if (s.overdue > 0) " · ${s.overdue} overdue" else "") + " · ${s.doneThisWeek} done this week"

    /** Grouped by Assignee or Team: each header gets the old Team card's numbers (over every task, not only the shown ones). */
    fun withStats(blocks: List<TaskBlock>, by: TaskGrouping, all: List<Task>, ctx: TaskContext, now: Instant): List<TaskBlock> {
        if (by != TaskGrouping.Assignee && by != TaskGrouping.Team) return blocks
        return blocks.map { b ->
            val s = if (by == TaskGrouping.Assignee) {
                TeamStats.of(all, b.ref, ctx.today, now)
            } else {
                val scoped = all.filter { t -> ctx.details[t.id]?.teamId == b.ref }
                scoped.map { it.assigneeId }.distinct().map { TeamStats.of(scoped, it, ctx.today, now) }
                    .fold(MemberStats(0, 0, 0, 0)) { a, x -> MemberStats(a.open + x.open, a.overdue + x.overdue, a.dueToday + x.dueToday, a.doneThisWeek + x.doneThisWeek) }
            }
            b.with(note = statsNote(s), noteDanger = s.overdue > 0)
        }
    }

    fun completedDay(t: Task, ctx: TaskContext): LocalDate? = t.completedAt?.let {
        try {
            Instant.parse(it).atZone(ctx.zone).toLocalDate()
        } catch (e: Exception) {
            null
        }
    }

    /**
     * The finished tasks that belong to a view (its Completed section, or Status: Completed), newest first: Today = mine done today;
     * Upcoming = mine due in its window; My = mine; All, Team = all. The view's filters and search apply.
     */
    fun done(tasks: List<Task>, base: TaskList, v: TaskView, ctx: TaskContext): List<Task> {
        val me = ctx.me
        val t = ctx.today.toString()
        val last = ctx.today.plusDays(UPCOMING_DAYS).toString()
        val fits: (Task) -> Boolean = when (base) {
            TaskList.Today -> { x -> isMine(x, me) && completedDay(x, ctx) == ctx.today }
            TaskList.Upcoming -> { x -> isMine(x, me) && x.dueDate?.let { it > t && it <= last } == true }
            TaskList.My -> { x -> isMine(x, me) }
            TaskList.All, TaskList.Team -> { _ -> true }
        }
        val list = tasks.filter { it.done && !it.locked && fits(it) }
        return effective(base, v).filter(list, ctx, includeSearch = true).sortedByDescending { it.completedAt ?: "" }
    }

    /** Finished tasks by completion day, newest first: "Today", "Yesterday", "Mon 30 Nov". */
    fun doneGroups(done: List<Task>, ctx: TaskContext): List<TaskBlock> {
        val out = LinkedHashMap<String, MutableList<Task>>()
        for (t in done) {
            val d = completedDay(t, ctx)
            val title = when {
                d == null -> "Earlier"
                d == ctx.today -> "Today"
                d == ctx.today.minusDays(1) -> "Yesterday"
                d.year == ctx.today.year -> Due.fmt(d, "EEE d MMM")
                else -> Due.fmt(d, "d MMM yyyy")
            }
            out.getOrPut(title) { mutableListOf() } += t
        }
        return out.map { (k, v) -> TaskBlock("done:$k", k, false, null, false, v) }
    }

    /**
     * The empty view (§4.8). [total]: what the view lists as it opens; [outside]: what it would list with every workspace on;
     * [chipNames]: the workspaces whose chips are on.
     */
    fun empty(base: TaskList, v: TaskView, narrowed: Boolean, total: Int, ctx: TaskContext, chipNames: List<String>, outside: Int, canEdit: Boolean): EmptyText {
        if (narrowed) {
            if (total == 0) return EmptyText(null, "No tasks match", null, EmptyAction.Reset)
            val e = effective(base, v)
            val words = e.activeKinds.map { e.summary(it, ctx) }
            val q = v.q.trim()
            val what = when {
                words.isNotEmpty() -> words[0] + if (words.size > 1) " and ${words.size - 1} more filter${if (words.size > 2) "s" else ""}" else ""
                q.isNotEmpty() -> "Searching “$q”"
                else -> "These filters"
            }
            val verb = if (words.size == 1 || (words.isEmpty() && q.isNotEmpty())) "hides" else "hide"
            return EmptyText(null, "No tasks match", "$what $verb $total task${if (total == 1) "" else "s"}.", EmptyAction.Reset)
        }
        if (ctx.workspaces.isNotEmpty() && outside > 0) {
            return EmptyText(
                null, "Nothing in ${chipNames.joinToString(", ").ifEmpty { "these workspaces" }}",
                "$outside task${if (outside == 1) "" else "s"} in other workspaces.", EmptyAction.AllWorkspaces,
            )
        }
        val newTask = if (canEdit) EmptyAction.NewTask else null
        return when (base) {
            TaskList.Today -> EmptyText("☀️", "All clear for today", "Nothing due today or overdue.", EmptyAction.Upcoming)
            TaskList.Upcoming -> EmptyText("📅", "Nothing scheduled", "Tasks with a due date in the next two weeks show here.", newTask)
            TaskList.My -> EmptyText("📥", "Nothing assigned to you", null, newTask)
            TaskList.All, TaskList.Team -> EmptyText("✅", "No tasks yet", "Add one here, or type [] on any page.", newTask)
        }
    }

    /** "Saved view · My Tasks, Work, Tags: Urgent, “text”". */
    fun savedSubtitle(base: TaskList, v: TaskView, ctx: TaskContext, workspaceNames: List<String>): String {
        val e = effective(base, v)
        val parts = listOf(base.title) + workspaceNames + e.activeKinds.map { e.summary(it, ctx) } + listOfNotNull(v.q.trim().takeIf { it.isNotEmpty() }?.let { "“$it”" })
        return "Saved view · " + parts.joinToString(", ")
    }

    // Saved views' order (the web's `positionAt` and `moveSavedView`).

    /** A position that puts an item at [index] among [sibs] (sorted positions, without the item). */
    fun positionAt(sibs: List<Double>, index: Int): Double = when {
        sibs.isEmpty() -> 1.0
        index >= sibs.size -> sibs.last() + 1
        index <= 0 -> sibs.first() - 1
        else -> (sibs[index - 1] + sibs[index]) / 2
    }

    /** The position that moves [id] [by] places (-1 up, 1 down) among [order] (ids and positions, in order); null at either end. */
    fun moved(order: List<Pair<String, Double>>, id: String, by: Int): Double? {
        val from = order.indexOfFirst { it.first == id }
        if (from < 0) return null
        val sibs = order.filter { it.first != id }.map { it.second }
        val index = from + by
        if (index < 0 || index > sibs.size || index == from) return null
        return positionAt(sibs, index)
    }

    // Selection (tasks-page.md §5).

    /** What the ribbon, the bar and the keys act on: the selection, else the focused row. */
    fun targets(selection: Set<String>, focus: String?, visible: List<String>): List<String> =
        if (selection.isNotEmpty()) visible.filter { it in selection } + selection.filter { it !in visible } else listOfNotNull(focus?.takeIf { it in visible })

    /** Shift+↑/↓: the focused row and the next one join the selection; the focus moves. */
    fun extend(ids: List<String>, selection: Set<String>, focus: String?, by: Int): Pair<Set<String>, String?> {
        val next = TaskKeys.move(ids, focus, by) ?: return selection to focus
        return (selection + listOfNotNull(focus?.takeIf { it in ids }) + next) to next
    }

    /** A group's select box: all of its rows picked → none, else all. */
    fun toggleGroup(selection: Set<String>, group: List<String>): Set<String> =
        if (group.isNotEmpty() && group.all { it in selection }) selection - group.toSet() else selection + group

    /** The tags every one of [tasks] has (the bulk Tags menu ticks these). */
    fun commonTags(tasks: List<Task>): List<String> =
        tasks.map { it.tagIds.toSet() }.reduceOrNull { a, b -> a intersect b }?.let { common -> tasks.first().tagIds.filter { it in common } } ?: emptyList()

    /** A task's tags after the bulk menu added and removed some. */
    fun retag(tags: List<String>, added: Collection<String>, removed: Collection<String>): List<String> =
        tags.filter { it !in removed } + added.filter { it !in tags }

    /** Tab: the task to make [id] a subtask of: the row above (its parent when it is a subtask itself). */
    fun parentAbove(ids: List<String>, tasks: List<Task>, id: String): String? {
        val i = ids.indexOf(id)
        if (i <= 0) return null
        val above = tasks.firstOrNull { it.id == ids[i - 1] } ?: return null
        return (above.parentId ?: above.id).takeIf { it != id }
    }
}
