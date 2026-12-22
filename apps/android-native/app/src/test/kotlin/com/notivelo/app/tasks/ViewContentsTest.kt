package com.notivelo.app.tasks

import com.notivelo.app.data.TaskList
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.TaskContext
import com.notivelo.app.ui.tasks.TaskStatusFilter
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewContents
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.ZoneId

/** What a list shows, open and Completed (the shared cases cover the web's rules; here: whose tasks, and the app's own parts). */
class ViewContentsTest {
    private val utc = ZoneId.of("UTC")
    private val ctx = TaskContext("me", today)

    private fun done(id: String, at: String, due: Int? = null, by: String = "me") = task(id, due, assignee = by, done = true, completedAt = at)

    private val tasks = listOf(
        task("open", 0), done("now", "2026-11-21T09:00:00Z", due = 3), done("before", "2026-11-20T09:00:00Z", due = 0),
        done("theirs", "2026-11-21T10:00:00Z", due = 3, by = "sam"),
    )

    private fun completed(list: TaskList, everyone: Boolean = false) =
        ViewContents.of(tasks, list, TaskView.of(list).copy(showCompleted = true), ctx, utc, everyone).completed?.map { it.id }

    @Test
    fun completedShowsOnlyWhenAskedFor() {
        for (list in TaskList.entries) assertNull(list.name, ViewContents.of(tasks, list, TaskView.of(list), ctx, utc).completed)
        assertEquals(listOf("now"), completed(TaskList.Today))
        assertEquals(listOf("now"), completed(TaskList.Upcoming))
        assertEquals(listOf("theirs", "now"), completed(TaskList.Upcoming, everyone = true))
        assertEquals(listOf("now", "before"), completed(TaskList.My))
        assertEquals(listOf("theirs", "now", "before"), completed(TaskList.All))
    }

    @Test
    fun statusCompletedLeavesTheOpenTasksOut() {
        val c = ViewContents.of(tasks, TaskList.Today, TaskView.of(TaskList.Today).copy(status = TaskStatusFilter.Done), ctx, utc)
        assertEquals(emptyList<String>(), c.ids)
        assertEquals(listOf("now"), c.completed?.map { it.id })
    }

    @Test
    fun anAssigneeConditionCountsOnlyWhereOthersTasksShow() {
        val sams = TaskView(assignee = setOf("sam"))
        val list = listOf(task("mine", 1), task("sams", 1, assignee = "sam"))
        assertEquals(listOf("mine"), ViewContents.of(list, TaskList.Upcoming, sams, ctx, utc).ids)
        assertEquals(listOf("sams"), ViewContents.of(list, TaskList.Upcoming, sams, ctx, utc, everyone = true).ids)
        assertEquals(listOf("mine"), ViewContents.of(list, TaskList.My, sams, ctx, utc).ids)
        assertEquals(listOf("sams"), ViewContents.of(list, TaskList.Team, sams, ctx, utc).ids)
    }

    @Test
    fun finishedTasksStandUnderTheDayTheyWereFinishedHere() {
        val late = listOf(done("a", "2026-11-21T01:00:00Z"), done("b", "2026-11-20T12:00:00Z"), done("c", "2026-11-18T12:00:00Z"))
        assertEquals(listOf("Today", "Yesterday", "Wed 18 Nov"), ViewContents.byDay(late, today, utc).map { it.first })
        // One in the morning in London is still the evening before in New York.
        assertEquals(listOf(listOf("a", "b"), listOf("c")), ViewContents.byDay(late, today, ZoneId.of("America/New_York")).map { (_, t) -> t.map { it.id } })
    }
}
