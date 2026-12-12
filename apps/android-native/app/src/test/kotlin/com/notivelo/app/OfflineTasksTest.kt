package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.core.Task
import com.notivelo.core.Tree
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Tasks stored on the device: shown on an offline cold start and before the server answers (PARITY: Tasks offline, Tree and tasks cached). */
@OptIn(ExperimentalCoroutinesApi::class)
class OfflineTasksTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private val tree = Tree(listOf(notebook("nb1", "One")), listOf(section("s1", "nb1")), listOf(page("p1", "s1")))

    /** The shared fake plus a device store of tasks and a server that may be out of reach for tasks. */
    private class CachingBackend(val inner: FakeBackend) : Backend by inner {
        var cached: Map<String, List<Task>> = emptyMap()
        var failTasks: BackendError? = null
        override fun cachedTasks(workspaceId: String): List<Task>? = cached[workspaceId]
        override fun tasks(workspaceId: String): List<Task> {
            failTasks?.let { throw it }
            return inner.tasks(workspaceId)
        }
    }

    private fun aTask(id: String, done: Boolean = false) = Task(
        id = id, workspaceId = "w1", title = id, description = "", done = done, priority = 4.toUByte(),
        dueDate = null, dueTime = null, assigneeId = "u1", pageId = "p1", parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
    )

    @Before fun setUp() { Dispatchers.setMain(dispatcher) }
    @After fun tearDown() { Dispatchers.resetMain() }

    @Test fun `an offline cold start shows the stored tasks`() {
        val inner = FakeBackend().apply {
            cachedWorkspaces = listOf(workspace("w1", "Cached"))
            cachedTrees = mapOf("w1" to tree)
            failRestore = BackendError.Offline("no route")
            failTree = BackendError.Offline("no route")
        }
        val backend = CachingBackend(inner).apply {
            cached = mapOf("w1" to listOf(aTask("a"), aTask("b"), aTask("c", done = true)))
            failTasks = BackendError.Offline("no route")
        }
        val vm = AppViewModel(backend, MemoryStore(refreshToken = "keep"), dispatcher)
        val s = vm.state.value
        assertEquals(Phase.SignedIn, s.phase)
        assertTrue(s.offlineStart)
        assertEquals(listOf("a", "b", "c"), s.tasks.map { it.id })
        assertEquals(2, s.taskCounts["p1"])
    }

    @Test fun `the server's tasks replace the stored ones`() {
        val inner = FakeBackend().apply {
            trees = mapOf("w1" to tree)
            tasks = listOf(aTask("fresh"))
        }
        val backend = CachingBackend(inner).apply { cached = mapOf("w1" to listOf(aTask("old"))) }
        val vm = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        assertEquals(listOf("fresh"), vm.state.value.tasks.map { it.id })
    }

    @Test fun `no stored tasks and no server leaves the list empty`() {
        val inner = FakeBackend().apply {
            cachedWorkspaces = listOf(workspace("w1", "Cached"))
            failRestore = BackendError.Offline("no route")
            failTree = BackendError.Offline("no route")
        }
        val backend = CachingBackend(inner).apply { failTasks = BackendError.Offline("no route") }
        val vm = AppViewModel(backend, MemoryStore(refreshToken = "keep"), dispatcher)
        assertTrue(vm.state.value.tasks.isEmpty())
    }
}
