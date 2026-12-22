package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.TaskList
import com.notivelo.app.tasks.TaskFixtures
import com.notivelo.app.ui.tasks.Productivity
import com.notivelo.app.ui.tasks.TaskGrouping
import com.notivelo.app.ui.tasks.TaskView
import com.notivelo.app.ui.tasks.ViewQuery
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
import java.time.LocalDate
import java.time.ZoneId

/** The app around the task lists: opening and saving views on their own list, and Done today as tasks are ticked. */
@OptIn(ExperimentalCoroutinesApi::class)
class TaskListsAppTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private val backend = FakeBackend()
    private val store = MemoryStore().apply { refreshToken = "t" }

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, store, dispatcher)

    private fun views() = listOf(
        savedView("mine", """{"base":"my","filters":{"priority":{"values":["1"],"not":false}},"sort":"priority","group":"place"}"""),
        savedView("old", """{"filters":{},"sort":"due","group":"none"}"""),
    )

    @Test
    fun aSavedViewOpensOnTheListItWasMadeFrom() {
        backend.savedViews = views()
        val vm = model()
        vm.openSavedView("mine")
        assertEquals(TaskList.My, vm.state.value.taskList)
        assertEquals("mine", vm.state.value.openViewId)
        assertEquals(setOf(1), vm.state.value.taskView.priority)
        // One from before views kept their list: All tasks, as it always opened.
        vm.openSavedView("old")
        assertEquals(TaskList.All, vm.state.value.taskList)
    }

    @Test
    fun savingKeepsTheListOnScreenAndUpdatingKeepsTheViewsOwn() {
        backend.savedViews = views()
        val vm = model()
        vm.selectTaskList(TaskList.Upcoming)
        vm.saveView("Next", null)
        assertEquals(TaskList.Upcoming, ViewQuery.baseOf(backend.savedQueries.last()))
        assertEquals(TaskList.Upcoming, vm.state.value.taskList)
        vm.openSavedView("mine")
        vm.setTaskView(vm.state.value.taskView.copy(group = TaskGrouping.Priority))
        vm.updateSavedView("mine")
        assertEquals(TaskList.My, ViewQuery.baseOf(backend.savedQueries.last()))
        assertEquals(TaskGrouping.Priority, ViewQuery.decode(backend.savedQueries.last()).group)
    }

    @Test
    fun anotherListStartsWithoutWhatTheLastOneHadSet() {
        backend.savedViews = views()
        val vm = model()
        vm.openSavedView("mine")
        vm.selectTaskList(TaskList.My)
        assertNull(vm.state.value.openViewId)
        assertEquals(TaskView.of(TaskList.My), vm.state.value.taskView)
        vm.setTaskView(vm.state.value.taskView.copy(assignee = setOf("sam")))
        // The list you are on stays as you set it.
        vm.selectTaskList(TaskList.My)
        assertEquals(setOf("sam"), vm.state.value.taskView.assignee)
        vm.selectTaskList(TaskList.Today)
        assertEquals(TaskView.of(TaskList.Today), vm.state.value.taskView)
    }

    @Test
    fun leavingASavedViewPutsYourOwnWorkspacesBack() {
        fun only(id: String, ws: String) = savedView(id, """{"base":"my","filters":{},"sort":"due","group":"none"}""").copy(allWorkspaces = false, workspaceIds = listOf(ws))
        backend.savedViews = listOf(only("first", "w1"), only("second", "w2"))
        val vm = model()
        vm.openSavedView("first")
        vm.openSavedView("second")
        assertEquals(setOf("w2"), vm.state.value.taskWorkspaces)
        // Still so after the app was closed on the view.
        val again = model()
        assertEquals("second", again.state.value.openViewId)
        again.selectTaskList(TaskList.Today)
        assertEquals(emptySet<String>(), again.state.value.taskWorkspaces)
        // Chips picked on a list are yours, and stay from list to list.
        again.setTaskWorkspaces(setOf("w1"))
        again.selectTaskList(TaskList.My)
        assertEquals(setOf("w1"), again.state.value.taskWorkspaces)
        again.openSavedView("second")
        again.selectTaskList(TaskList.My)
        assertEquals(setOf("w1"), again.state.value.taskWorkspaces)
    }

    private fun doneToday(vm: AppViewModel) = ZoneId.systemDefault().let { Productivity.of(vm.state.value, LocalDate.now(it), it).doneToday }

    private fun tickable(): AppViewModel {
        backend.tasks = listOf(TaskFixtures.task("a", assignee = "sam"))
        backend.details = backend.tasks.map { TaskFixtures.detail(it) }
        return model()
    }

    @Test
    fun aTaskITickIsMyDoneTodayAtOnceWhoeverItIsAssignedTo() {
        val vm = tickable()
        assertEquals(0, doneToday(vm))
        vm.toggleTask("a")
        assertEquals("u1", vm.state.value.details["a"]?.completedBy)
        backend.tasks = vm.state.value.tasks
        vm.toggleTask("a")
        assertNull(vm.state.value.details["a"]?.completedBy)
        assertEquals(0, doneToday(vm))
    }

    /** A task just added has its full record without waiting for the next sync, so ticking it counts and who made it is known. */
    private fun addedThenTicked(newId: String, add: (AppViewModel) -> Unit) {
        val vm = tickable()
        add(vm)
        assertEquals("u1", vm.state.value.details[newId]?.createdBy)
        vm.toggleTask(newId)
        assertEquals("u1", vm.state.value.details[newId]?.completedBy)
    }

    @Test
    fun aQuickTaskTickedRightAwayIsDoneToday() = addedThenTicked("new-1") { it.addQuickTask("Call") }

    @Test
    fun aSubtaskTickedRightAwayIsDoneToday() = addedThenTicked("sub-1") { it.addSubtask("a", "Call") }

    @Test
    fun aTaskFromTheAddSheetTickedRightAwayIsDoneToday() =
        addedThenTicked("new-1") { it.addQuickTaskWith("Call", null, com.notivelo.app.ui.tasks.QuickExtras(), false) }

    @Test
    fun aRefusedReopenKeepsWhoTickedIt() {
        backend.tasks = listOf(TaskFixtures.task("a", done = true, completedAt = "2026-11-21T10:00:00Z"))
        backend.details = backend.tasks.map { TaskFixtures.detail(it).copy(completedBy = "sam") }
        val vm = model()
        backend.failSetDone = BackendError.Offline("down")
        vm.toggleTask("a")
        assertEquals("sam", vm.state.value.details["a"]?.completedBy)
    }
}
