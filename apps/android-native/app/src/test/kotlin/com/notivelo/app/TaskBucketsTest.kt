package com.notivelo.app

import com.notivelo.app.data.Due
import com.notivelo.app.data.DueTone
import com.notivelo.app.data.TaskBuckets
import com.notivelo.app.data.TaskList
import com.notivelo.app.data.withDone
import com.notivelo.core.Task
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test

class TaskBucketsTest {
    private val today = LocalDate.of(2026, 11, 21) // a Saturday

    private fun day(offset: Int) = today.plusDays(offset.toLong()).toString()

    private fun task(
        id: String, due: Int? = null, priority: Int = 4, assignee: String? = "me", done: Boolean = false,
        completedAt: String? = null, locked: Boolean = false,
    ) = Task(
        id = id, workspaceId = "w", title = id, description = "", done = done, priority = priority.toUByte(),
        dueDate = due?.let(::day), dueTime = null, assigneeId = assignee, pageId = null, parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = completedAt, createdAt = "2026-11-20T00:00:00Z",
        updatedAt = "2026-11-20T00:00:00Z", locked = locked,
    )

    private fun buckets(vararg tasks: Task) = TaskBuckets(tasks.toList(), "me", today) { if (it.id == "myOwn") "me" else "sam" }

    @Test
    fun todayHoldsMineDueTodayOrEarlier() {
        val b = buckets(task("overdue", -3), task("today", 0), task("tomorrow", 1), task("none"), task("theirs", 0, assignee = "sam"), task("done", 0, done = true))
        assertEquals(listOf("overdue", "today"), b.list(TaskList.Today).map { it.id })
        assertEquals(1, b.overdue)
        assertEquals(2, b.count(TaskList.Today))
    }

    @Test
    fun upcomingIsTomorrowToTwoWeeksOn() {
        val b = buckets(task("late", -1), task("today", 0), task("in1", 1), task("in14", 14), task("in15", 15), task("none"), task("theirs", 2, assignee = "sam"))
        assertEquals(listOf("in1", "in14"), b.list(TaskList.Upcoming).map { it.id })
        // Everyone adds the other people's tasks.
        assertEquals(setOf("in1", "in14", "theirs"), b.list(TaskList.Upcoming, everyone = true).map { it.id }.toSet())
    }

    @Test
    fun myTasksAreAllMineOpen() {
        val b = buckets(task("a", 5), task("b"), task("c", assignee = null), task("myOwn", assignee = null), task("d", done = true))
        // An unassigned task is its maker's.
        assertEquals(listOf("a", "b", "myOwn"), b.list(TaskList.My).map { it.id })
    }

    @Test
    fun allTasksHaveNoCountAndHideDoneButNotLocked() {
        val b = buckets(task("a"), task("b", assignee = "sam"), task("c", done = true), task("d", locked = true))
        assertEquals(listOf("a", "b", "d"), b.list(TaskList.All).map { it.id })
        assertEquals(0, b.count(TaskList.All))
    }

    @Test
    fun aSubtaskFoldedUnderItsListedParentIsNotCounted() {
        val parent = task("parent", 0)
        val b = buckets(parent, task("folded").copy(parentId = "parent"), task("dated", 1).copy(parentId = "parent"), task("elsewhere").copy(parentId = "gone"))
        assertEquals(4, b.list(TaskList.My).size)
        assertEquals(3, b.count(TaskList.My))
        assertEquals(1, b.count(TaskList.Today))
        assertEquals(1, b.count(TaskList.Upcoming))
    }

    @Test
    fun dueWordsAndTones() {
        assertEquals("Today", Due.words(day(0), null, today))
        assertEquals("Tomorrow", Due.words(day(1), null, today))
        assertEquals("Yesterday", Due.words(day(-1), null, today))
        assertEquals("Monday", Due.words(day(2), null, today))
        assertEquals("Friday 09:30", Due.words(day(6), "09:30", today, java.util.Locale.UK))
        // Times follow the locale (the web's formatTime): 12-hour in the US.
        assertEquals("Friday 3:00 PM", Due.words(day(6), "15:00", today, java.util.Locale.US)?.replace(' ', ' '))
        assertEquals("15:00", Due.time("15:00", java.util.Locale.UK))
        assertNull(Due.time(null))
        assertEquals("30 Nov", Due.words(day(9), null, today))
        assertEquals("1 Mar 2027", Due.words("2027-03-01", null, today))
        assertNull(Due.words(null, null, today))
        assertEquals(DueTone.Overdue, Due.tone(day(-1), today))
        assertEquals(DueTone.Today, Due.tone(day(0), today))
        assertEquals(DueTone.Soon, Due.tone(day(6), today))
        assertEquals(DueTone.Later, Due.tone(day(7), today))
        assertEquals(DueTone.Later, Due.tone(null, today))
    }

    @Test
    fun withDoneTicksOneTask() {
        val list = listOf(task("a"), task("b"))
        val ticked = list.withDone("a", true, "2026-11-21T12:00:00Z")
        assertEquals(true, ticked[0].done)
        assertEquals("2026-11-21T12:00:00Z", ticked[0].completedAt)
        assertFalse(ticked[1].done)
        val back = ticked.withDone("a", false, "x")
        assertNull(back[0].completedAt)
    }
}
