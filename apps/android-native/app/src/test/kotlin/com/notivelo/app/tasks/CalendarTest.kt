package com.notivelo.app.tasks

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import com.notivelo.app.data.CalendarGrid
import com.notivelo.app.data.CalendarMode
import com.notivelo.app.data.CalendarState
import com.notivelo.app.data.CalendarStatus
import com.notivelo.app.data.NO_TEAM
import com.notivelo.app.tasks.TaskFixtures.day
import com.notivelo.app.tasks.TaskFixtures.detail
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.team
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.calendar.CalendarDrop
import com.notivelo.app.ui.calendar.NO_DATE
import com.notivelo.core.Task
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CalendarTest {
    private fun visible(tasks: List<Task>, state: CalendarState = CalendarState(), details: List<com.notivelo.core.TaskDetail> = emptyList(), teams: List<com.notivelo.core.TaskTeam> = emptyList()) =
        CalendarGrid.visible(tasks, state, "me", details.associateBy { it.id }, teams)

    @Test
    fun monthGridIsSixWeeksFromMonday() {
        val g = CalendarGrid.monthGrid(today)
        assertEquals(42, g.size)
        assertEquals(LocalDate.of(2026, 10, 26), g.first())
        assertEquals(LocalDate.of(2026, 12, 6), g.last())
        assertEquals("November 2026", CalendarGrid.title(today, CalendarMode.Month))
        assertEquals("16 Nov – 22 Nov, 2026", CalendarGrid.title(today, CalendarMode.Week))
    }

    @Test
    fun stepsByWeekOrMonth() {
        assertEquals(LocalDate.of(2026, 11, 28), CalendarGrid.step(today, CalendarMode.Week, 1))
        assertEquals(LocalDate.of(2026, 10, 1), CalendarGrid.step(today, CalendarMode.Month, -1))
        assertNull(CalendarGrid.cursorFor(today, today))
        assertEquals("2026-11-22", CalendarGrid.cursorFor(today.plusDays(1), today))
    }

    @Test
    fun mineIsAssignedOrMyUnassignedToDos() {
        val mine = task("a", 0)
        val theirs = task("b", 0, assignee = "sam")
        val todo = task("c", 0, assignee = null)
        val stranger = task("d", 0, assignee = null)
        val v = visible(listOf(mine, theirs, todo, stranger), details = listOf(detail(todo, createdBy = "me"), detail(stranger, createdBy = "sam")))
        assertEquals(listOf("a", "c"), v.byDay[day(0)]!!.map { it.id })
        val all = visible(listOf(mine, theirs, todo, stranger), CalendarState(everyone = true))
        assertEquals(4, all.byDay[day(0)]!!.size)
    }

    @Test
    fun statusPicksDatedTasksTheTrayIsAlwaysOpen() {
        val tasks = listOf(task("open", 1), task("done", 1, done = true), task("undated"), task("undatedDone", done = true))
        assertEquals(listOf("open"), visible(tasks).byDay[day(1)]!!.map { it.id })
        assertEquals(listOf("done"), visible(tasks, CalendarState(status = CalendarStatus.Done)).byDay[day(1)]!!.map { it.id })
        assertEquals(2, visible(tasks, CalendarState(status = CalendarStatus.All)).byDay[day(1)]!!.size)
        for (s in CalendarStatus.entries) assertEquals(listOf("undated"), visible(tasks, CalendarState(status = s)).undated.map { it.id })
    }

    @Test
    fun daysSortByTimeThenPriorityTrayByPriority() {
        val tasks = listOf(task("late", 0, time = "15:00"), task("early", 0, time = "09:00"), task("p1", 0, priority = 1), task("u4"), task("u1", priority = 1))
        assertEquals(listOf("early", "late", "p1"), visible(tasks).byDay[day(0)]!!.map { it.id })
        assertEquals(listOf("u1", "u4"), visible(tasks).undated.map { it.id })
    }

    @Test
    fun tagAndTeamFilters() {
        val a = task("a", 0, tags = listOf("x"))
        val b = task("b", 0, tags = listOf("y"))
        val c = task("c", 0)
        val details = listOf(detail(a, team = "staff"), detail(b, team = "worship"), detail(c))
        val teams = listOf(team("staff"), team("worship", parent = "staff"), team("other"))
        assertEquals(listOf("a"), visible(listOf(a, b, c), CalendarState(tags = setOf("x")), details, teams).byDay[day(0)]!!.map { it.id })
        // A team includes its subteams.
        assertEquals(setOf("a", "b"), visible(listOf(a, b, c), CalendarState(team = "staff"), details, teams).byDay[day(0)]!!.map { it.id }.toSet())
        assertEquals(listOf("b"), visible(listOf(a, b, c), CalendarState(team = "worship"), details, teams).byDay[day(0)]!!.map { it.id })
        assertEquals(listOf("c"), visible(listOf(a, b, c), CalendarState(team = NO_TEAM), details, teams).byDay[day(0)]!!.map { it.id })
    }

    @Test
    fun lockedTasksAreOnTheirDayAsOnTheWeb() {
        assertEquals(listOf("l"), visible(listOf(task("l", 0, locked = true))).byDay[day(0)]!!.map { it.id })
    }

    @Test
    fun busyDaysAndTimes() {
        assertEquals(setOf(day(2)), CalendarGrid.busyDays(listOf(task("a", 2), task("b", 3, done = true), task("c"))))
        assertEquals("9:30 AM", CalendarGrid.time("09:30", java.util.Locale.US)?.replace(' ', ' '))
        assertEquals("14:05", CalendarGrid.time("14:05", java.util.Locale.UK))
        assertNull(CalendarGrid.time(null))
    }

    @Test
    fun dropsOnADayOrTheTray() {
        val dated = task("a", 0)
        val undated = task("b")
        val moved = CalendarDrop.changeFor(dated, day(3))!!
        assertEquals(day(3), moved.dueDate)
        assertNull(CalendarDrop.changeFor(dated, day(0)))
        val cleared = CalendarDrop.changeFor(dated, NO_DATE)!!
        assertTrue(cleared.clearDueDate && cleared.clearDueTime)
        assertNull(CalendarDrop.changeFor(undated, NO_DATE))
        assertEquals(day(1), CalendarDrop.changeFor(undated, day(1))!!.dueDate)
        assertNull(CalendarDrop.changeFor(dated, null))
    }

    @Test
    fun theTargetUnderTheFinger() {
        val targets = mapOf(day(0) to Rect(0f, 0f, 100f, 100f), NO_DATE to Rect(200f, 0f, 300f, 100f))
        assertEquals(day(0), CalendarDrop.targetAt(targets, Offset(50f, 50f)))
        assertEquals(NO_DATE, CalendarDrop.targetAt(targets, Offset(250f, 10f)))
        assertNull(CalendarDrop.targetAt(targets, Offset(150f, 50f)))
    }
}
