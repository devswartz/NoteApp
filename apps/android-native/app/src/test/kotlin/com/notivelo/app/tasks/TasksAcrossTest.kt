package com.notivelo.app.tasks

import com.notivelo.app.data.AppState
import com.notivelo.app.data.BulkSkips
import com.notivelo.app.data.BulkText
import com.notivelo.app.data.CalendarMode
import com.notivelo.app.data.NavMemory
import com.notivelo.app.data.Tab
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.TasksAcross
import com.notivelo.app.tasks.TaskFixtures.day
import com.notivelo.app.tasks.TaskFixtures.detail
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.team
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.CalendarSet
import com.notivelo.app.ui.tasks.QuickExtras
import com.notivelo.app.ui.tasks.TaskContext
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskStatusFilter
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.core.SavedViewCalendarMode
import com.notivelo.core.SavedViewInfo
import com.notivelo.core.SavedViewPresentation
import com.notivelo.core.TaskBulkSkipReason
import com.notivelo.core.TaskTag
import com.notivelo.core.Workspace
import com.notivelo.core.WorkspaceMember
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneOffset

/** Tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4) and Calendar inside Tasks: the pure rules. */
class TasksAcrossTest {
    private val home = Workspace("w1", "Home", "owner", "2026-01-01")
    private val work = Workspace("w2", "Work", "member", "2026-01-01")
    private val club = Workspace("w3", "Club", "viewer", "2026-01-01")
    private val all = listOf(home, work, club)

    private fun view(
        id: String, shared: String? = null, picks: List<String> = emptyList(), allWs: Boolean = picks.isEmpty() && shared == null,
        gone: Boolean = false, calendar: Boolean = false, mode: SavedViewCalendarMode? = null, position: Double = 0.0,
    ) = SavedViewInfo(
        id = id, ownerId = "me", sharedWorkspaceId = shared, allWorkspaces = allWs, workspaceIds = if (shared != null) listOf(shared) else picks,
        scopeGone = gone, presentation = if (calendar) SavedViewPresentation.CALENDAR else SavedViewPresentation.LIST, calendarMode = mode,
        name = id, queryJson = "{}", position = position, createdAt = "", updatedAt = "", canEdit = true,
    )

    private fun tag(id: String, name: String) = TaskTag(id = id, name = name, color = "#111111")
    private fun member(id: String, role: String = "member") = WorkspaceMember(id, id.uppercase(), "$id@x.test", "#123456", role)

    @Test
    fun selectedAndLabel() {
        assertEquals(listOf("w1", "w2", "w3"), TasksAcross.selected(emptySet(), all))
        assertEquals(listOf("w1", "w3"), TasksAcross.selected(setOf("w3", "w1", "gone"), all))
        val some = { n: Int -> "$n workspaces" }
        assertEquals("All workspaces", TasksAcross.filterLabel(emptySet(), all, "All workspaces", some))
        assertEquals("Work", TasksAcross.filterLabel(setOf("w2"), all, "All workspaces", some))
        assertEquals("2 workspaces", TasksAcross.filterLabel(setOf("w1", "w2"), all, "All workspaces", some))
        assertEquals("All workspaces", TasksAcross.filterLabel(setOf("w1", "w2", "w3"), all, "All workspaces", some))
    }

    @Test
    fun tagsMergeAndExpandByName() {
        val tags = listOf(tag("a1", "Urgent"), tag("b1", " urgent "), tag("a2", "Home"))
        val merged = TasksAcross.mergedTags(tags)
        assertEquals(listOf("Urgent", "Home"), merged.map { it.name })
        assertEquals(listOf("a1", "b1"), merged[0].ids)
        val items = tags.map { it.id to it.name }
        assertEquals(setOf("a1", "b1"), TasksAcross.expandByName(listOf("b1"), items))
        // An id of a workspace not selected now stays (it matches again when that workspace is back).
        assertEquals(setOf("zz"), TasksAcross.expandByName(listOf("zz"), items))
    }

    @Test
    fun aTagFilterMatchesTheSameNameInEveryWorkspace() {
        val t1 = task("t1", tags = listOf("a1")).copy(workspaceId = "w1")
        val t2 = task("t2", tags = listOf("b1")).copy(workspaceId = "w2")
        val t3 = task("t3", tags = listOf("a2")).copy(workspaceId = "w1")
        val ctx = TaskContext("me", today, tags = listOf(tag("a1", "Urgent"), tag("b1", "Urgent"), tag("a2", "Home")))
        assertEquals(listOf("t1", "t2"), TaskView(tags = setOf("a1")).filter(listOf(t1, t2, t3), ctx).map { it.id })
        assertEquals(listOf("t3"), TaskView(noTags = setOf("b1")).filter(listOf(t1, t2, t3), ctx).map { it.id })
        // The workspace chips narrow it.
        assertEquals(listOf("t2"), TaskView(tags = setOf("a1")).filter(listOf(t1, t2, t3), TaskContext("me", today, tags = ctx.tags, workspaces = setOf("w2"))).map { it.id })
    }

    @Test
    fun teamsMatchAndGroupByName() {
        val staff1 = team("s1", name = "Staff")
        val staff2 = team("s2", name = "staff")
        val sub2 = team("x2", parent = "s2", name = "Kitchen")
        val a = task("a").copy(workspaceId = "w1")
        val b = task("b").copy(workspaceId = "w2")
        val c = task("c").copy(workspaceId = "w2")
        val details = mapOf("a" to detail(a, "s1"), "b" to detail(b, "s2"), "c" to detail(c, "x2"))
        val ctx = TaskContext("me", today, details = details, teams = listOf(staff1, staff2, sub2))
        assertEquals(listOf("a", "b", "c"), TaskView(teams = setOf("s1")).filter(listOf(a, b, c), ctx).map { it.id })
        assertEquals(listOf("a", "b"), TaskView(teams = setOf("s1"), includeSubteams = false).filter(listOf(a, b, c), ctx).map { it.id })
        val groups = TaskView.grouped(listOf(a, b, c), TaskGrouping.Team, TaskSort.Title, ctx)
        // "Staff" in two workspaces is one group; the subteam its own.
        assertEquals(2, groups.size)
        assertEquals(listOf("a", "b"), groups.first { g -> g.tasks.any { it.id == "a" } }.tasks.map { it.id })
    }

    @Test
    fun sharedViewsListOnlyWhileTheirWorkspaceIsInTheFilter() {
        val views = listOf(view("mine"), view("homeShared", shared = "w1", position = 1.0), view("workShared", shared = "w2", position = 2.0))
        val everything = TasksAcross.sections(views, emptySet(), all)
        assertEquals(listOf(null, "w1", "w2"), everything.map { it.workspaceId })
        val onlyWork = TasksAcross.sections(views, setOf("w2"), all)
        assertEquals(listOf(null, "w2"), onlyWork.map { it.workspaceId })
        assertEquals(listOf("mine"), onlyWork[0].views.map { it.id })
        // "My views" is always there, even empty.
        assertEquals(listOf(null), TasksAcross.sections(emptyList(), setOf("w1"), all).map { it.workspaceId })
    }

    @Test
    fun aViewOpensWithItsWorkspacesOrAsksAgain() {
        assertEquals(emptySet<String>(), TasksAcross.filterOf(view("all"), all))
        assertEquals(setOf("w2"), TasksAcross.filterOf(view("one", picks = listOf("w2", "deleted")), all))
        assertEquals(setOf("w1"), TasksAcross.filterOf(view("s", shared = "w1"), all))
        assertNull(TasksAcross.filterOf(view("gone", picks = listOf("deleted"), gone = true), all))
        assertNull(TasksAcross.filterOf(view("lost", picks = listOf("deleted")), all))
        assertEquals(emptySet<String>(), TasksAcross.filterOf(view("every", picks = listOf("w1", "w2", "w3")), all))
        assertEquals(emptyList<String>(), TasksAcross.scopeOf(setOf("w1", "w2", "w3"), all))
        assertEquals(listOf("w1", "w3"), TasksAcross.scopeOf(setOf("w3", "w1"), all))
        assertTrue(TasksAcross.scopeDiffers(view("one", picks = listOf("w2")), setOf("w1"), all))
        assertFalse(TasksAcross.scopeDiffers(view("one", picks = listOf("w2")), setOf("w2"), all))
        assertFalse(TasksAcross.scopeDiffers(view("s", shared = "w1"), setOf("w2"), all))
    }

    @Test
    fun aViewRemembersListOrCalendar() {
        assertFalse(TasksAcross.presentationDiffers(view("l"), false, CalendarMode.Week))
        assertTrue(TasksAcross.presentationDiffers(view("l"), true, CalendarMode.Month))
        assertFalse(TasksAcross.presentationDiffers(view("c", calendar = true), true, CalendarMode.Month))
        assertTrue(TasksAcross.presentationDiffers(view("c", calendar = true, mode = SavedViewCalendarMode.WEEK), true, CalendarMode.Month))
    }

    @Test
    fun quickAddOffersTheSelectedWorkspacesYouCanAddTo() {
        // Viewers are never offered; with one left there is nothing to ask.
        val one = TasksAcross.quickAddTargets(all, setOf("w2", "w3"), null, "w1")
        assertEquals(listOf("w2"), one.workspaces.map { it.id })
        assertEquals("w2", one.defaultId)
        assertFalse(one.asks)
        val two = TasksAcross.quickAddTargets(all, emptySet(), "w2", "w1")
        assertEquals(listOf("w1", "w2"), two.workspaces.map { it.id })
        assertEquals("w2", two.defaultId)
        assertTrue(two.asks)
        assertEquals("w1", TasksAcross.quickAddTargets(all, emptySet(), "w3", "w1").defaultId)
        // Only viewer workspaces selected: every workspace you can add to.
        assertEquals(listOf("w1", "w2"), TasksAcross.quickAddTargets(all, setOf("w3"), null, null).workspaces.map { it.id })
    }

    @Test
    fun aGroupsValuesCarryOverByName() {
        val state = AppState(
            workspaces = all,
            teamsBy = mapOf("w1" to listOf(team("s1", name = "Staff")), "w2" to listOf(team("s2", name = "staff"))),
            tagsBy = mapOf("w1" to listOf(tag("a1", "Urgent"), tag("a2", "Home")), "w2" to listOf(tag("b1", "urgent"))),
            membersBy = mapOf("w1" to listOf(member("ann"), member("bob")), "w2" to listOf(member("ann"))),
        )
        val moved = QuickExtras(teamId = "s1", tagIds = listOf("a1", "a2"), assignee = "bob").inWorkspace("w2", state)
        assertEquals("s2", moved.teamId)
        assertEquals(listOf("b1"), moved.tagIds)
        assertNull(moved.assignee)
        assertEquals("ann", QuickExtras(assignee = "ann").inWorkspace("w2", state).assignee)
        assertEquals(QuickExtras.ME, QuickExtras().inWorkspace("w2", state).assignee)
    }

    @Test
    fun bulkAssignShowsWhoIsNotInEveryWorkspace() {
        val tasks = listOf(task("a").copy(workspaceId = "w1"), task("b").copy(workspaceId = "w2"))
        val membersBy = mapOf("w1" to listOf(member("ann"), member("bob"), member("vic", "viewer")), "w2" to listOf(member("ann")))
        val choices = TasksAcross.assignChoices(tasks, membersBy, all)
        assertEquals(listOf("ann", "bob"), choices.map { it.id })
        assertNull(choices[0].notIn)
        assertEquals("Work", choices[1].notIn)
    }

    @Test
    fun bulkSkipsAreCountedAndSaid() {
        val (ok, viewOnly) = TasksAcross.partition(listOf("a", "b", "c")) { it != "b" }
        assertEquals(listOf("a", "c"), ok)
        assertEquals(1, viewOnly)
        val s = TasksAcross.skips(listOf(TaskBulkSkipReason.VIEW_ONLY, TaskBulkSkipReason.VIEW_ONLY, TaskBulkSkipReason.NO_SUCH_TEAM, TaskBulkSkipReason.NOT_FOUND))
        assertEquals(BulkSkips(viewOnly = 2, noTeam = 1, other = 1), s)
        assertEquals("Rescheduled · 3 tasks · 2 not changed: view only", BulkText.done("Rescheduled", 3, BulkSkips(viewOnly = 2), null))
        assertEquals("Reassigned · 1 task", BulkText.done("Reassigned", 1, BulkSkips(), null))
        assertEquals("1 skipped: no team named Staff in their workspace", BulkText.skipped(BulkSkips(noTeam = 1), "Staff"))
    }

    @Test
    fun theCalendarShowsTheListsSet() {
        val mine = task("mine", 2)
        val theirs = task("theirs", 2, assignee = "sam")
        val undated = task("undated")
        val done = task("done", 1, done = true)
        val locked = task("locked", 1, locked = true)
        val tasks = listOf(mine, theirs, undated, done, locked)
        val ctx = TaskContext("me", today)
        val my = CalendarSet.of(tasks, TaskList.My, TaskView(), ctx, everyone = false)
        assertEquals(listOf("mine"), my.byDay[day(2)]!!.map { it.id })
        assertEquals(listOf("locked"), my.byDay[day(1)]!!.map { it.id })
        assertEquals(listOf("undated"), my.undated.map { it.id })
        val allOpen = CalendarSet.of(tasks, TaskList.All, TaskView(), ctx, everyone = false)
        assertEquals(setOf("mine", "theirs"), allOpen.byDay[day(2)]!!.map { it.id }.toSet())
        assertEquals(listOf("locked"), allOpen.byDay[day(1)]!!.map { it.id })
        val allAny = CalendarSet.of(tasks, TaskList.All, TaskView(status = TaskStatusFilter.Any), ctx, everyone = false)
        assertEquals(setOf("done", "locked"), allAny.byDay[day(1)]!!.map { it.id }.toSet())
        // Filters apply as in the list.
        val p1 = CalendarSet.of(tasks + task("urgent", 3, priority = 1), TaskList.All, TaskView(priority = setOf(1)), ctx, everyone = false)
        assertEquals(listOf(day(3)), p1.byDay.keys.toList())
        assertTrue(p1.undated.isEmpty())
    }

    @Test
    fun theOldCalendarTabComesBackAsTasksShownAsACalendar() {
        val old = NavMemory.decode("""{"tab":"Calendar"}""")!!
        assertEquals(Tab.Tasks, old.tab)
        assertTrue(old.calendar)
        val s = NavMemory.of(AppState(tab = Tab.Tasks, tasksCalendar = true, calendar = com.notivelo.app.data.CalendarState(mode = CalendarMode.Week)))
        val back = NavMemory.decode(s.encode())!!.applyTasks(AppState())
        assertTrue(back.tasksCalendar)
        assertEquals(CalendarMode.Week, back.calendar.mode)
    }
}
