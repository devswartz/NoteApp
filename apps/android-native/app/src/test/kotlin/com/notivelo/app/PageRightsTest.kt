package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.PageRights
import com.notivelo.app.data.WsTree
import com.notivelo.app.ui.pages.canEditPage
import com.notivelo.app.ui.pages.viewOnlyNotice
import com.notivelo.app.ui.workspace.ExtrasState
import com.notivelo.core.GrantRole
import com.notivelo.core.SharedPageEntry
import com.notivelo.core.Tree
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Who can edit a page (the web's `canEdit`), and that a page you can only view is read-only. */
@OptIn(ExperimentalCoroutinesApi::class)
class PageRightsTest {
    private val dispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private val tree = Tree(listOf(notebook("nb1")), listOf(section("s1", "nb1")), listOf(page("p1", "s1")))

    private fun shared(id: String, canEdit: Boolean) = SharedPageEntry(id, "Plan", null, "w9", "Other", false, canEdit, "Sam", "2026-12-01T10:00:00Z")

    private fun state(notebookRole: GrantRole = GrantRole.EDIT, workspaceRole: String = "member", focused: String = "w1", shares: List<SharedPageEntry> = emptyList()): AppState {
        val w1 = workspace("w1").copy(role = workspaceRole)
        return AppState(
            workspaces = listOf(w1, workspace("w2")), workspaceId = focused, tree = tree, notebookWs = mapOf("nb1" to "w1"),
            workspaceTrees = listOf(WsTree(w1, tree, mapOf("nb1" to notebookRole))), extras = ExtrasState(shared = shares),
        )
    }

    @Test
    fun theNotebookDecidesAndAShareOnlyWithoutIt() {
        assertTrue(PageRights.canEdit(inTree = true, notebookEditable = true, shareCanEdit = false))
        assertFalse(PageRights.canEdit(inTree = true, notebookEditable = false, shareCanEdit = true))
        assertTrue(PageRights.canEdit(inTree = false, notebookEditable = true, shareCanEdit = true))
        assertFalse(PageRights.canEdit(inTree = false, notebookEditable = true, shareCanEdit = false))
        assertFalse(PageRights.canEdit(inTree = false, notebookEditable = true, shareCanEdit = null))
    }

    @Test
    fun aPageGoesByItsOwnNotebookAndWorkspace() {
        assertTrue(state().canEditPage("p1"))
        assertTrue(state(GrantRole.MANAGE).canEditPage("p1"))
        assertFalse(state(GrantRole.VIEW).canEditPage("p1"))
        assertFalse(state(GrantRole.VIEW, shares = listOf(shared("p1", true))).canEditPage("p1"))
        // The page's workspace, not the one in hand.
        assertFalse(state(workspaceRole = "viewer", focused = "w2").canEditPage("p1"))
    }

    @Test
    fun aPageOnlySharedWithYouGoesByTheShare() {
        val s = state(shares = listOf(shared("p8", false), shared("p9", true)))
        assertFalse(s.canEditPage("p8"))
        assertTrue(s.canEditPage("p9"))
        assertFalse(s.canEditPage("unknown"))
        assertEquals("You can only view this page.", s.viewOnlyNotice("p8"))
        assertNull(s.viewOnlyNotice("p9"))
        assertNull(s.viewOnlyNotice("unknown"))
        assertEquals("You can view this notebook but not edit it.", state(GrantRole.VIEW).viewOnlyNotice("p1"))
        assertEquals("You can only view this workspace.", state(workspaceRole = "viewer").viewOnlyNotice("p1"))
    }

    @Test
    fun nothingIsWrittenToAPageYouCanOnlyView() {
        val backend = FakeBackend()
        backend.workspaces = listOf(workspace("w1").copy(role = "viewer"))
        backend.trees = mapOf("w1" to tree)
        val vm = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        vm.openPage("p1")
        assertNotNull(vm.state.value.page)
        vm.startEditing("b1")
        vm.createBox(0.0, 0.0)
        vm.moveBox("b1", 1.0, 2.0)
        vm.resizeBox("b1", 300.0)
        vm.setPageSettings("blue", null)
        vm.deleteBoxes(listOf("b1"))
        vm.useBuiltinTemplate("meeting")
        vm.toggleDraw()
        vm.addInkStroke(com.notivelo.app.ink.InkStrokeSpec(0, 0L, 2f, false, DoubleArray(12)))
        vm.eraseInk(floatArrayOf(1f, 2f, 3f, 4f), true)
        vm.renamePage("p1", "Mine")
        vm.setPageIcon("p1", "🚀")
        assertTrue(backend.pageCalls.isEmpty())
        assertTrue(backend.pageMetaCalls.isEmpty())
        assertTrue(backend.openedBoxes.isEmpty())
        assertFalse(vm.state.value.ink.open)
        assertEquals("p1", vm.state.value.tree?.pages?.first()?.title)
        assertEquals("You can only view this workspace.", vm.state.value.notice)
    }
}
