package com.notivelo.app.tasks

import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.MemberStats
import com.notivelo.app.ui.tasks.TeamStats
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class TeamStatsTest {
    private val now = Instant.parse("2026-11-21T12:00:00Z")

    @Test
    fun countsAPersonsTasks() {
        val tasks = listOf(
            task("late", -1, assignee = "sam"), task("today", 0, assignee = "sam"), task("later", 4, assignee = "sam"),
            task("doneRecently", done = true, assignee = "sam", completedAt = "2026-11-19T10:00:00Z"),
            task("doneLongAgo", done = true, assignee = "sam", completedAt = "2026-11-01T10:00:00Z"),
            task("mine", 0), task("nobody", assignee = null),
        )
        assertEquals(MemberStats(open = 3, overdue = 1, dueToday = 1, doneThisWeek = 1), TeamStats.of(tasks, "sam", today, now))
        assertEquals(MemberStats(1, 0, 0, 0), TeamStats.of(tasks, null, today, now))
    }

    @Test
    fun teamListsEveryOpenTaskWithoutACount() {
        val b = TaskBuckets(listOf(task("a", assignee = "sam"), task("b"), task("c", done = true)), "me", today, ZoneId.of("UTC")) { null }
        assertEquals(listOf("a", "b"), b.list(TaskList.Team).map { it.id })
        assertEquals(0, b.count(TaskList.Team))
    }
}
