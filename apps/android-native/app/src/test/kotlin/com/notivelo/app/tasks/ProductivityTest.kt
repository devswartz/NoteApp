package com.notivelo.app.tasks

import com.notivelo.app.data.AppState
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.Productivity
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Test

class ProductivityTest {
    private val utc = ZoneId.of("UTC")
    private fun done(id: String, day: String, by: String = "me") = task(id, done = true, assignee = by, completedAt = "${day}T10:00:00Z")

    @Test
    fun streakAndWeek() {
        val tasks = listOf(
            done("a", "2026-11-21"), done("b", "2026-11-21"), done("c", "2026-11-20"), done("d", "2026-11-19"),
            done("e", "2026-11-17"), done("f", "2026-11-21", by = "sam"), task("open", 0),
        )
        val p = Productivity.of(tasks, "me", today, utc) { it.assigneeId }
        assertEquals(2, p.doneToday)
        assertEquals(3, p.streak)
        assertEquals(listOf(0, 0, 1, 0, 1, 1, 2), p.week)
    }

    @Test
    fun aStreakEndingYesterdayStillCounts() {
        val p = Productivity.of(listOf(done("a", "2026-11-20"), done("b", "2026-11-19")), "me", today, utc) { it.assigneeId }
        assertEquals(0, p.doneToday)
        assertEquals(2, p.streak)
        assertEquals(0, Productivity.of(emptyList(), "me", today, utc) { it.assigneeId }.streak)
    }

    @Test
    fun countsWhoTickedNotWhoIsAssigned() {
        val tasks = listOf(done("a", "2026-11-21", by = "sam"), done("b", "2026-11-21"), task("c", completedAt = "not a date", done = true))
        val p = Productivity.of(tasks, "me", today, utc) { if (it.id == "a") "me" else "sam" }
        assertEquals(1, p.doneToday)
        assertEquals(0, Productivity.of(tasks, null, today, utc) { "me" }.doneToday)
    }

    @Test
    fun aTaskNobodyIsRecordedAsTickingCountsForNobody() {
        val mine = done("a", "2026-11-21")
        val unknown = done("b", "2026-11-21")
        val notLoaded = done("c", "2026-11-21")
        val s = AppState(
            user = com.notivelo.app.demoUser.copy(id = "me"), tasks = listOf(mine, unknown, notLoaded),
            details = mapOf("a" to TaskFixtures.detail(mine).copy(completedBy = "me"), "b" to TaskFixtures.detail(unknown)),
        )
        assertEquals(1, Productivity.of(s, today, utc).doneToday)
        assertEquals(1, Productivity.of(s, today, utc).streak)
    }
}
