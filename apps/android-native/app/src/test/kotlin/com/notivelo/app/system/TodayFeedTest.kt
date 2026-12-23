package com.notivelo.app.system

import com.notivelo.core.Task
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class TodayFeedTest {
    private val today = LocalDate.of(2026, 12, 1)

    private fun task(id: String, due: String?, time: String? = null, done: Boolean = false, assignee: String? = "me", priority: Int = 4, locked: Boolean = false) = Task(
        id = id, workspaceId = "w1", title = "T $id", description = "", done = done, priority = priority.toUByte(),
        dueDate = due, dueTime = time, assigneeId = assignee, pageId = null, parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = locked,
    )

    private val tasks = listOf(
        task("later", "2026-12-01", "15:00"), task("early", "2026-12-01", "09:00"), task("allDay", "2026-12-01", priority = 1),
        task("overdue", "2026-11-28"), task("tomorrow", "2026-12-02"), task("done", "2026-12-01", done = true),
        task("theirs", "2026-12-01", assignee = "x"), task("noDate", null), task("locked", "2026-12-01", locked = true),
    )

    @Test fun `an unassigned task is on its maker's widget and badge`() {
        val s = TodayFeed.build(listOf(task("mine", "2026-12-01", assignee = null), task("theirs", "2026-12-01", assignee = null)), "me", "w1", false, today) { if (it.id == "mine") "me" else "sam" }
        assertEquals(1, s.total)
        assertEquals(listOf("mine"), s.items.map { it.id })
    }

    @Test fun `lists my open tasks due today or overdue, by date then time`() {
        val s = TodayFeed.build(tasks, "me", "w1", appLock = false, today = today) { null }
        assertTrue(s.signedIn)
        assertEquals(5, s.total)
        assertEquals(listOf("overdue", "early", "later", "allDay", "locked"), s.items.map { it.id })
        assertEquals(listOf(true, false, false, false, false), s.items.map { it.overdue })
        assertEquals("notivelo://w/w1/tasks/today", s.path)
        assertEquals("notivelo://w/w1/tasks/today?task=early", s.items[1].path)
    }

    @Test fun `at most five rows, the total counts all`() {
        val many = (1..8).map { task("t$it", "2026-12-01") }
        val s = TodayFeed.build(many, "me", "w1", appLock = false, today = today) { null }
        assertEquals(8, s.total)
        assertEquals(TodayFeed.ROWS, s.items.size)
    }

    @Test fun `the app lock shows a count only`() {
        val s = TodayFeed.build(tasks, "me", "w1", appLock = true, today = today) { null }
        assertEquals(5, s.total)
        assertTrue(s.items.isEmpty())
        assertEquals("🔒 Locked", TodayFeed.emptyText(s))
    }

    @Test fun `row text and empty lines`() {
        val s = TodayFeed.build(tasks, "me", "w1", appLock = false, today = today) { null }
        assertEquals("○  T overdue  · Overdue", TodayFeed.rowText(s.items[0], s, today))
        assertEquals("○  T early  · 09:00", TodayFeed.rowText(s.items[1], s, today, java.util.Locale.UK))
        assertEquals("○  T allDay", TodayFeed.rowText(s.items[3], s, today))
        // A snapshot from yesterday: everything on it is overdue now.
        assertEquals("○  T allDay  · Overdue", TodayFeed.rowText(s.items[3], s, today.plusDays(1)))
        assertEquals("Open the app to sign in", TodayFeed.emptyText(TodayFeed.signedOut(today)))
        assertEquals("All clear", TodayFeed.emptyText(TodayFeed.build(emptyList(), "me", "w1", false, today) { null }))
    }

    @Test fun `the snapshot survives being stored`() {
        val s = TodayFeed.build(tasks, "me", "w 1", appLock = false, today = today) { null }
        assertEquals(s, TodayFeed.decode(TodayFeed.encode(s)))
        val out = TodayFeed.signedOut(today)
        assertEquals(out, TodayFeed.decode(TodayFeed.encode(out)))
        assertNull(TodayFeed.decode(null))
        assertNull(TodayFeed.decode("x"))
    }
}

class BadgeTextTest {
    @Test fun `badge notification says how many are due`() {
        assertEquals("1 task due today", Badge.text(1))
        assertEquals("3 tasks due today", Badge.text(3))
    }
}
