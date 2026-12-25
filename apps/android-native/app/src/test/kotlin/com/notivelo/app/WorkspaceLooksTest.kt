package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.WsLook
import com.notivelo.app.data.WsLooks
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

class WsLooksBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    var failWrite: BackendError? = null
    var stored = WsLooks()
    var server = WsLooks()

    override fun cachedWorkspaceLooks(): WsLooks = stored
    override fun refreshWorkspaceLooks(): WsLooks {
        calls += "refresh"
        stored = server
        return server
    }

    override fun setWorkspaceLook(workspaceId: String, icon: String?, iconColor: String?) {
        calls += "look:$workspaceId:$icon:$iconColor"
        failWrite?.let { throw it }
    }

    override fun createWorkspaceWithLook(name: String, icon: String?, iconColor: String?): String {
        calls += "create:$name:$icon:$iconColor"
        failWrite?.let { throw it }
        base.workspaces = base.workspaces + workspace("w3", name)
        return "w3"
    }

    override fun setWorkspaceOrder(ids: List<String>): List<String> {
        calls += "order:" + ids.joinToString(",")
        failWrite?.let { throw it }
        return ids
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class WorkspaceLooksTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: WsLooksBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = WsLooksBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    // The rules (the core's, in Kotlin)

    @Test
    fun anUnknownIconDrawsTheFolder() {
        assertEquals("folder", WsLooks.preset(null))
        assertEquals("church", WsLooks.preset("church"))
        assertEquals("folder", WsLooks.preset("rocket"))
        assertEquals("folder", WsLooks.preset("emoji:🚀"))
        assertEquals("🚀", WsLooks.emoji("emoji:🚀"))
        assertNull(WsLooks.emoji("emoji:"))
        assertNull(WsLooks.emoji("star"))
        assertNull(WsLooks.emoji(null))
    }

    @Test
    fun onlyHexColoursAreDrawn() {
        assertEquals("#6366f1", WsLooks.color("#6366f1"))
        assertEquals("#6366F1", WsLooks.color("#6366F1"))
        assertNull(WsLooks.color("red"))
        assertNull(WsLooks.color("#12345"))
        assertNull(WsLooks.color("#12345g"))
        assertNull(WsLooks.color(null))
        assertEquals(9, WsLooks.COLORS.size)
        assertTrue(WsLooks.COLORS.all { WsLooks.color(it) == it })
        assertEquals(listOf("folder", "home", "briefcase", "church", "school", "team", "heart", "star"), WsLooks.PRESETS.map { it.first })
    }

    @Test
    fun oneEmojiIsAnIcon() {
        assertEquals("emoji:🚀", WsLooks.emojiIcon(" 🚀 "))
        assertEquals("emoji:🇳🇱", WsLooks.emojiIcon("🇳🇱"))
        assertEquals("emoji:👍🏽", WsLooks.emojiIcon("👍🏽"))
        assertEquals("emoji:👨‍👩‍👧", WsLooks.emojiIcon("👨‍👩‍👧"))
        assertEquals("emoji:❤️", WsLooks.emojiIcon("❤️"))
        assertNull(WsLooks.emojiIcon(""))
        assertNull(WsLooks.emojiIcon("a"))
        assertNull(WsLooks.emojiIcon("🚀🚀"))
        assertNull(WsLooks.emojiIcon("🚀 x"))
        assertNull(WsLooks.emojiIcon("🚀a"))
    }

    @Test
    fun theSavedOrderComesFirstAndTheRestKeepTheirPlace() {
        val list = listOf("a", "b", "c", "d")
        assertEquals(list, WsLooks.inOrder(list, emptyList()) { it })
        assertEquals(listOf("c", "a", "b", "d"), WsLooks.inOrder(list, listOf("c", "gone", "a")) { it })
        assertEquals(listOf("d", "a", "b", "c"), WsLooks.inOrder(list, listOf("d", "a", "d")) { it })
    }

    @Test
    fun movingStopsAtTheEnds() {
        val ids = listOf("a", "b", "c")
        assertEquals(listOf("b", "a", "c"), WsLooks.moved(ids, "b", -1))
        assertEquals(listOf("a", "c", "b"), WsLooks.moved(ids, "b", 1))
        assertNull(WsLooks.moved(ids, "a", -1))
        assertNull(WsLooks.moved(ids, "c", 1))
        assertNull(WsLooks.moved(ids, "x", 1))
        assertNull(WsLooks.moved(ids, "b", 0))
    }

    @Test
    fun aLookWithNothingSetIsNotKept() {
        val one = WsLooks.with(emptyMap(), "w1", "star", null)
        assertEquals(mapOf("w1" to WsLook("star", null)), one)
        assertEquals(mapOf("w1" to WsLook(null, "#ef4444")), WsLooks.with(one, "w1", null, "#ef4444"))
        assertTrue(WsLooks.with(one, "w1", null, null).isEmpty())
    }

    // The app

    @Test
    fun theLooksAndTheOrderAreReadAtLaunch() {
        backend.server = WsLooks(mapOf("w2" to WsLook("star", "#ef4444")), listOf("w2", "w1"))
        val m = model()
        assertTrue("refresh" in backend.calls)
        assertEquals(WsLook("star", "#ef4444"), m.state.value.workspaceLooks["w2"])
        assertNull(m.state.value.workspaceLooks["w1"])
        assertEquals(listOf("w2", "w1"), m.state.value.workspaces.map { it.id })
    }

    @Test
    fun aPickShowsAtOnceAndIsSaved() {
        val m = model()
        m.account.setWorkspaceLook("w1", "church", "#10b981")
        assertTrue("look:w1:church:#10b981" in backend.calls)
        assertEquals(WsLook("church", "#10b981"), m.state.value.workspaceLooks["w1"])
        m.account.setWorkspaceLook("w1", null, null)
        assertNull(m.state.value.workspaceLooks["w1"])
    }

    @Test
    fun aRefusedPickPutsTheOldLookBack() {
        val m = model()
        m.account.setWorkspaceLook("w1", "church", null)
        backend.failWrite = BackendError.Other("Only owners and admins can change it.")
        m.account.setWorkspaceLook("w1", "star", "#ef4444")
        assertEquals(WsLook("church", null), m.state.value.workspaceLooks["w1"])
        assertEquals("Only owners and admins can change it.", m.state.value.notice)
    }

    @Test
    fun movingAWorkspaceReordersTheListAndSavesTheOrder() {
        val m = model()
        assertEquals(listOf("w1", "w2"), m.state.value.workspaces.map { it.id })
        m.account.moveWorkspace("w2", -1)
        assertEquals(listOf("w2", "w1"), m.state.value.workspaces.map { it.id })
        assertTrue("order:w2,w1" in backend.calls)
        // Already first: nothing to save.
        backend.calls.clear()
        m.account.moveWorkspace("w2", -1)
        assertFalse(backend.calls.any { it.startsWith("order:") })
    }

    @Test
    fun aNewWorkspaceTakesItsIconAndColour() {
        val m = model()
        m.account.newWorkspaceDialog(true)
        m.account.createWorkspaceWithLook(" Third ", "heart", "#ec4899")
        assertTrue("create:Third:heart:#ec4899" in backend.calls)
        assertEquals(WsLook("heart", "#ec4899"), m.state.value.workspaceLooks["w3"])
        assertEquals(3, m.state.value.workspaces.size)
        assertFalse(m.state.value.account.workspace.creating)
    }
}
