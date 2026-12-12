package com.notivelo.app.tasks

import com.notivelo.app.FakeBackend
import com.notivelo.app.MemoryStore
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.CalendarMode
import com.notivelo.app.data.Tab
import com.notivelo.app.tasks.TaskFixtures.day
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.calendar.CalendarDrop
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/** The Calendar tab in the view model: opening it, its state, a drop that reschedules. */
@OptIn(ExperimentalCoroutinesApi::class)
class CalendarModelTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend()
        store = MemoryStore().apply { refreshToken = "t" }
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model() = AppViewModel(backend, store, dispatcher) { today }

    @Test
    fun theCalendarTabOpensAndKeepsItsState() {
        backend.tasks = listOf(task("a", 0))
        val vm = model()
        vm.goCalendar()
        assertEquals(Tab.Calendar, vm.state.value.tab)
        vm.setCalendar(vm.state.value.calendar.copy(mode = CalendarMode.Week, cursor = day(7)))
        vm.goTasks()
        vm.goCalendar()
        assertEquals(CalendarMode.Week, vm.state.value.calendar.mode)
        assertEquals(day(7), vm.state.value.calendar.cursor)
        vm.goNotes()
        assertEquals(Tab.Notes, vm.state.value.tab)
    }

    @Test
    fun aDropReschedulesThroughUpdateTask() {
        val a = task("a", 0, time = "09:30")
        backend.tasks = listOf(a)
        val vm = model()
        vm.updateTask("a", CalendarDrop.changeFor(a, day(2))!!)
        assertEquals(day(2), vm.state.value.tasks.single().dueDate)
        assertEquals("09:30", vm.state.value.tasks.single().dueTime)
        vm.updateTask("a", CalendarDrop.changeFor(vm.state.value.tasks.single(), "none")!!)
        assertNull(vm.state.value.tasks.single().dueDate)
        assertNull(vm.state.value.tasks.single().dueTime)
        assertEquals(2, backend.updates.size)
    }
}
