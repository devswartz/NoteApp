package com.notivelo.app.tasks

import com.notivelo.app.FakeBackend
import com.notivelo.app.MemoryStore
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.CalendarMode
import com.notivelo.app.data.TaskList
import com.notivelo.app.savedView
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskSort
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.taskReset
import com.notivelo.core.SavedViewCalendarMode
import com.notivelo.core.SavedViewInfo
import com.notivelo.core.SavedViewPresentation
import com.notivelo.core.Workspace
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/** When Reset is offered and what it puts back (the web's #705): one condition for the ribbon's button and "Reset view". */
@OptIn(ExperimentalCoroutinesApi::class)
class TaskResetTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private val backend = FakeBackend()
    private val store = MemoryStore().apply { refreshToken = "t" }

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend.workspaces = listOf("w1", "w2", "w3").map { Workspace(it, it, "owner", "2026-01-01") }
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private val query = """{"base":"my","filters":{},"sort":"due","group":"none"}"""

    private fun picked(id: String = "picked") = savedView(id, query).copy(allWorkspaces = false, workspaceIds = listOf("w2"))

    private fun open(view: SavedViewInfo): AppViewModel {
        backend.savedViews = listOf(view)
        return AppViewModel(backend, store, dispatcher).also { it.openSavedView(view.id) }
    }

    private fun AppViewModel.reset() = state.value.taskReset()?.apply(state.value, this)

    @Test
    fun nothingToResetAsAViewOpens() {
        assertNull(open(picked()).state.value.taskReset())
    }

    @Test
    fun changedTicksAloneOfferResetAndItPutsThemBack() {
        val vm = open(picked())
        vm.setTaskWorkspaces(setOf("w1", "w2"))
        assertNotNull(vm.state.value.taskReset())
        vm.reset()
        assertEquals(setOf("w2"), vm.state.value.taskWorkspaces)
        assertNull(vm.state.value.taskReset())
        // Your own ticks still come back when you leave the view.
        vm.selectTaskList(TaskList.Today)
        assertEquals(emptySet<String>(), vm.state.value.taskWorkspaces)
    }

    @Test
    fun aViewOfEveryWorkspaceGoesBackToAll() {
        val vm = open(savedView("every", query))
        vm.setTaskWorkspaces(setOf("w3"))
        vm.reset()
        assertEquals(emptySet<String>(), vm.state.value.taskWorkspaces)
    }

    @Test
    fun aSharedViewGoesBackToItsWorkspace() {
        val vm = open(picked("shared").copy(sharedWorkspaceId = "w2"))
        assertNull(vm.state.value.taskReset())
        vm.setTaskWorkspaces(emptySet())
        vm.reset()
        assertEquals(setOf("w2"), vm.state.value.taskWorkspaces)
    }

    @Test
    fun aSharedViewOfTheOnlyWorkspaceHasNothingToReset() {
        backend.workspaces = listOf(Workspace("w2", "w2", "owner", "2026-01-01"))
        assertNull(open(picked("shared").copy(sharedWorkspaceId = "w2")).state.value.taskReset())
    }

    @Test
    fun aViewWhoseWorkspacesAreGoneCanBeResetWithoutTouchingTheTicks() {
        val vm = open(picked().copy(workspaceIds = listOf("deleted"), scopeGone = true))
        vm.setTaskWorkspaces(setOf("w3"))
        assertNotNull(vm.state.value.taskReset())
        vm.reset()
        assertEquals(setOf("w3"), vm.state.value.taskWorkspaces)
    }

    @Test
    fun listOrCalendarAloneOffersResetOnASavedView() {
        val vm = open(picked())
        vm.showTasksAs(true)
        vm.reset()
        assertEquals(false, vm.state.value.tasksCalendar)
        assertNull(vm.state.value.taskReset())
    }

    @Test
    fun weekOrMonthGoesBackToTheViews() {
        val vm = open(picked().copy(presentation = SavedViewPresentation.CALENDAR, calendarMode = SavedViewCalendarMode.WEEK))
        vm.setCalendar(vm.state.value.calendar.copy(mode = CalendarMode.Month))
        vm.reset()
        assertEquals(CalendarMode.Week, vm.state.value.calendar.mode)
        vm.showTasksAs(false)
        vm.reset()
        assertEquals(true, vm.state.value.tasksCalendar)
    }

    @Test
    fun sortGroupAndCompletedOfferResetAndItRestoresTheTicksToo() {
        val vm = open(picked())
        for (change in listOf<(TaskView) -> TaskView>(
            { it.copy(sort = TaskSort.Priority) }, { it.copy(group = TaskGrouping.Priority) },
            { it.copy(showCompleted = true) }, { it.copy(priority = setOf(1)) },
        )) {
            val start = vm.state.value.taskView
            vm.setTaskView(change(start))
            vm.setTaskWorkspaces(setOf("w1"))
            vm.reset()
            assertEquals(start, vm.state.value.taskView)
            assertEquals(setOf("w2"), vm.state.value.taskWorkspaces)
        }
    }

    @Test
    fun aBuiltInViewKeepsYourTicksAndListOrCalendar() {
        val vm = AppViewModel(backend, store, dispatcher)
        vm.selectTaskList(TaskList.My)
        vm.setTaskWorkspaces(setOf("w1"))
        vm.showTasksAs(true)
        // Your ticks and list or calendar never offer Reset.
        assertNull(vm.state.value.taskReset())
        vm.setTaskView(vm.state.value.taskView.copy(priority = setOf(1)))
        vm.reset()
        assertEquals(TaskView.of(TaskList.My), vm.state.value.taskView)
        assertEquals(setOf("w1"), vm.state.value.taskWorkspaces)
        assertEquals(true, vm.state.value.tasksCalendar)
    }
}
