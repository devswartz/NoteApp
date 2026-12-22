package com.notivelo.app.system

import com.notivelo.core.Task
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime

class ReminderPlanTest {
    private fun task(id: String, due: String?, time: String? = null, done: Boolean = false, assignee: String? = "me") = Task(
        id = id, workspaceId = "w1", title = "T $id", description = "", done = done, priority = 4.toUByte(),
        dueDate = due, dueTime = time, assigneeId = assignee, pageId = null, parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
    )

    private fun planned(id: String, at: Long, task: String = "t1", locked: Boolean = false, title: String = "Call Sam") =
        PlannedReminder(id, task, "w1", title, "2026-12-01", "14:00", locked, at)

    @Test fun `reads only my open tasks with a due date, soonest first`() {
        val tasks = listOf(
            task("late", "2026-12-05"), task("soon", "2026-12-01", "09:00"), task("allDay", "2026-12-01"),
            task("done", "2026-12-01", done = true), task("noDate", null), task("theirs", "2026-12-01", assignee = "x"),
        )
        assertEquals(listOf("soon", "allDay", "late"), ReminderPlan.tasksToRead(tasks, "me") { null }.map { it.id })
        assertEquals(emptyList<String>(), ReminderPlan.tasksToRead(tasks, null) { null }.map { it.id })
        assertEquals(1, ReminderPlan.tasksToRead(tasks, "me", max = 1) { null }.size)
    }

    @Test fun `an unassigned task's reminders are its maker's`() {
        val tasks = listOf(task("mine", "2026-12-01", assignee = null), task("theirs", "2026-12-01", assignee = null), task("unknown", "2026-12-01", assignee = null), task("given", "2026-12-02"))
        val makers = mapOf("mine" to "me", "theirs" to "sam", "given" to "sam")
        assertEquals(listOf("mine", "given"), ReminderPlan.tasksToRead(tasks, "me") { makers[it.id] }.map { it.id })
        // While the maker isn't known, what was planned stays.
        val plan = listOf(planned("r1", 100, task = "unknown"), planned("r2", 100, task = "theirs"))
        assertEquals(listOf("r1"), ReminderPlan.keepUnsure(plan, tasks) { it.id in makers }.map { it.id })
    }

    @Test fun `hands over future reminders, soonest first, capped`() {
        val all = listOf(planned("c", 300), planned("past", 50), planned("a", 150), planned("b", 200))
        assertEquals(listOf("a", "b", "c"), ReminderPlan.next(all, nowMs = 100).map { it.id })
        assertEquals(listOf("a", "b"), ReminderPlan.next(all, nowMs = 100, max = 2).map { it.id })
    }

    @Test fun `offline keeps reminders of tasks still open`() {
        val plan = listOf(planned("r1", 1, task = "t1"), planned("r2", 2, task = "t2"), planned("r3", 3, task = "gone"))
        val kept = ReminderPlan.keepOpen(plan, listOf(task("t1", "2026-12-01"), task("t2", "2026-12-01", done = true)))
        assertEquals(listOf("r1"), kept.map { it.id })
    }

    @Test fun `snooze times`() {
        val zone = ZoneId.of("Europe/London")
        val now = ZonedDateTime.of(2026, 12, 1, 22, 30, 0, 0, zone).toInstant().toEpochMilli()
        assertEquals(now + 600_000, ReminderPlan.snoozeAt("10m", now, zone))
        assertEquals(now + 3_600_000, ReminderPlan.snoozeAt("1h", now, zone))
        assertEquals(ZonedDateTime.of(2026, 12, 2, 9, 0, 0, 0, zone).toInstant().toEpochMilli(), ReminderPlan.snoozeAt("tomorrow", now, zone))
        assertNull(ReminderPlan.snoozeAt("never", now, zone))
    }

    @Test fun `a snooze replaces the earlier snooze of the same reminder`() {
        val s1 = ReminderPlan.snoozed(planned("r1", 1), 10)
        val s2 = ReminderPlan.snoozed(s1, 20)
        assertEquals("r1~s", s1.id)
        assertEquals("r1~s", s2.id)
        assertEquals(ReminderPlan.number("r1"), ReminderPlan.number(s2.id))
    }

    @Test fun `titles are withheld on locked pages and with the app lock`() {
        assertEquals("Call Sam", ReminderPlan.shownTitle(planned("r", 1), appLock = false))
        assertEquals("Task reminder", ReminderPlan.shownTitle(planned("r", 1), appLock = true))
        assertEquals("A task on a locked page", ReminderPlan.shownTitle(planned("r", 1, locked = true), appLock = false))
        assertEquals("Untitled task", ReminderPlan.shownTitle(planned("r", 1, title = " "), appLock = false))
    }

    @Test fun `body says when the task is due`() {
        assertEquals("Due Today " + com.notivelo.app.data.Due.time("14:00"), ReminderPlan.body(planned("r", 1), LocalDate.of(2026, 12, 1)))
        assertEquals("Reminder", ReminderPlan.body(planned("r", 1).copy(dueDate = null), LocalDate.of(2026, 12, 1)))
    }

    @Test fun `the plan survives being stored`() {
        val plan = listOf(planned("r1", 123456789L), planned("r2", 5, locked = true).copy(dueDate = null, dueTime = null, title = "a\u001Eb\u001Fc"))
        val back = ReminderPlan.decode(ReminderPlan.encode(plan))
        assertEquals(plan[0], back[0])
        assertEquals(plan[1].copy(title = "abc"), back[1])
        assertEquals(emptyList<PlannedReminder>(), ReminderPlan.decode(""))
        assertEquals(emptyList<PlannedReminder>(), ReminderPlan.decode("garbage"))
    }

    @Test fun `task link opens the task`() {
        assertEquals("notivelo://w/w%201/tasks/today?task=t1", ReminderPlan.taskLink("w 1", "t1"))
    }
}
