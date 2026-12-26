package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.PageSelectRules
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.app.ui.tablet.PagesPanelRules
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

/** Several pages picked in select mode and moved to another section together (ui/pages/PageSelection.kt). */
@OptIn(ExperimentalCoroutinesApi::class)
class PageSelectionTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: TreeBackend

    private val tree = Tree(
        notebooks = listOf(notebook("n1", "Work", 0.0), notebook("n2", "Home", 1.0)),
        sections = listOf(
            section("s1", "n1", "Inbox"),
            section("s2", "n1", "Projects", position = 1.0),
            section("s5", "n2", "Chores"),
        ),
        pages = listOf(page("p1", "s1", "Welcome", 0.0), page("p2", "s1", "Ribbon page", 1.0), page("p3", "s1", "Task page", 2.0), page("p4", "s2", "Meeting notes")),
    )

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = TreeBackend()
        backend.base.trees = mapOf("w1" to tree)
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    private fun moves() = backend.calls.filter { it.startsWith("movePage:") }

    @Test
    fun aTapPicksAPageAndASecondTapLetsItGo() {
        assertEquals(listOf("p1", "p2"), PageSelectRules.toggle(listOf("p1"), "p2"))
        assertEquals(listOf("p2"), PageSelectRules.toggle(listOf("p1", "p2"), "p1"))
    }

    @Test
    fun pickedPagesMoveInListOrderAndThoseAlreadyThereStay() {
        val index = TreeIndex(tree)
        // Picked out of order, and one that is gone: the lists' order, without the missing one.
        assertEquals(listOf("p1", "p3", "p4"), PageSelectRules.ordered(index, listOf("p4", "gone", "p3", "p1")).map { it.id })
        assertEquals(listOf("p1", "p3"), PageSelectRules.toMove(index, listOf("p4", "p3", "p1"), "s2").map { it.id })
        assertTrue(PageSelectRules.toMove(index, listOf("p1", "p2"), "s1").isEmpty())
        assertEquals("s1", PageSelectRules.commonSection(index, listOf("p2", "p1")))
        assertNull(PageSelectRules.commonSection(index, listOf("p1", "p4")))
    }

    @Test
    fun movingTheOpenPageKeepsThePanesOnTheSectionItCameFrom() {
        val m = model()
        m.openPage("p1")
        fun panel() = PagesPanelRules.section(m.state.value, TreeIndex(m.state.value.tree!!))?.id
        assertEquals("s1", panel())
        // "Move to…" and a drop both end in movePage / placePage; several picked pages in movePages.
        m.pages.movePage("p1", "s2")
        assertEquals("s2", m.state.value.tree!!.pages.first { it.id == "p1" }.sectionId)
        assertEquals("p1", m.state.value.pageId)
        assertEquals("s1", m.state.value.sectionId)
        assertEquals("s1", panel())
        m.pages.placePage("p1", "s1", 0)
        m.pages.movePages(listOf("p1", "p2"), "s2")
        assertEquals("s1", panel())
        // Opening another page goes to that page's section again.
        m.openPage("p4")
        assertEquals("s2", panel())
    }

    @Test
    fun aCtrlClickPicksAndAShiftClickPicksTheRange() {
        // The first Ctrl-click keeps the open page picked; a second one on a picked page lets it go.
        assertEquals(listOf("p1", "p3"), PageSelectRules.clickToggle(emptyList(), "p3", "p1"))
        assertEquals(listOf("p1"), PageSelectRules.clickToggle(emptyList(), "p1", "p1"))
        assertEquals(listOf("p3"), PageSelectRules.clickToggle(emptyList(), "p3", null))
        assertEquals(listOf("p1"), PageSelectRules.clickToggle(listOf("p1", "p3"), "p3", "p2"))
        // Shift-click: from the anchor, else the open page, in the order on screen, either way round.
        val visible = listOf("p1", "p2", "p3", "p4")
        assertEquals(listOf("p2", "p3", "p4"), PageSelectRules.range("p2", "p4", "p1", visible))
        assertEquals(listOf("p1", "p2", "p3"), PageSelectRules.range(null, "p1", "p3", visible))
        assertEquals(listOf("p3"), PageSelectRules.range(null, "p3", null, visible))
        assertEquals(listOf("p2"), PageSelectRules.range("gone", "p2", null, visible))
        // The rows of one column, top to bottom; a page listed twice counts once.
        fun r(left: Float, top: Float) = androidx.compose.ui.geometry.Rect(left, top, left + 200f, top + 28f)
        assertEquals(listOf("p2", "p1"), PageSelectRules.column(listOf("p1" to r(40f, 60f), "p4" to r(300f, 0f), "p2" to r(40f, 30f), "p2" to r(40f, 90f)), 40f))
    }

    @Test
    fun aCtrlClickStartsSelectModeAndAShiftClickExtendsIt() {
        val m = model()
        m.openPage("p1")
        m.pages.clickPages("p3", false, emptyList())
        var s = m.state.value.pages
        assertTrue(s.selecting)
        assertEquals(listOf("p1", "p3"), s.selectedPages)
        // Shift-click ranges from the page last Ctrl-clicked.
        m.pages.clickPages("p2", true, listOf("p1", "p2", "p3"))
        s = m.state.value.pages
        assertEquals(listOf("p2", "p3"), s.selectedPages)
        m.pages.endPageSelection()
        assertFalse(m.state.value.pages.selecting)
        // With nothing picked a Shift-click ranges from the open page.
        m.pages.clickPages("p3", true, listOf("p1", "p2", "p3"))
        assertEquals(listOf("p1", "p2", "p3"), m.state.value.pages.selectedPages)
    }

    @Test
    fun theWordsOfTheBarTheDialogAndTheToast() {
        assertEquals("3 selected", PageSelectRules.count(3))
        assertEquals("Move 3 pages", PageSelectRules.title(3))
        assertEquals("Move 1 page", PageSelectRules.title(1))
        assertEquals("3 pages moved", PageSelectRules.moved(3))
        assertEquals("Page moved", PageSelectRules.moved(1))
    }

    @Test
    fun selectPagesInAPageMenuStartsTheModeWithThatPagePicked() {
        val m = model()
        m.pages.open(TreeDialog.Menu(NodeKind.Page, "p1"))
        m.pages.togglePageSelect("p1")
        val s = m.state.value.pages
        assertTrue(s.selecting)
        assertEquals(listOf("p1"), s.selectedPages)
        assertNull(s.dialog)
        // A tap picks another page and lets one go; the mode stays on with nothing picked.
        m.pages.pickPage("p2")
        m.pages.pickPage("p1")
        assertEquals(listOf("p2"), m.state.value.pages.selectedPages)
        m.pages.pickPage("p2")
        assertTrue(m.state.value.pages.selecting)
        // "Stop selecting pages" (or Done) ends it.
        m.pages.togglePageSelect("p3")
        assertFalse(m.state.value.pages.selecting)
        assertTrue(m.state.value.pages.selectedPages.isEmpty())
    }

    @Test
    fun aTapOutsideSelectModePicksNothing() {
        val m = model()
        m.pages.pickPage("p1")
        assertTrue(m.state.value.pages.selectedPages.isEmpty())
    }

    @Test
    fun openingAndClosingADialogKeepsTheSelection() {
        val m = model()
        m.pages.togglePageSelect(null)
        m.pages.pickPage("p1")
        m.pages.pickPage("p2")
        m.pages.open(TreeDialog.MovePages(listOf("p1", "p2")))
        assertEquals(listOf("p1", "p2"), m.state.value.pages.selectedPages)
        m.pages.close()
        assertNull(m.state.value.pages.dialog)
        assertTrue(m.state.value.pages.selecting)
        assertEquals(listOf("p1", "p2"), m.state.value.pages.selectedPages)
    }

    @Test
    fun moveToPutsThePickedPagesInTheSectionInListOrderAndEndsTheMode() {
        val m = model()
        m.pages.togglePageSelect("p3")
        m.pages.pickPage("p1")
        m.pages.pickPage("p2")
        m.pages.open(TreeDialog.MovePages(m.state.value.pages.selectedPages))
        m.pages.movePages(m.state.value.pages.selectedPages, "s2")
        // One move each, in the order the list shows them (not the order they were picked in).
        assertEquals(listOf("movePage:p1:s2", "movePage:p2:s2", "movePage:p3:s2"), moves())
        val pages = m.state.value.tree!!.pages
        assertTrue(listOf("p1", "p2", "p3", "p4").all { id -> pages.first { it.id == id }.sectionId == "s2" })
        val s = m.state.value.pages
        assertFalse(s.selecting)
        assertTrue(s.selectedPages.isEmpty())
        assertNull(s.dialog)
        assertEquals("3 pages moved", m.state.value.notice)
    }

    @Test
    fun pagesAlreadyInTheSectionAreNotMovedAgain() {
        val m = model()
        m.pages.togglePageSelect("p1")
        m.pages.pickPage("p4")
        m.pages.movePages(listOf("p1", "p4"), "s2")
        assertEquals(listOf("movePage:p1:s2"), moves())
        assertEquals("Page moved", m.state.value.notice)
    }

    @Test
    fun aRefusedMoveKeepsThePickerOpenWithTheReasonAndTheSelection() {
        val m = model()
        m.pages.togglePageSelect("p1")
        m.pages.pickPage("p2")
        m.pages.open(TreeDialog.MovePages(listOf("p1", "p2")))
        backend.fail = BackendError.Other("You can only view this notebook.")
        m.pages.movePages(listOf("p1", "p2"), "s5")
        val s = m.state.value.pages
        assertEquals("You can only view this notebook.", s.error)
        assertTrue(s.dialog is TreeDialog.MovePages)
        assertEquals(listOf("p1", "p2"), s.selectedPages)
        assertFalse(s.busy)
    }

    @Test
    fun endingTheModeClosesItsMovePicker() {
        val m = model()
        m.pages.togglePageSelect("p1")
        m.pages.open(TreeDialog.MovePages(listOf("p1")))
        m.pages.endPageSelection()
        assertNull(m.state.value.pages.dialog)
        assertFalse(m.state.value.pages.selecting)
    }
}
