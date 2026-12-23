package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.OfflineSync
import com.notivelo.app.data.PageStatus
import com.notivelo.app.data.SaveState
import com.notivelo.app.data.SyncResult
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

/** Local-first sync (M7): the pure rules in [OfflineSync] and the view model's wiring against [FakeBackend]. */
@OptIn(ExperimentalCoroutinesApi::class)
class OfflineSyncTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: FakeBackend
    private lateinit var store: MemoryStore

    private val tree = Tree(
        notebooks = listOf(notebook("nb1", "One")),
        sections = listOf(section("s1", "nb1", "Sec")),
        pages = listOf(page("p1", "s1", "Page one"), page("p2", "s1", "Page two"), page("lp", "s1", "Made offline")),
    )
    private val synced = tree.copy(pages = listOf(page("p1", "s1", "Page one"), page("p2", "s1", "Page two"), page("p9", "s1", "Made offline")))

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = FakeBackend().apply { trees = mapOf("w1" to tree) }
        store = MemoryStore(refreshToken = "rt")
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    private fun model() = AppViewModel(backend, store, dispatcher)

    // Pure rules

    @Test
    fun remapFollowsTheOpenIds() {
        val s = AppState(pageId = "lp", sectionId = "ls", notebookId = "nb1", phoneNotebookId = "ln")
        val r = OfflineSync.remap(s, mapOf("lp" to "p9", "ls" to "s9", "ln" to "n9"))
        assertEquals("p9", r.pageId)
        assertEquals("s9", r.sectionId)
        assertEquals("nb1", r.notebookId)
        assertEquals("n9", r.phoneNotebookId)
        assertEquals(s, OfflineSync.remap(s, emptyMap()))
    }

    @Test
    fun anOpenPageClosesWhenRemovedOrLocked() {
        assertEquals("This page was deleted.", OfflineSync.closeNotice("p1", SyncResult(removedPages = listOf("p1")), unlocked = false))
        assertEquals("This page was locked.", OfflineSync.closeNotice("p1", SyncResult(lockedPages = listOf("p1")), unlocked = false))
        assertNull(OfflineSync.closeNotice("p1", SyncResult(lockedPages = listOf("p1")), unlocked = true))
        assertNull(OfflineSync.closeNotice("p1", SyncResult(removedPages = listOf("p2")), unlocked = false))
        assertNull(OfflineSync.closeNotice(null, SyncResult(removedPages = listOf("p1")), unlocked = false))
    }

    @Test
    fun refusedChangesSayTheFirstReason() {
        assertNull(OfflineSync.refusedNotice(emptyList()))
        assertEquals("A change could not be synced and is kept on this device: Section not found", OfflineSync.refusedNotice(listOf("page lp: Section not found")))
        assertEquals("A change could not be synced and is kept on this device: Nope (and 1 more)", OfflineSync.refusedNotice(listOf("section s: Nope", "page p: x")))
        assertEquals("A change could not be synced and is kept on this device.", OfflineSync.refusedNotice(listOf("odd")))
    }

    @Test
    fun onlyPagesThatAreNotOpenAreFlushed() {
        assertEquals(listOf("p2"), OfflineSync.pagesToFlush(SyncResult(queuedPages = listOf("p1", "p2", "p2")), "p1"))
    }

    @Test
    fun thePillCountsWhatWaits() {
        assertEquals("Offline. Changes sync when you reconnect.", OfflineSync.pillText(0))
        assertEquals("Offline. 1 change waiting to sync.", OfflineSync.pillText(1))
        assertEquals("Offline. 3 changes waiting to sync.", OfflineSync.pillText(3))
    }

    @Test
    fun aConnectingPageIsOfflineWhenTheAppKnowsItIs() {
        assertEquals(SaveState.Offline, SaveState.of(PageStatus.Connecting, 0, appOffline = true))
        assertEquals(SaveState.Connecting, SaveState.of(PageStatus.Connecting, 0, appOffline = false))
        assertEquals(SaveState.Saving, SaveState.of(PageStatus.Synced, 2, appOffline = true))
    }

    // The view model

    @Test
    fun aSessionSyncsAtLaunch() {
        model()
        assertTrue(backend.syncs.isNotEmpty())
        assertTrue(backend.syncs.all { it.startsWith("sync:") })
    }

    @Test
    fun anOfflineSyncShowsThePillWithTheCount() {
        val vm = model()
        backend.syncResults = mutableListOf(SyncResult(offline = true, waiting = 2))
        backend.pending = 2
        vm.syncNow()
        assertTrue(vm.state.value.syncOffline)
        assertEquals(2, vm.state.value.waiting)
        backend.syncResults = mutableListOf(SyncResult())
        backend.pending = 0
        vm.onNetworkBack()
        assertFalse(vm.state.value.syncOffline)
        assertEquals(0, vm.state.value.waiting)
    }

    @Test
    fun thePillWaitsThirtySecondsOfflineInASession() {
        assertEquals(30_000L, OfflineSync.PILL_AFTER_MS)
        assertFalse(OfflineSync.pillVisible(offlineStart = false, syncOffline = true, longOffline = false))
        assertTrue(OfflineSync.pillVisible(offlineStart = false, syncOffline = true, longOffline = true))
        assertFalse(OfflineSync.pillVisible(offlineStart = false, syncOffline = false, longOffline = true))
        assertTrue(OfflineSync.pillVisible(offlineStart = true, syncOffline = false, longOffline = false))
    }

    @Test
    fun aRemovedOpenPageCloses() {
        val vm = model()
        vm.openPage("p1")
        backend.syncResults = mutableListOf(SyncResult(removedPages = listOf("p1"), treeChanged = true))
        vm.syncNow()
        assertNull(vm.state.value.pageId)
        assertEquals("This page was deleted.", vm.state.value.notice)
    }

    @Test
    fun queuedEditsOfClosedPagesAreSent() {
        val vm = model()
        vm.openPage("p1")
        backend.syncResults = mutableListOf(SyncResult(queuedPages = listOf("p1", "p2")))
        vm.syncNow()
        assertEquals(listOf("p2"), backend.flushed)
    }

    @Test
    fun aRefusedChangeIsSaid() {
        val vm = model()
        backend.syncResults = mutableListOf(SyncResult(refused = listOf("page lp: Section not found")))
        vm.syncNow()
        assertEquals("A change could not be synced and is kept on this device: Section not found", vm.state.value.notice)
    }

    @Test
    fun aPageMadeOfflineOpensLiveOnlyOffline() {
        val vm = model()
        backend.localNodes += "lp"
        val before = backend.syncs.size
        vm.openPage("lp")
        // Online: not connected under the local id; a sync sends it first.
        assertFalse("lp" in backend.openedPages)
        assertTrue(backend.syncs.size > before)
        vm.openPage("p1")
        backend.offline = true
        vm.openPage("lp")
        assertTrue("lp" in backend.openedPages)
    }

    @Test
    fun aPageMadeOfflineFollowsItsServerId() {
        val vm = model()
        backend.localNodes += "lp"
        backend.offline = true
        vm.openPage("lp")
        assertEquals(listOf("lp"), backend.openedPages)
        // The network is back: the sync sends the page, which gets the server's id, and it opens under that.
        backend.offline = false
        backend.localNodes.clear()
        backend.cachedTrees = mapOf("w1" to synced)
        backend.syncResults = mutableListOf(SyncResult(treeChanged = true, remapped = mapOf("lp" to "p9")))
        vm.onNetworkBack()
        assertEquals("p9", vm.state.value.pageId)
        assertEquals(synced, vm.state.value.tree)
        assertEquals(listOf("lp", "p9"), backend.openedPages)
    }

    @Test
    fun theCoreListenerRemapsToo() {
        val vm = model()
        backend.localNodes += "lp"
        backend.offline = true
        vm.openPage("lp")
        backend.cachedTrees = mapOf("w1" to synced)
        backend.onRemapped!!(mapOf("lp" to "p9"))
        assertEquals("p9", vm.state.value.pageId)
    }
}
