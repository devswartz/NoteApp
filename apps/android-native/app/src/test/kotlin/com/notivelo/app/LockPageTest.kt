package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.pages.LockRules
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.core.Tree
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class PageLockBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    var fail: BackendError? = null

    private fun check(call: String) {
        calls += call
        fail?.let { throw it }
    }

    override fun lockPage(pageId: String) {
        check("lock:$pageId")
        base.trees = base.trees.mapValues { (_, t) -> t.copy(pages = t.pages.map { if (it.id == pageId) it.copy(locked = true) else it }) }
    }

    override fun removePageLock(pageId: String, password: String) {
        check("remove:$pageId:$password")
        base.trees = base.trees.mapValues { (_, t) -> t.copy(pages = t.pages.map { if (it.id == pageId) it.copy(locked = false) else it }) }
    }

    override fun unlockLockedNotes(password: String): String {
        check("unlock:$password")
        return "2026-12-01T10:05:00Z"
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class LockPageTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: PageLockBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = PageLockBackend()
        backend.base.trees = mapOf("w1" to Tree(listOf(notebook("n1")), listOf(section("s1", "n1")), listOf(page("p1", "s1", "Secret"))))
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun lockingAPageMarksItLockedInTheTree() {
        val m = model()
        m.pages.open(TreeDialog.Lock("p1", false))
        m.pages.lockPage("p1")
        assertTrue(m.state.value.tree!!.pages.single().locked)
        assertEquals("Page locked", m.state.value.notice)
        assertNull(m.state.value.pages.dialog)
    }

    @Test
    fun aPageThatGotLockedLeavesRecent() {
        val m = model()
        m.openPage("p1")
        assertEquals(listOf("p1"), m.state.value.recentPages)
        m.pages.lockPage("p1")
        assertEquals(emptyList<String>(), m.state.value.recentPages)
    }

    @Test
    fun aRefusedLockShowsTheWebsWords() {
        val m = model()
        backend.fail = BackendError.Other("not_private: only you can see it")
        m.pages.open(TreeDialog.Lock("p1", false))
        m.pages.lockPage("p1")
        assertEquals(LockRules.NOT_PRIVATE, LockRules.friendly(m.state.value.pages.error))
        assertTrue(m.state.value.pages.dialog is TreeDialog.Lock)
        assertEquals("Set a locked-notes password in Settings > Security first.", LockRules.friendly("no_lock_password"))
        assertEquals("Wrong password. 3 tries left.", LockRules.friendly("Wrong password. 3 tries left."))
    }

    @Test
    fun removingALockNeedsThePassword() {
        val m = model()
        m.pages.lockPage("p1")
        m.pages.removeLock("p1", "")
        assertEquals(listOf("lock:p1"), backend.calls)
        m.pages.removeLock("p1", "hunter22")
        assertEquals("remove:p1:hunter22", backend.calls.last())
        assertTrue(!m.state.value.tree!!.pages.single().locked)
        assertEquals("Lock removed", m.state.value.notice)
    }

    @Test
    fun unlockingSendsThePasswordAndSaysSo() {
        val m = model()
        m.pages.unlockNotes("hunter22")
        assertEquals("unlock:hunter22", backend.calls.last())
        assertEquals("Locked pages unlocked", m.state.value.notice)
        m.pages.unlockNotes("")
        assertEquals(1, backend.calls.size)
    }
}
