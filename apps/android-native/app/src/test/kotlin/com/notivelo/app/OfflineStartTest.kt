package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.Phase
import com.notivelo.core.Tree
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

/** Opening the app with no network, from what is saved on the device, and coming back online. */
@OptIn(ExperimentalCoroutinesApi::class)
class OfflineStartTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore
    private val tree = Tree(listOf(notebook("nb1", "One")), listOf(section("s1", "nb1")), listOf(page("p1", "s1")))

    @Before fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend().apply {
            trees = mapOf("w1" to tree)
            cachedWorkspaces = listOf(workspace("w1", "Cached"))
            cachedTrees = mapOf("w1" to tree)
            failRestore = BackendError.Offline("no route")
            failWorkspaces = BackendError.Offline("no route")
            failTree = BackendError.Offline("no route")
        }
        store = MemoryStore(refreshToken = "keep")
    }

    @After fun tearDown() { Dispatchers.resetMain() }

    @Test fun `opens the saved workspace and tree and keeps the token`() {
        val vm = AppViewModel(backend, store, dispatcher)
        val s = vm.state.value
        assertEquals(Phase.SignedIn, s.phase)
        assertTrue(s.offlineStart)
        assertEquals("w1", s.workspaceId)
        assertEquals(tree, s.tree)
        assertNull(s.error)
        assertEquals("keep", store.refreshToken)
    }

    @Test fun `retry while still offline stays on the saved data`() {
        val vm = AppViewModel(backend, store, dispatcher)
        vm.retryConnection()
        assertTrue(vm.state.value.offlineStart)
        assertEquals(Phase.SignedIn, vm.state.value.phase)
    }

    @Test fun `retry that reaches the server enters the session`() {
        val vm = AppViewModel(backend, store, dispatcher)
        backend.failRestore = null
        backend.failWorkspaces = null
        backend.failTree = null
        vm.retryConnection()
        val s = vm.state.value
        assertFalse(s.offlineStart)
        assertEquals("Demo User", s.user?.name)
        assertEquals("rt-rotated", store.refreshToken)
    }

    @Test fun `a token the server rejects on retry signs out`() {
        val vm = AppViewModel(backend, store, dispatcher)
        backend.failRestore = BackendError.SignedOut
        vm.retryConnection()
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertNull(store.refreshToken)
    }

    @Test fun `nothing saved shows the sign in with the error as before`() {
        backend.cachedWorkspaces = null
        val vm = AppViewModel(backend, store, dispatcher)
        assertEquals(Phase.SignedOut, vm.state.value.phase)
        assertFalse(vm.state.value.offlineStart)
    }
}
