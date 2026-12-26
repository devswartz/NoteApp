package com.notivelo.app.tasks

import com.notivelo.app.FakeBackend
import com.notivelo.app.MemoryStore
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.TaskHistory
import com.notivelo.app.data.TaskStep
import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.SelectBarRules
import com.notivelo.core.TaskBulkOutcome
import com.notivelo.core.TaskChangeResult
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskUndo
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** A fake server with the bulk call across workspaces: each call answers its own Undo token. */
class AcrossBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    private var n = 0
    var failUndo: String? = null

    override fun bulkSetTasksAcross(ids: List<String>, changes: TaskChanges): TaskBulkOutcome {
        n += 1
        calls += "set " + ids.joinToString(",")
        return TaskBulkOutcome(TaskChangeResult(tasks = emptyList(), changes = emptyList(), queued = false, undo = TaskUndo.Restore(listOf("u$n"))), skipped = emptyList())
    }

    override fun undoTasks(undo: TaskUndo) {
        failUndo?.let { throw com.notivelo.app.data.BackendError.Other(it) }
        calls += "undo " + (undo as TaskUndo.Restore).trashIds.joinToString(",")
    }
}

/** Batch task changes on Undo/Redo (data/TaskHistory.kt; the same rules as Windows' `TaskHistoryTests`). */
@OptIn(ExperimentalCoroutinesApi::class)
class TaskHistoryTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private val h = TaskHistory()
    private val said = mutableListOf<String>()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun record(name: String, scope: String = "", fail: String? = null): TaskStep =
        h.record(scope, { said += "back $name"; fail }, { said += "again $name"; null }, { said += "error $it" })

    @Test
    fun undoAndRedoTakeTheStepsInOrder() = runTest(dispatcher) {
        record("a")
        record("b")
        h.step("", false)!!()
        h.step("", false)!!()
        h.step("", true)!!()
        assertEquals(listOf("back b", "back a", "again a"), said)
        assertNull(h.step("p1", false))
    }

    @Test
    fun aNewChangeDropsRedo() = runTest(dispatcher) {
        record("a")
        h.step("", false)!!()
        record("b")
        assertNull(h.top("", true))
    }

    @Test
    fun aToastsUndoOfAnOlderStepTakesItOutOnce() = runTest(dispatcher) {
        val a = record("a")
        val b = record("b")
        h.takeOut(a)!!()
        assertNull(h.takeOut(a))
        assertEquals(listOf("back a"), said)
        assertSame(b, h.top("", false))
        assertTrue(a.undone)
    }

    @Test
    fun aFailedCallIsSaidAndTheStepGoes() = runTest(dispatcher) {
        record("a", "p1", "No access")
        h.step("p1", false)!!()
        assertEquals(listOf("back a", "error No access"), said)
        assertNull(h.top("p1", true))
    }

    @Test
    fun oneStepsCallsRunOneAfterAnother() = runTest(dispatcher) {
        val gate = CompletableDeferred<String?>()
        h.record("", { gate.await() }, { said += "again"; null }, { })
        val back = h.step("", false)!!
        val again = h.step("", true)!!
        val first = launch { back() }
        val second = launch { again() }
        assertTrue(said.isEmpty())
        gate.complete(null)
        first.join()
        second.join()
        assertEquals(listOf("again"), said)
    }

    @Test
    fun aStepThatCannotBeMadeAgainIsNotOnRedo() = runTest(dispatcher) {
        h.record("", { said += "back"; null }, null, { })
        h.step("", false)!!()
        assertNull(h.top("", true))
    }

    @Test
    fun forgettingAPageDropsItsSteps() {
        record("a", "p1")
        record("b")
        h.forget("p1")
        assertNull(h.top("p1", false))
        record("c", "p2")
        h.forgetPages()
        assertNull(h.top("p2", false))
        assertEquals("", h.top("", false)!!.scope)
    }

    @Test
    fun onAPageTheNewerOfTheTaskStepAndThePagesOwnGoesFirst() {
        val step = record("a", "p1").also { it.stamp = 5 }
        // Typing after the batch change (the page's own step is newer) is undone first; older typing waits.
        assertNull(TaskHistory.pageStep(h, "p1", true, own = 6) { true })
        assertSame(step, TaskHistory.pageStep(h, "p1", true, own = 4) { true })
        assertSame(step, TaskHistory.pageStep(h, "p1", true, own = null) { true })
        assertNull(TaskHistory.pageStep(h, "p1", false, own = null) { true })
    }

    @Test
    fun aNewChangeOnThePageDropsTheTaskStepsRedo() = runTest(dispatcher) {
        val step = record("a", "p1")
        h.step("p1", false)!!()
        assertSame(step, TaskHistory.pageStep(h, "p1", false, own = null) { true })
        assertNull(TaskHistory.pageStep(h, "p1", false, own = null) { false })
        assertNull(h.top("p1", true))
    }

    // The Tasks views: one batch edit is one step for Undo and Redo, also after its toast has gone.

    private fun model(backend: Backend, vararg t: com.notivelo.core.Task): AppViewModel {
        (backend as AcrossBackend).base.tasks = t.toList()
        return AppViewModel(backend, MemoryStore().apply { refreshToken = "t" }, dispatcher) { today }
    }

    @Test
    fun aBatchEditIsOneUndoStepAfterItsToastHasGoneAndRedoMakesItAgain() {
        val backend = AcrossBackend()
        val vm = model(backend, task("a", 0), task("b", 1), task("c", 2))
        vm.toggleSelect("a")
        vm.toggleSelect("b")
        vm.bulkUpdate(TaskChanges(priority = 1.toUByte()), "Priority set")
        assertEquals("Priority set · 2 tasks", vm.state.value.undoLabel)
        vm.clearUndo()
        assertNull(vm.state.value.undoLabel)
        vm.undoTasks()
        vm.redoTasks()
        // Redo made the change once more; undoing that takes the new change back.
        vm.undoTasks()
        assertEquals(listOf("set a,b", "undo u1", "set a,b", "undo u2"), backend.calls)
        // Nothing more to take.
        vm.undoTasks()
        assertEquals(4, backend.calls.size)
    }

    @Test
    fun theToastsUndoIsTheSameStepAndCanBeRedone() {
        val backend = AcrossBackend()
        val vm = model(backend, task("a", 0))
        vm.toggleSelect("a")
        vm.bulkUpdate(TaskChanges(priority = 2.toUByte()), "Priority set")
        vm.undoBulk()
        assertNull(vm.state.value.undoLabel)
        // Taken back by the toast: Undo has nothing left, Redo makes it again.
        vm.undoTasks()
        vm.redoTasks()
        assertEquals(listOf("set a", "undo u1", "set a"), backend.calls)
    }

    @Test
    fun anUndoTheServerRefusesIsSaidAndTheStepGoes() {
        val backend = AcrossBackend()
        val vm = model(backend, task("a", 0))
        vm.toggleSelect("a")
        vm.bulkUpdate(TaskChanges(priority = 2.toUByte()), "Priority set")
        backend.failUndo = "No access"
        vm.undoTasks()
        assertEquals("No access", vm.state.value.notice)
        assertNull(vm.state.value.undoLabel)
        vm.redoTasks()
        assertEquals(listOf("set a"), backend.calls)
    }

    @Test
    fun theToastSitsAboveTheSelectBar() {
        assertTrue(SelectBarRules.barShown(2, false))
        assertTrue(SelectBarRules.barShown(0, true))
        assertFalse(SelectBarRules.barShown(0, false))
        assertEquals(8, SelectBarRules.toastGap(true))
        assertEquals(0, SelectBarRules.toastGap(false))
    }

    /** A plain notice ("Link copied…") is lifted clear of the select bar's layer, and stays in its own place without one. */
    @Test
    fun aNoticeSitsAboveTheSelectBarToo() {
        // No layer: where it always is.
        assertEquals(0f, SelectBarRules.noticeLift(0f, 76f))
        // The layer's top is 140 above the window's bottom (a bar over the side panel's handle): 8 above that.
        assertEquals(72f, SelectBarRules.noticeLift(140f, 76f))
        assertEquals(136f, SelectBarRules.noticeLift(140f, 12f))
        // Already clear of it: not moved.
        assertEquals(0f, SelectBarRules.noticeLift(60f, 76f))
    }

    /** What the notice clears is the layer's top edge from the window's bottom, with all that lies under the bar. */
    @Test
    fun theLayersTopEdgeIsWhatANoticeClears() {
        assertEquals(0, SelectBarRules.clearance(800f, 700f, 0))
        assertEquals(100, SelectBarRules.clearance(800f, 700f, 48))
        // A bar lifted over the side panel's handle: its 56 count too.
        assertEquals(156, SelectBarRules.clearance(800f, 644f, 48))
        assertEquals(0, SelectBarRules.clearance(800f, 900f, 48))
    }

    /** A server without the bulk call: the batch edit made task by task is one step for Undo and Redo too, also after its toast has gone. */
    @Test
    fun aBatchEditOnAnOlderServerIsOneUndoStepToo() {
        val backend = FakeBackend()
        backend.tasks = listOf(task("a", 0, priority = 3), task("b", 1, priority = 4), task("c", 2))
        val vm = AppViewModel(backend, MemoryStore().apply { refreshToken = "t" }, dispatcher) { today }
        fun priorities() = listOf("a", "b").map { id -> vm.state.value.tasks.first { it.id == id }.priority.toInt() }
        vm.toggleSelect("a")
        vm.toggleSelect("b")
        vm.bulkUpdate(TaskChanges(priority = 1.toUByte()), "Priority set")
        assertEquals("Priority set · 2 tasks", vm.state.value.undoLabel)
        vm.clearUndo()
        assertEquals(listOf(1, 1), priorities())
        vm.undoTasks()
        assertEquals(listOf(3, 4), priorities())
        vm.redoTasks()
        assertEquals(listOf(1, 1), priorities())
        vm.undoTasks()
        assertEquals(listOf(3, 4), priorities())
        // Nothing more to take.
        vm.undoTasks()
        assertEquals(8, backend.updates.size)
    }

    /** That toast's Undo is the same step: Undo has nothing left after it, Redo makes the change again. */
    @Test
    fun theToastsUndoOnAnOlderServerIsTheSameStep() {
        val backend = FakeBackend()
        backend.tasks = listOf(task("a", 0, priority = 3))
        val vm = AppViewModel(backend, MemoryStore().apply { refreshToken = "t" }, dispatcher) { today }
        vm.toggleSelect("a")
        vm.bulkUpdate(TaskChanges(priority = 1.toUByte()), "Priority set")
        vm.undoBulk()
        assertNull(vm.state.value.undoLabel)
        assertEquals(3, vm.state.value.tasks.first().priority.toInt())
        vm.undoTasks()
        assertEquals(2, backend.updates.size)
        vm.redoTasks()
        assertEquals(1, vm.state.value.tasks.first().priority.toInt())
    }
}
