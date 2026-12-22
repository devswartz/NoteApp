package com.notivelo.app.tasks

import com.notivelo.app.data.TaskList
import com.notivelo.app.notebook
import com.notivelo.app.page
import com.notivelo.app.section
import com.notivelo.app.tasks.TaskFixtures.day
import com.notivelo.app.tasks.TaskFixtures.detail
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.team
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.FilterKind
import com.notivelo.app.ui.tasks.TaskContext
import com.notivelo.app.ui.tasks.TaskDueFilter
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskStatusFilter
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.core.Task
import com.notivelo.core.TaskTag
import com.notivelo.core.Tree
import com.notivelo.core.WorkspaceMember
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskViewTest {
    private val tree = Tree(
        notebooks = listOf(notebook("nb1", "Work"), notebook("nb2", "Home")),
        sections = listOf(section("s1", "nb1", "Plans"), section("s1a", "nb1", "Sub", parent = "s1"), section("s2", "nb2", "Chores")),
        pages = listOf(page("p1", "s1"), page("p1a", "s1a"), page("p2", "s2")),
    )
    private val members = listOf(
        WorkspaceMember("me", "Me Myself", "me@x", "#000", "owner"),
        WorkspaceMember("sam", "Sam", "sam@x", "#000", "member"),
        WorkspaceMember("ann", "Ann", "ann@x", "#000", "member"),
    )
    private val teams = listOf(team("staff", name = "Staff"), team("worship", parent = "staff", name = "Worship"), team("other", name = "Other"))

    private fun ctx(vararg withTeam: Pair<Task, String?>) = TaskContext(
        "me", today, withTeam.associate { (t, tm) -> t.id to detail(t, team = tm) }, teams, tree, members,
        listOf(TaskTag("x", "launch", "#000"), TaskTag("y", "meet", "#000")),
    )

    private fun ids(list: List<Task>) = list.map { it.id }

    @Test
    fun assigneeWithIsAndIsNot() {
        val tasks = listOf(task("mine"), task("sams", assignee = "sam"), task("nobody", assignee = null))
        val v = TaskView().toggled(FilterKind.Assignee, "me").toggled(FilterKind.Assignee, "unassigned")
        assertEquals(listOf("mine", "nobody"), ids(v.filter(tasks, ctx())))
        assertEquals(listOf("sams"), ids(v.negate(FilterKind.Assignee, true).filter(tasks, ctx())))
        assertEquals(listOf("sams"), ids(TaskView(assignee = setOf("others")).filter(tasks, ctx())))
    }

    @Test
    fun priorityDueAndSource() {
        val tasks = listOf(task("p1late", -1, priority = 1, page = "p1"), task("p4week", 5), task("later", 10, page = "p2"), task("none"))
        assertEquals(listOf("p1late"), ids(TaskView(priority = setOf(1)).filter(tasks, ctx())))
        assertEquals(listOf("p1late"), ids(TaskView(due = TaskDueFilter.Overdue).filter(tasks, ctx())))
        assertEquals(listOf("p1late", "p4week"), ids(TaskView(due = TaskDueFilter.Week).filter(tasks, ctx())))
        assertEquals(listOf("none"), ids(TaskView(due = TaskDueFilter.None).filter(tasks, ctx())))
        assertEquals(listOf("p1late", "later"), ids(TaskView(source = setOf("notes")).filter(tasks, ctx())))
        assertEquals(listOf("p4week", "none"), ids(TaskView(source = setOf("standalone")).filter(tasks, ctx())))
    }

    @Test
    fun notebookAndSectionIncludeSubsections() {
        val tasks = listOf(task("a", page = "p1"), task("b", page = "p1a"), task("c", page = "p2"), task("d"))
        assertEquals(listOf("a", "b"), ids(TaskView(notebooks = setOf("nb1")).filter(tasks, ctx())))
        assertEquals(listOf("a", "b"), ids(TaskView(sections = setOf("s1")).filter(tasks, ctx())))
        assertEquals(listOf("b"), ids(TaskView(sections = setOf("s1a")).filter(tasks, ctx())))
        assertEquals(listOf("c", "d"), ids(TaskView(notebooks = setOf("nb1"), negated = setOf(FilterKind.Notebook)).filter(tasks, ctx())))
    }

    @Test
    fun tagsAnyAndWithoutTags() {
        val tasks = listOf(task("x", tags = listOf("x")), task("xy", tags = listOf("x", "y")), task("none"))
        assertEquals(listOf("x", "xy"), ids(TaskView(tags = setOf("x")).filter(tasks, ctx())))
        assertEquals(listOf("x", "none"), ids(TaskView(noTags = setOf("y")).filter(tasks, ctx())))
    }

    @Test
    fun teamsWithAndWithoutSubteams() {
        val a = task("a")
        val b = task("b")
        val c = task("c")
        val context = ctx(a to "staff", b to "worship", c to null)
        assertEquals(listOf("a", "b"), ids(TaskView(teams = setOf("staff")).filter(listOf(a, b, c), context)))
        assertEquals(listOf("a"), ids(TaskView(teams = setOf("staff"), includeSubteams = false).filter(listOf(a, b, c), context)))
        assertEquals(listOf("c"), ids(TaskView(teams = setOf("none")).filter(listOf(a, b, c), context)))
        assertEquals(listOf("c"), ids(TaskView(teams = setOf("staff"), negated = setOf(FilterKind.Team)).filter(listOf(a, b, c), context)))
    }

    @Test
    fun searchOnlyWhenAsked() {
        val tasks = listOf(task("a", title = "Call Sam"), task("b", title = "Write"))
        val v = TaskView(q = "sam")
        assertEquals(2, v.filter(tasks, ctx()).size)
        assertEquals(listOf("a"), ids(v.filter(tasks, ctx(), includeSearch = true)))
    }

    @Test
    fun sorts() {
        val tasks = listOf(
            task("b", 2, priority = 3, title = "beta", created = "2026-11-02"), task("a", 1, priority = 4, title = "Alpha", created = "2026-11-03"),
            task("c", null, priority = 1, title = "gamma", created = "2026-11-01"),
        )
        assertEquals(listOf("a", "b", "c"), ids(TaskView.sorted(tasks, TaskSort.Due)))
        assertEquals(listOf("c", "b", "a"), ids(TaskView.sorted(tasks, TaskSort.Priority)))
        assertEquals(listOf("a", "b", "c"), ids(TaskView.sorted(tasks, TaskSort.Created)))
        assertEquals(listOf("a", "b", "c"), ids(TaskView.sorted(tasks, TaskSort.Title)))
    }

    @Test
    fun groupsAsTheWeb() {
        val late = task("late", -2)
        val now = task("now", 0, assignee = "sam")
        val next = task("next", 1, page = "p1", assignee = null)
        val none = task("none")
        val all = listOf(none, next, now, late)
        val context = ctx(late to "worship", now to "staff")
        val byDue = TaskView.grouped(all, TaskGrouping.Due, TaskSort.Due, context)
        assertEquals(listOf("Overdue", "Today · Sat 21 Nov", "Tomorrow · Sun 22 Nov", "No date"), byDue.map { it.title })
        assertTrue(byDue[0].overdue && !byDue[0].canAdd)
        assertEquals(day(1), byDue[2].date)
        assertTrue(byDue[3].canAdd)
        val byPerson = TaskView.grouped(all, TaskGrouping.Assignee, TaskSort.Due, context)
        assertEquals(listOf("Me Myself", "Sam", "Unassigned"), byPerson.map { it.title })
        // "Add task" under every group but Overdue, starting with the group's person (or Unassigned) and team.
        assertTrue(byPerson.all { it.canAdd })
        assertEquals("sam", byPerson[1].assigneeId)
        assertTrue(byPerson[2].unassigned && byPerson[2].assigneeId == null)
        val byTeam = TaskView.grouped(all, TaskGrouping.Team, TaskSort.Due, context)
        assertEquals(listOf("Staff", "Staff › Worship", "No team"), byTeam.map { it.title })
        assertEquals(listOf("staff", "worship", null), byTeam.map { it.teamId })
        assertEquals(listOf("No priority"), TaskView.grouped(all, TaskGrouping.Priority, TaskSort.Due, context).map { it.title })
        assertEquals(listOf("p1", "Not on a page"), TaskView.grouped(all, TaskGrouping.Note, TaskSort.Due, context).map { it.title })
        assertEquals(1, TaskView.grouped(all, TaskGrouping.None, TaskSort.Due, context).size)
    }

    @Test
    fun pageIsAndIsNot() {
        val tasks = listOf(task("a", page = "p1"), task("b", page = "p2"), task("c"))
        val v = TaskView().copy(pages = setOf("p1"))
        assertEquals(listOf("a"), ids(v.filter(tasks, ctx())))
        assertEquals(listOf("b", "c"), ids(v.negate(FilterKind.Page, true).filter(tasks, ctx())))
    }

    @Test
    fun aSubteamMatchesOnlyUnderItsOwnTeam() {
        val two = listOf(team("staff", name = "Staff"), team("staffMusic", parent = "staff", name = "Music"), team("youth", name = "Youth"), team("youthMusic", parent = "youth", name = "Music"), team("staff2", name = "staff"), team("staff2Music", parent = "staff2", name = "music"))
        val a = task("a")
        val b = task("b")
        val c = task("c")
        val context = TaskContext("me", today, listOf(a to "staffMusic", b to "youthMusic", c to "staff2Music").associate { (t, tm) -> t.id to detail(t, team = tm) }, two)
        // The same team of another workspace counts; the one under Youth does not.
        assertEquals(listOf("a", "c"), ids(TaskView(teams = setOf("staffMusic")).filter(listOf(a, b, c), context)))
        assertEquals(listOf("b"), ids(TaskView(teams = setOf("youthMusic")).filter(listOf(a, b, c), context)))
        assertEquals(listOf(listOf("a", "c"), listOf("b")), TaskView.grouped(listOf(a, b, c), TaskGrouping.Team, TaskSort.Due, context).map { ids(it.tasks) })
    }

    @Test
    fun twoPeopleOfOneNameAreTwoGroups() {
        val people = listOf(WorkspaceMember("s1", "Sam Lee", "s1@x", "#000", "member"), WorkspaceMember("s2", "Sam Lee", "s2@x", "#000", "member"), WorkspaceMember("b", "bo", "b@x", "#000", "member"))
        val groups = TaskView.grouped(listOf(task("x", assignee = "s2"), task("y", assignee = "s1"), task("z", assignee = "b")), TaskGrouping.Assignee, TaskSort.Due, TaskContext("me", today, members = people))
        assertEquals(listOf("bo", "Sam Lee", "Sam Lee"), groups.map { it.title })
        assertEquals(listOf("b", "s1", "s2"), groups.map { it.assigneeId })
    }

    @Test
    fun myTasksStartByWorkspaceAndPage() {
        assertEquals(TaskGrouping.Place, TaskView.of(TaskList.My).group)
        val context = TaskContext("me", today, tree = tree, workspaceNames = listOf("w" to "Work", "h" to "Home"))
        val groups = TaskView.grouped(
            listOf(task("home").copy(workspaceId = "h"), task("free"), task("unseen", page = "gone"), task("onPage", page = "p1")), TaskGrouping.Place, TaskSort.Due, context,
        )
        assertEquals(listOf("Work" to "Work › p1", "Work" to "Other pages", "Work" to "Standalone", "Home" to "Standalone"), groups.map { it.workspace to it.title })
    }

    @Test
    fun togglesChipsAndClearing() {
        var v = TaskView().toggled(FilterKind.Priority, "1").toggled(FilterKind.Priority, "2").toggled(FilterKind.Status, "done")
        assertTrue(v.has(FilterKind.Priority, "2"))
        v = v.toggled(FilterKind.Priority, "2")
        assertFalse(v.has(FilterKind.Priority, "2"))
        assertEquals(TaskStatusFilter.Done, v.status)
        assertEquals(listOf(FilterKind.Status, FilterKind.Priority), v.activeKinds)
        assertEquals(listOf(FilterKind.Priority), v.activeFilters)
        v = v.copy(assignee = setOf("me", "sam", "ann", "unassigned")).negate(FilterKind.Assignee, true)
        assertEquals(Triple("Assignee", "is not", "Ann, Me +2"), v.chip(FilterKind.Assignee, ctx()))
        assertEquals("Priority: Priority 1", v.summary(FilterKind.Priority, ctx()))
        assertEquals("Team: Staff only", TaskView(teams = setOf("staff"), includeSubteams = false).summary(FilterKind.Team, ctx()))
        val cleared = v.clearedAll()
        assertTrue(cleared.activeKinds.isEmpty())
        assertTrue(cleared.negated.isEmpty())
    }
}
