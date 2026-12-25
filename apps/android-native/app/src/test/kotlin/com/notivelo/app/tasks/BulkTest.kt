package com.notivelo.app.tasks

import com.notivelo.app.FakeBackend
import com.notivelo.app.MemoryStore
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.tasks.TaskFixtures.day
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.BulkUndo
import com.notivelo.core.TaskChanges
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class BulkTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend()
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model(vararg t: com.notivelo.core.Task): AppViewModel {
        backend.tasks = t.toList()
        return AppViewModel(backend, MemoryStore().apply { refreshToken = "t" }, dispatcher) { today }
    }

    @Test
    fun reversePutsBackOnlyWhatChanged() {
        val dated = task("a", 2, priority = 2, time = "09:00")
        val r = BulkUndo.reverse(dated, TaskChanges(dueDate = day(5)))
        assertEquals(day(2), r.dueDate)
        assertFalse(r.clearDueDate)
        assertNull(r.priority)
        assertNull(r.assigneeId)
        val undated = task("b", assignee = null)
        val r2 = BulkUndo.reverse(undated, TaskChanges(dueDate = day(1), assigneeId = "sam"))
        assertTrue(r2.clearDueDate && r2.clearAssignee)
        assertEquals(2, BulkUndo.reverse(dated, TaskChanges(priority = 1.toUByte())).priority!!.toInt())
        assertEquals(false, BulkUndo.reverse(dated, TaskChanges(done = true)).done)
        assertEquals("Completed · 1 task", BulkUndo.label("Completed", 1))
    }

    @Test
    fun aTickOffersUndo() {
        val vm = model(task("a", 0), task("b", 1, done = true))
        vm.toggleTask("a")
        assertEquals("Task completed", vm.state.value.undoLabel)
        vm.undoBulk()
        assertNull(vm.state.value.undoLabel)
        assertEquals("a" to false, backend.updates.last().first to backend.updates.last().second.done)
        assertFalse(vm.state.value.tasks.first { it.id == "a" }.done)
        // Reopening offers no Undo; a refused tick takes its Undo back.
        vm.toggleTask("b")
        assertNull(vm.state.value.undoLabel)
        backend.failSetDone = com.notivelo.app.data.BackendError.Offline("down")
        vm.toggleTask("a")
        assertNull(vm.state.value.undoLabel)
    }

    @Test
    fun theSwipeToTomorrowOffersUndo() {
        val vm = model(task("a", 0), task("b", null))
        vm.moveToTomorrow("a", day(1))
        assertEquals("Moved to tomorrow", vm.state.value.undoLabel)
        assertEquals(day(1), vm.state.value.tasks.first { it.id == "a" }.dueDate)
        vm.undoBulk()
        assertNull(vm.state.value.undoLabel)
        assertEquals(day(0), vm.state.value.tasks.first { it.id == "a" }.dueDate)
        // A task without a date goes back to none.
        vm.moveToTomorrow("b", day(1))
        vm.undoBulk()
        assertNull(vm.state.value.tasks.first { it.id == "b" }.dueDate)
        assertTrue(backend.updates.last().second.clearDueDate)
    }

    @Test
    fun bulkWriteAndUndo() {
        val vm = model(task("a", 0, priority = 3), task("b", null, priority = 4), task("c", 1))
        vm.toggleSelect("a")
        vm.toggleSelect("b")
        vm.toggleSelect("b")
        vm.toggleSelect("b")
        assertEquals(setOf("a", "b"), vm.state.value.selection)
        vm.bulkUpdate(TaskChanges(priority = 1.toUByte()), "Priority set")
        assertTrue(vm.state.value.selection.isEmpty())
        assertEquals("Priority set · 2 tasks", vm.state.value.undoLabel)
        assertEquals(listOf(1, 1, 4), vm.state.value.tasks.map { it.priority.toInt() }.let { listOf(it[0], it[1], it[2]) })
        vm.undoBulk()
        assertNull(vm.state.value.undoLabel)
        assertEquals(listOf(3, 4), vm.state.value.tasks.take(2).map { it.priority.toInt() })
        assertEquals(4, backend.updates.size)
    }

    @Test
    fun bulkDeleteRemovesThePickedTasks() {
        val vm = model(task("a"), task("b"), task("c"))
        vm.toggleSelect("a")
        vm.toggleSelect("c")
        vm.bulkDelete()
        assertEquals(listOf("b"), vm.state.value.tasks.map { it.id })
        assertEquals(listOf("a", "c"), backend.deleted)
    }
}
