package com.notivelo.app

import androidx.compose.ui.geometry.Rect
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.pages.DropZone
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.PagesDrop
import com.notivelo.app.ui.pages.TreeDragState
import com.notivelo.app.ui.pages.TreeMove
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

/** A drag of several picked pages in the tree (parity gap 39; ui/pages/PagesDrop.kt): what it carries, where it lands, the moves it makes. */
@OptIn(ExperimentalCoroutinesApi::class)
class PagesDropTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: TreeBackend

    // n1: s1 (p1, p2, p3, p5), s2 (p4); n2: s5 (empty)
    private val tree = Tree(
        notebooks = listOf(notebook("n1", "Work", 0.0), notebook("n2", "Home", 1.0)),
        sections = listOf(section("s1", "n1", "Inbox"), section("s2", "n1", "Projects", position = 1.0), section("s5", "n2", "Chores")),
        pages = listOf(
            page("p1", "s1", "One", 0.0), page("p2", "s1", "Two", 1.0), page("p3", "s1", "Three", 2.0), page("p5", "s1", "Five", 3.0),
            page("p4", "s2", "Four"),
        ),
    )
    private val index = TreeIndex(tree)

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = TreeBackend()
        backend.base.trees = mapOf("w1" to tree)
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    private fun apply(target: List<String>, steps: List<Pair<String, Int>>): List<String> {
        val now = target.toMutableList()
        for ((id, at) in steps) {
            now.remove(id)
            now.add(at, id)
        }
        return now
    }

    @Test
    fun aDragOfOneOfSeveralPickedPagesCarriesThemAllInListOrder() {
        assertEquals(listOf("p1", "p3", "p4"), PagesDrop.carried(index, listOf("p4", "p3", "p1"), "p3"))
        // A page that is not picked, a single pick, or no tree: just the row.
        assertEquals(listOf("p2"), PagesDrop.carried(index, listOf("p4", "p3", "p1"), "p2"))
        assertEquals(listOf("p1"), PagesDrop.carried(index, listOf("p1"), "p1"))
        assertEquals(listOf("p1"), PagesDrop.carried(null, listOf("p1", "p3"), "p1"))
        // A picked page that is gone does not count.
        assertEquals(listOf("p1"), PagesDrop.carried(index, listOf("p1", "gone"), "p1"))
    }

    @Test
    fun aDropOnASectionPutsThemAtItsEnd() {
        assertEquals(PagesDrop.Move(listOf("p1", "p3"), "s2", null), PagesDrop.resolve(index, listOf("p1", "p3"), NodeKind.Section, "s2", DropZone.Into))
        assertEquals(PagesDrop.Move(listOf("p1", "p4"), "s5", null), PagesDrop.resolve(index, listOf("p1", "p4"), NodeKind.Section, "s5", DropZone.Before))
        // Onto their own section: they go to its end; nothing when they are its last pages already.
        assertEquals(PagesDrop.Move(listOf("p1", "p2"), "s1", null), PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Section, "s1", DropZone.Into))
        assertNull(PagesDrop.resolve(index, listOf("p3", "p5"), NodeKind.Section, "s1", DropZone.Into))
    }

    @Test
    fun aDropOnAPageLandsBeforeOrAfterItAmongThePagesThatStay() {
        assertEquals(PagesDrop.Move(listOf("p1", "p2"), "s1", 2), PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Page, "p5", DropZone.After))
        assertEquals(PagesDrop.Move(listOf("p1", "p2"), "s1", 1), PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Page, "p5", DropZone.Before))
        assertEquals(PagesDrop.Move(listOf("p1", "p3"), "s2", 0), PagesDrop.resolve(index, listOf("p1", "p3"), NodeKind.Page, "p4", DropZone.Before))
        assertEquals(PagesDrop.Move(listOf("p1", "p3"), "s2", 1), PagesDrop.resolve(index, listOf("p1", "p3"), NodeKind.Page, "p4", DropZone.After))
    }

    @Test
    fun dropsThatAreNotAllowedOrChangeNothingMakeNoMove() {
        // Onto one of the dragged pages, onto a notebook, onto something that is gone.
        assertNull(PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Page, "p2", DropZone.After))
        assertNull(PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Notebook, "n2", DropZone.Into))
        assertNull(PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Page, "gone", DropZone.Before))
        // Where they are already: p1 and p2 before p3.
        assertNull(PagesDrop.resolve(index, listOf("p1", "p2"), NodeKind.Page, "p3", DropZone.Before))
        // Not next to each other yet: dropping p1 and p3 before p5 closes ranks.
        assertEquals(PagesDrop.Move(listOf("p1", "p3"), "s1", 1), PagesDrop.resolve(index, listOf("p1", "p3"), NodeKind.Page, "p5", DropZone.Before))
    }

    @Test
    fun theStepsKeepThePagesTogetherInOrder() {
        val other = listOf("p", "q", "r")
        assertEquals(listOf("p", "a", "b", "q", "r"), apply(other, PagesDrop.steps(other, listOf("a", "b"), 1)))
        assertEquals(listOf("a", "b", "p", "q", "r"), apply(other, PagesDrop.steps(other, listOf("a", "b"), 0)))
        assertEquals(listOf("a" to 3, "b" to 4), PagesDrop.steps(other, listOf("a", "b"), null))
        // An index past the end is the end; a mix of sections lands in the order given.
        assertEquals(listOf("p", "q", "x", "r"), apply(other, PagesDrop.steps(other, listOf("x", "r"), 9)))
        assertEquals(listOf("p", "x", "r", "y", "q"), apply(other, PagesDrop.steps(other, listOf("x", "r", "y"), 1)))
        // Within one section the index is among the pages that stay: down past the others, and up closing ranks.
        val own = listOf("a", "b", "c", "d", "e")
        assertEquals(listOf("c", "d", "a", "b", "e"), apply(own, PagesDrop.steps(own, listOf("a", "b"), 2)))
        assertEquals(listOf("b", "d", "a", "c", "e"), apply(own, PagesDrop.steps(own, listOf("b", "d"), 0)))
        assertEquals(listOf("a", "b", "d", "c", "e"), apply(own, PagesDrop.steps(own, listOf("b", "d"), 1)))
        assertEquals(listOf("a", "c", "e", "b", "d"), apply(own, PagesDrop.steps(own, listOf("b", "d"), null)))
    }

    private fun drag(picked: List<String>): Triple<TreeDragState, MutableList<PagesDrop.Move>, MutableList<TreeMove>> {
        val several = mutableListOf<PagesDrop.Move>()
        val single = mutableListOf<TreeMove>()
        val d = TreeDragState()
        d.index = index
        d.picked = picked
        d.onMovePages = { several += it }
        d.onMove = { single += it }
        // s1 at 0, its pages p1, p2, p3, p5 below it, then s2 and p4: rows of 20.
        val rows = listOf(NodeKind.Section to "s1", NodeKind.Page to "p1", NodeKind.Page to "p2", NodeKind.Page to "p3", NodeKind.Page to "p5", NodeKind.Section to "s2", NodeKind.Page to "p4")
        rows.forEachIndexed { i, (kind, id) -> d.register(kind, id, Rect(0f, i * 20f, 100f, i * 20f + 20f)) }
        return Triple(d, several, single)
    }

    @Test
    fun aDragOfSeveralPagesShowsHowManyAtThePointer() {
        val (d, _, _) = drag(listOf("p3", "p1"))
        val badge = com.notivelo.app.ui.pages.DragBadgeState()
        d.badge = badge
        // Held but not moved yet (it may still be the row's menu): no badge.
        d.start(NodeKind.Page, "p1", 10f, 5f)
        assertEquals(0, badge.count)
        d.move(80f, 20f)
        assertEquals(2, badge.count)
        assertEquals(androidx.compose.ui.geometry.Offset(25f, 110f), badge.at)
        d.end { }
        assertEquals(0, badge.count)
        // One page: no badge.
        val (one, _, _) = drag(emptyList())
        one.badge = badge
        one.start(NodeKind.Page, "p1", 10f)
        one.move(80f)
        assertEquals(0, badge.count)
    }

    @Test
    fun lettingGoOverASectionMovesEveryPickedPage() {
        val (d, several, single) = drag(listOf("p3", "p1"))
        d.start(NodeKind.Page, "p1", 10f)
        assertTrue(d.carries(NodeKind.Page, "p1"))
        assertTrue("the other picked page goes with it", d.carries(NodeKind.Page, "p3"))
        assertFalse(d.carries(NodeKind.Page, "p2"))
        assertFalse(d.carries(NodeKind.Section, "s1"))
        // From p1 (y 30) to the middle of s2 (y 110).
        d.move(80f)
        assertEquals(NodeKind.Section to "s2", d.hit?.let { it.kind to it.id })
        d.end { }
        assertEquals(listOf(PagesDrop.Move(listOf("p1", "p3"), "s2", null)), several)
        assertTrue(single.isEmpty())
        assertFalse(d.carries(NodeKind.Page, "p3"))
    }

    @Test
    fun aPickedPageIsNotAPlaceToDropTheOthers() {
        val (d, several, single) = drag(listOf("p1", "p3"))
        d.start(NodeKind.Page, "p1", 10f)
        // Over p3 (y 70): one of the dragged pages.
        d.move(40f)
        assertNull(d.hit)
        d.end { }
        assertTrue(several.isEmpty())
        assertTrue(single.isEmpty())
    }

    @Test
    fun aDragOfAPageThatIsNotPickedMovesJustThatPage() {
        val (d, several, single) = drag(listOf("p1", "p3"))
        d.start(NodeKind.Page, "p2", 10f)
        assertFalse(d.carries(NodeKind.Page, "p1"))
        // From p2 (y 50) to the middle of s2 (y 110).
        d.move(60f)
        d.end { }
        assertTrue(several.isEmpty())
        assertEquals(listOf<TreeMove>(TreeMove.Page("p2", "s2", null)), single)
    }

    @Test
    fun theDropMovesThePagesOneByOneAndEndsTheMode() {
        val m = model()
        m.pages.togglePageSelect("p3")
        m.pages.pickPage("p1")
        m.pages.placePages(listOf("p3", "p1"), "s2", 0)
        // In the order the list shows them, not the order they were picked in.
        assertEquals(listOf("movePage:p1:s2", "movePage:p3:s2"), backend.calls.filter { it.startsWith("movePage:") })
        val pages = m.state.value.tree!!.pages
        assertTrue(listOf("p1", "p3", "p4").all { id -> pages.first { it.id == id }.sectionId == "s2" })
        assertFalse(m.state.value.pages.selecting)
        assertTrue(m.state.value.pages.selectedPages.isEmpty())
        assertEquals("2 pages moved", m.state.value.notice)
    }
}
