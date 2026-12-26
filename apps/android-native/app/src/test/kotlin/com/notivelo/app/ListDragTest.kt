package com.notivelo.app

import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.pages.DropHit
import com.notivelo.app.ui.pages.DropZone
import com.notivelo.app.ui.pages.Favourites
import com.notivelo.app.ui.pages.ListDragState
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.TreeDragState
import com.notivelo.app.ui.pages.TreeMove
import com.notivelo.app.ui.tablet.PagesPanelRules
import com.notivelo.core.Tree
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Parity gap 43: page counts and the sort order on the phone's notebook and section screens, reordering Favourites, dragging in the tablet's pages panel. */
class ListDragTest {
    // nb: s1 (p1 "Beta", p2 "alpha", p3 untitled), s2 (p4)
    private val index = TreeIndex(
        Tree(
            notebooks = listOf(notebook("nb")),
            sections = listOf(section("s1", "nb", position = 0.0), section("s2", "nb", position = 1.0)),
            pages = listOf(
                page("p1", "s1", title = "Beta", position = 0.0, updatedAt = "2026-11-21T10:00:00Z"),
                page("p2", "s1", title = "alpha", position = 1.0, updatedAt = "2026-11-23T10:00:00Z"),
                page("p3", "s1", title = "", position = 2.0, updatedAt = "2026-11-22T10:00:00Z"),
                page("p4", "s2"),
            ),
        ),
    )
    private val s1 = index.section("s1")!!
    private val s2 = index.section("s2")!!

    // ---- the phone's screens

    @Test fun `a section row counts the section's own pages`() {
        assertEquals(3, index.pages(s1).size)
        assertEquals(1, index.pages(s2).size)
    }

    @Test fun `the section screen lists pages in the chosen order`() {
        val pages = index.pages(s1)
        assertEquals(listOf("p1", "p2", "p3"), PagesPanelRules.sorted(pages, "manual").map { it.id })
        assertEquals(listOf("p2", "p3", "p1"), PagesPanelRules.sorted(pages, "updated").map { it.id })
        assertEquals(listOf("p2", "p1", "p3"), PagesPanelRules.sorted(pages, "title").map { it.id })
    }

    // ---- Favourites

    @Test fun `a favourite goes before or after another one`() {
        val ids = listOf("a", "b", "c")
        assertEquals(listOf("c", "a", "b"), Favourites.move(ids, "c", "a", after = false))
        assertEquals(listOf("b", "c", "a"), Favourites.move(ids, "a", "c", after = true))
        assertEquals(listOf("a", "c", "b"), Favourites.move(ids, "c", "a", after = true))
        assertEquals(listOf("b", "a", "c"), Favourites.move(ids, "a", "c", after = false))
    }

    @Test fun `a move that changes nothing, or names an unknown page, keeps the list`() {
        val ids = listOf("a", "b", "c")
        assertEquals(ids, Favourites.move(ids, "a", "a", after = true))
        assertEquals(ids, Favourites.move(ids, "a", "b", after = false))
        assertEquals(ids, Favourites.move(ids, "x", "a", after = false))
        assertEquals(ids, Favourites.move(ids, "a", "x", after = false))
    }

    // ---- the pages panel's rules

    @Test fun `pages are dragged only in manual order by someone who can edit`() {
        assertTrue(PagesPanelRules.draggable(canEdit = true, sort = "manual"))
        assertFalse(PagesPanelRules.draggable(canEdit = true, sort = "title"))
        assertFalse(PagesPanelRules.draggable(canEdit = true, sort = "updated"))
        assertFalse(PagesPanelRules.draggable(canEdit = false, sort = "manual"))
    }

    @Test fun `a page dropped on a row of the panel goes before or after it`() {
        assertEquals(TreeMove.Page("p3", "s1", 0), PagesPanelRules.drop(index, "p3", "p1", after = false))
        assertEquals(TreeMove.Page("p1", "s1", 2), PagesPanelRules.drop(index, "p1", "p3", after = true))
        assertNull(PagesPanelRules.drop(index, "p1", "p2", after = false))
    }

    @Test fun `a page dropped below the last row goes to the end`() {
        assertEquals(TreeMove.Page("p1", "s1", null), PagesPanelRules.dropAtEnd(index, "p1", s1))
        assertNull(PagesPanelRules.dropAtEnd(index, "p3", s1))
    }

    // ---- the drag itself: the panel is x 300..540, rows 40 high from y 100; the sidebar is left of it

    private class Drops {
        val rows = mutableListOf<Triple<String, String, Boolean>>()
        val ends = mutableListOf<String>()
        var taps = 0
    }

    private fun panel(tree: TreeDragState? = null): Pair<ListDragState, Drops> {
        val seen = Drops()
        val drag = ListDragState(slopPx = 4f)
        drag.registerArea(Rect(300f, 100f, 540f, 600f))
        listOf("p1", "p2", "p3").forEachIndexed { i, id -> drag.register(id, Rect(308f, 100f + i * 40f, 532f, 140f + i * 40f)) }
        drag.tree = tree
        drag.onDrop = { id, target, after -> seen.rows += Triple(id, target, after) }
        drag.onDropEnd = { id -> seen.ends += id }
        return drag to seen
    }

    @Test fun `letting go on the halves of another row drops before or after it`() {
        val (drag, seen) = panel()
        drag.start("p1", Offset(10f, 20f))
        drag.move(Offset(0f, 90f)) // y 210: the lower half of p3
        assertEquals(DropHit(NodeKind.Page, "p3", DropZone.After), drag.hit)
        drag.end { seen.taps++ }
        assertEquals(listOf(Triple("p1", "p3", true)), seen.rows)
        assertNull(drag.dragging)
        assertNull(drag.hit)

        drag.start("p3", Offset(10f, 20f))
        drag.move(Offset(0f, -50f)) // y 150: the upper half of p2
        assertEquals(DropHit(NodeKind.Page, "p2", DropZone.Before), drag.hit)
        drag.end { seen.taps++ }
        assertEquals(Triple("p3", "p2", false), seen.rows.last())
        assertEquals(0, seen.taps)
    }

    @Test fun `a long press that does not move opens the menu`() {
        val (drag, seen) = panel()
        drag.start("p2", Offset(10f, 20f))
        drag.end { seen.taps++ }
        assertEquals(1, seen.taps)
        assertTrue(seen.rows.isEmpty())
        assertTrue(seen.ends.isEmpty())
    }

    @Test fun `let go on its own row, nothing moves`() {
        val (drag, seen) = panel()
        drag.start("p2", Offset(10f, 5f))
        drag.move(Offset(0f, 20f))
        assertNull(drag.hit)
        drag.end { seen.taps++ }
        assertEquals(0, seen.taps)
        assertTrue(seen.rows.isEmpty())
        assertTrue(seen.ends.isEmpty())
    }

    @Test fun `let go below the last row, the page goes to the end`() {
        val (drag, seen) = panel()
        drag.start("p1", Offset(10f, 20f))
        drag.move(Offset(0f, 300f))
        drag.end { seen.taps++ }
        assertEquals(listOf("p1"), seen.ends)
        assertTrue(seen.rows.isEmpty())
    }

    @Test fun `right of the panel nothing takes the page`() {
        val (drag, seen) = panel()
        drag.start("p1", Offset(10f, 20f))
        drag.move(Offset(400f, 40f))
        assertNull(drag.hit)
        drag.end { seen.taps++ }
        assertTrue(seen.rows.isEmpty())
        assertTrue(seen.ends.isEmpty())
        assertEquals(0, seen.taps)
    }

    @Test fun `a row that leaves while it is dragged ends the drag`() {
        val (drag, _) = panel()
        drag.start("p1", Offset(10f, 20f))
        drag.forget("p1")
        assertNull(drag.dragging)
    }

    // ---- several picked pages, and a page let go on a favourite row

    @Test fun `a drag of one of several picked pages carries them all`() {
        val (drag, seen) = panel()
        val badge = com.notivelo.app.ui.pages.DragBadgeState()
        drag.carried = { com.notivelo.app.ui.pages.PagesDrop.carried(index, listOf("p2", "p1"), it) }
        drag.badge = badge
        drag.start("p1", Offset(10f, 20f)) // at 318, 120
        assertTrue(drag.carries("p1"))
        assertTrue(drag.carries("p2"))
        assertFalse(drag.carries("p3"))
        assertEquals(0, badge.count)
        // Over p2, one of the carried pages: no place to drop.
        drag.move(Offset(0f, 40f))
        assertNull(drag.hit)
        assertEquals(2, badge.count)
        drag.move(Offset(0f, 50f)) // y 210: the lower half of p3
        assertEquals(DropHit(NodeKind.Page, "p3", DropZone.After), drag.hit)
        drag.end { seen.taps++ }
        assertEquals(listOf(Triple("p1", "p3", true)), seen.rows)
        assertEquals(0, badge.count)
        // The move it makes: both after p3, in list order; below the last row the same, at the end.
        assertEquals(com.notivelo.app.ui.pages.PagesDrop.Move(listOf("p1", "p2"), "s1", 1), PagesPanelRules.dropSeveral(index, listOf("p1", "p2"), "p3", true))
        assertEquals(com.notivelo.app.ui.pages.PagesDrop.Move(listOf("p1", "p2"), "s1", null), PagesPanelRules.dropSeveralAtEnd(index, listOf("p1", "p2"), s1))
    }

    @Test fun `several pages carried over a section of the sidebar all move there`() {
        val moves = mutableListOf<TreeMove>()
        val several = mutableListOf<com.notivelo.app.ui.pages.PagesDrop.Move>()
        val tree = sidebar(moves, mutableListOf())
        tree.onMovePages = { several += it }
        val (drag, seen) = panel(tree)
        drag.carried = { com.notivelo.app.ui.pages.PagesDrop.carried(index, listOf("p3", "p1"), it) }
        drag.start("p1", Offset(10f, 20f))
        drag.move(Offset(-150f, 140f)) // at 168, 260: s2
        drag.end { seen.taps++ }
        assertEquals(listOf(com.notivelo.app.ui.pages.PagesDrop.Move(listOf("p1", "p3"), "s2", null)), several)
        assertTrue(moves.isEmpty())
    }

    /** The sidebar with two favourite rows (p4, p2) between the Favourites heading and the sections. */
    private fun favourites(tree: TreeDragState, at: MutableList<Pair<String, String>>): ListDragState {
        val rows = ListDragState()
        rows.register("p4", Rect(60f, 130f, 300f, 160f))
        rows.register("p2", Rect(60f, 160f, 300f, 190f))
        tree.favouriteRows = rows
        tree.onFavouriteAt = { id, target -> at += id to target }
        return rows
    }

    @Test fun `a page of the tree let go on a favourite row is pinned before it`() {
        val moves = mutableListOf<TreeMove>()
        val pinned = mutableListOf<String>()
        val at = mutableListOf<Pair<String, String>>()
        val tree = sidebar(moves, pinned)
        val rows = favourites(tree, at)
        tree.register(NodeKind.Page, "p1", Rect(60f, 280f, 300f, 320f))
        tree.start(NodeKind.Page, "p1", 20f, 50f) // at 110, 300
        tree.move(-125f) // y 175: the favourite p2
        assertEquals("p2", rows.guest)
        assertNull(tree.hit)
        assertFalse(tree.overFavourites)
        tree.end { }
        assertEquals(listOf("p1" to "p2"), at)
        assertTrue(pinned.isEmpty())
        assertTrue(moves.isEmpty())
        assertNull(rows.guest)
        // Back over a section the row is no longer lit.
        tree.start(NodeKind.Page, "p1", 20f, 50f)
        tree.move(-125f)
        tree.move(45f) // y 220: s1
        assertNull(rows.guest)
        tree.cancel()
    }

    @Test fun `a page of the panel let go on a favourite row is pinned before it`() {
        val at = mutableListOf<Pair<String, String>>()
        val pinned = mutableListOf<String>()
        val tree = sidebar(mutableListOf(), pinned)
        val rows = favourites(tree, at)
        val (drag, seen) = panel(tree)
        drag.start("p1", Offset(10f, 20f)) // at 318, 120
        drag.move(Offset(-150f, 25f)) // at 168, 145: the favourite p4
        assertEquals("p4", rows.guest)
        assertNull(tree.hit)
        drag.end { seen.taps++ }
        assertEquals(listOf("p1" to "p4"), at)
        assertTrue(pinned.isEmpty())
        assertNull(rows.guest)
    }

    @Test fun `pinned before the row it was let go on`() {
        // What the drop does: pinned (at the end), then moved before the target.
        assertEquals(listOf("a", "x", "b"), Favourites.move(Favourites.toggle(listOf("a", "b"), "x"), "x", "b", after = false))
    }

    private fun sidebar(moves: MutableList<TreeMove>, pinned: MutableList<String>): TreeDragState {
        val tree = TreeDragState()
        tree.index = index
        tree.onMove = { moves += it }
        tree.onFavourite = { pinned += it }
        tree.registerFavourites(Rect(60f, 100f, 300f, 130f))
        tree.register(NodeKind.Section, "s1", Rect(60f, 200f, 300f, 240f))
        tree.register(NodeKind.Section, "s2", Rect(60f, 240f, 300f, 280f))
        return tree
    }

    @Test fun `carried over a section of the sidebar, the page moves to its end`() {
        val moves = mutableListOf<TreeMove>()
        val pinned = mutableListOf<String>()
        val tree = sidebar(moves, pinned)
        val (drag, seen) = panel(tree)
        drag.start("p1", Offset(10f, 20f)) // at 318, 120
        assertTrue(tree.guestPage)
        drag.move(Offset(-150f, 140f)) // at 168, 260: s2
        assertNull(drag.hit)
        assertEquals(DropHit(NodeKind.Section, "s2", DropZone.Into), tree.hit)
        drag.end { seen.taps++ }
        assertEquals(listOf<TreeMove>(TreeMove.Page("p1", "s2", null)), moves)
        assertTrue(pinned.isEmpty())
        assertTrue(seen.rows.isEmpty())
        assertFalse(tree.guestPage)
        assertNull(tree.hit)
    }

    @Test fun `carried over the Favourites heading, the page is pinned`() {
        val moves = mutableListOf<TreeMove>()
        val pinned = mutableListOf<String>()
        val tree = sidebar(moves, pinned)
        val (drag, seen) = panel(tree)
        drag.start("p2", Offset(10f, 20f)) // at 318, 160
        drag.move(Offset(-150f, -50f)) // at 168, 110: the heading
        assertTrue(tree.overFavourites)
        assertNull(tree.hit)
        drag.end { seen.taps++ }
        assertEquals(listOf("p2"), pinned)
        assertTrue(moves.isEmpty())
        assertFalse(tree.overFavourites)
    }

    @Test fun `back over the panel, or left of the sidebar's rows, the sidebar lets go`() {
        val moves = mutableListOf<TreeMove>()
        val pinned = mutableListOf<String>()
        val tree = sidebar(moves, pinned)
        val (drag, seen) = panel(tree)
        drag.start("p1", Offset(10f, 20f))
        drag.move(Offset(-150f, 140f))
        assertEquals("s2", tree.hit?.id)
        drag.move(Offset(-140f, 0f)) // at 28, 260: the rail, left of every row
        assertNull(tree.hit)
        drag.move(Offset(140f, 0f))
        assertEquals("s2", tree.hit?.id)
        drag.move(Offset(150f, -110f)) // at 318, 150: over the panel again, the upper half of p2
        assertNull(tree.hit)
        assertEquals(DropHit(NodeKind.Page, "p2", DropZone.Before), drag.hit)
        drag.cancel()
        assertFalse(tree.guestPage)
        assertTrue(moves.isEmpty())
        assertTrue(seen.rows.isEmpty())
    }

    @Test fun `a favourites list without a panel reorders in place`() {
        val seen = mutableListOf<Triple<String, String, Boolean>>()
        val drag = ListDragState(slopPx = 4f)
        listOf("a", "b").forEachIndexed { i, id -> drag.register(id, Rect(8f, i * 40f, 248f, 40f + i * 40f)) }
        drag.onDrop = { id, target, after -> seen += Triple(id, target, after) }
        drag.start("b", Offset(10f, 20f))
        drag.move(Offset(0f, -50f)) // y 10: the upper half of a
        drag.end {}
        assertEquals(listOf(Triple("b", "a", false)), seen)
    }

    @Test fun `a favourite carried beside the sidebar marks no row and is not moved`() {
        val seen = mutableListOf<Triple<String, String, Boolean>>()
        val drag = ListDragState(slopPx = 4f)
        drag.registerArea(Rect(0f, 0f, 256f, 80f))
        listOf("a", "b").forEachIndexed { i, id -> drag.register(id, Rect(8f, i * 40f, 248f, 40f + i * 40f)) }
        drag.onDrop = { id, target, after -> seen += Triple(id, target, after) }
        drag.start("b", Offset(10f, 20f)) // at 18, 60
        drag.move(Offset(0f, -50f))
        assertEquals(DropHit(NodeKind.Page, "a", DropZone.Before), drag.hit)
        drag.move(Offset(300f, 0f)) // at 318, 10: over the page
        assertNull(drag.hit)
        drag.move(Offset(-300f, 0f))
        assertEquals(DropHit(NodeKind.Page, "a", DropZone.Before), drag.hit)
        drag.move(Offset(300f, 0f))
        drag.end {}
        assertTrue(seen.isEmpty())
        assertNull(drag.dragging)

        drag.start("b", Offset(10f, 20f))
        drag.move(Offset(-30f, -50f)) // at -12, 10: left of the sidebar
        assertNull(drag.hit)
        drag.end {}
        assertTrue(seen.isEmpty())
    }

    @Test fun `a page let go while the sidebar's own drag runs is not left held`() {
        val moves = mutableListOf<TreeMove>()
        val pinned = mutableListOf<String>()
        val tree = sidebar(moves, pinned)
        val (drag, seen) = panel(tree)
        drag.start("p1", Offset(10f, 20f))
        assertTrue(tree.guestPage)
        drag.move(Offset(-150f, 140f)) // over the sidebar
        // A second finger starts a drag of the sidebar's own.
        tree.start(NodeKind.Section, "s1", 20f, 10f)
        drag.end { seen.taps++ }
        assertFalse(tree.guestPage)
        assertTrue(moves.isEmpty())
        assertTrue(pinned.isEmpty())
        assertEquals(NodeKind.Section to "s1", tree.dragging)
    }
}
