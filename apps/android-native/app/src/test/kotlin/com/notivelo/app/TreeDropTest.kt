package com.notivelo.app

import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.pages.DropZone
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.TreeDrop
import com.notivelo.app.ui.pages.TreeMove
import com.notivelo.core.Tree
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import com.notivelo.app.ui.pages.TreeDragState
import androidx.compose.ui.geometry.Rect
import org.junit.Assert.assertTrue

/** Drag to reorder in the tree (row 83): the zone under the finger and the move a drop makes. */
class TreeDropTest {
    // nb: s1 (p1, p2, p3), s2 (p4), s3 under s1 (empty), s4 under s3, s5 (empty)
    private val index = TreeIndex(
        Tree(
            notebooks = listOf(notebook("nb")),
            sections = listOf(
                section("s1", "nb", position = 0.0), section("s2", "nb", position = 1.0), section("s5", "nb", position = 2.0),
                section("s3", "nb", position = 0.0, parent = "s1"), section("s4", "nb", position = 0.0, parent = "s3"),
            ),
            pages = listOf(page("p1", "s1", position = 0.0), page("p2", "s1", position = 1.0), page("p3", "s1", position = 2.0), page("p4", "s2")),
        ),
    )

    private fun dropPage(drag: String, target: String, zone: DropZone, targetKind: NodeKind = NodeKind.Page) = TreeDrop.resolve(index, NodeKind.Page, drag, targetKind, target, zone)
    private fun dropSection(drag: String, target: String, zone: DropZone, targetKind: NodeKind = NodeKind.Section) = TreeDrop.resolve(index, NodeKind.Section, drag, targetKind, target, zone)

    @Test fun `zones are bands of the row`() {
        assertEquals(DropZone.Before, TreeDrop.zone(NodeKind.Section, 1f, 0f, 40f))
        assertEquals(DropZone.Into, TreeDrop.zone(NodeKind.Section, 20f, 0f, 40f))
        assertEquals(DropZone.After, TreeDrop.zone(NodeKind.Section, 35f, 0f, 40f))
        // the web's bands: 0.3 and 0.7 of the row
        assertEquals(DropZone.Before, TreeDrop.zone(NodeKind.Section, 11f, 0f, 40f))
        assertEquals(DropZone.Into, TreeDrop.zone(NodeKind.Section, 13f, 0f, 40f))
        assertEquals(DropZone.Into, TreeDrop.zone(NodeKind.Section, 27f, 0f, 40f))
        assertEquals(DropZone.After, TreeDrop.zone(NodeKind.Section, 29f, 0f, 40f))
        assertEquals(DropZone.Before, TreeDrop.zone(NodeKind.Page, 10f, 0f, 40f))
        assertEquals(DropZone.After, TreeDrop.zone(NodeKind.Page, 30f, 0f, 40f))
    }

    @Test fun `a page goes before or after another in its section, counted without itself`() {
        assertEquals(TreeMove.Page("p3", "s1", 0), dropPage("p3", "p1", DropZone.Before))
        assertEquals(TreeMove.Page("p1", "s1", 2), dropPage("p1", "p3", DropZone.After))
        assertEquals(TreeMove.Page("p1", "s1", 1), dropPage("p1", "p3", DropZone.Before))
        assertEquals(TreeMove.Page("p1", "s2", 1), dropPage("p1", "p4", DropZone.After))
        assertEquals(TreeMove.Page("p1", "s2", 0), dropPage("p1", "p4", DropZone.Before))
    }

    @Test fun `a drop that changes nothing is no move`() {
        assertNull(dropPage("p2", "p3", DropZone.Before))
        assertNull(dropPage("p2", "p1", DropZone.After))
        assertNull(dropPage("p1", "p1", DropZone.After))
        assertNull(dropPage("p3", "s1", DropZone.Into, NodeKind.Section))
    }

    @Test fun `a page dropped on a section goes to its end`() {
        assertEquals(TreeMove.Page("p4", "s1", null), dropPage("p4", "s1", DropZone.Into, NodeKind.Section))
        assertEquals(TreeMove.Page("p1", "s5", null), dropPage("p1", "s5", DropZone.Before, NodeKind.Section))
    }

    @Test fun `a section goes before or after a sibling, at its level`() {
        assertEquals(TreeMove.Section("s5", "nb", null, 0), dropSection("s5", "s1", DropZone.Before))
        assertEquals(TreeMove.Section("s1", "nb", null, 2), dropSection("s1", "s5", DropZone.After))
        assertNull(dropSection("s2", "s5", DropZone.Before))
        assertEquals(TreeMove.Section("s5", "nb", "s1", 0), dropSection("s5", "s3", DropZone.Before))
    }

    @Test fun `a section dropped on a section goes inside it, last`() {
        assertEquals(TreeMove.Section("s5", "nb", "s2", null), dropSection("s5", "s2", DropZone.Into))
        assertNull(dropSection("s3", "s1", DropZone.Into))
    }

    @Test fun `a page row does not take a section`() {
        assertNull(dropSection("s5", "p4", DropZone.Before, NodeKind.Page))
        assertNull(dropSection("s5", "p4", DropZone.After, NodeKind.Page))
        assertNull(dropSection("s5", "p4", DropZone.Into, NodeKind.Page))
    }

    @Test fun `moves the server would refuse are not made`() {
        assertNull(dropSection("s1", "s1", DropZone.Into))
        assertNull(dropSection("s1", "s3", DropZone.Into))
        assertNull(dropSection("s1", "s4", DropZone.Before))
        // s4 is on the third level: nothing may go under it, and s1 (height 2) may not go under s2.
        assertNull(dropSection("s5", "s4", DropZone.Into))
        assertNull(dropSection("s1", "s2", DropZone.Into))
    }

    @Test fun `the highlight is cleared when the dragged row leaves the tree`() {
        val drag = TreeDragState()
        drag.register(NodeKind.Page, "p1", Rect(0f, 0f, 100f, 20f))
        drag.register(NodeKind.Page, "p2", Rect(0f, 20f, 100f, 40f))
        drag.start(NodeKind.Page, "p1", 10f)
        drag.move(25f)
        assertTrue("over p2", drag.hit?.id == "p2")
        drag.forget(NodeKind.Page, "p1")
        assertNull(drag.dragging)
        assertNull(drag.hit)
    }

    @Test fun `a drag that leaves the tree sideways marks no row and moves nothing`() {
        val drag = TreeDragState()
        var moves = 0
        drag.index = index
        drag.onMove = { moves++ }
        drag.register(NodeKind.Page, "p1", Rect(0f, 0f, 100f, 20f))
        drag.register(NodeKind.Page, "p2", Rect(16f, 20f, 100f, 40f))
        drag.start(NodeKind.Page, "p1", 10f, 50f)
        drag.move(25f)
        assertTrue("over p2", drag.hit?.id == "p2")
        // In an indented row's indent: still in the tree.
        drag.move(0f, -45f)
        assertTrue("the indent of p2", drag.hit?.id == "p2")
        // Onto the page, right of the tree.
        drag.move(0f, 200f)
        assertNull(drag.hit)
        assertTrue("the drag goes on", drag.dragging != null)
        // Back over the tree: the row is marked again.
        drag.move(0f, -150f)
        assertTrue(drag.hit?.id == "p2")
        drag.move(0f, 150f)
        drag.end { }
        assertNull(drag.dragging)
        assertEquals(0, moves)
    }

    @Test fun `a gap or an ended drag leaves no highlight`() {
        val drag = TreeDragState()
        drag.register(NodeKind.Page, "p1", Rect(0f, 0f, 100f, 20f))
        drag.register(NodeKind.Page, "p2", Rect(0f, 40f, 100f, 60f))
        drag.start(NodeKind.Page, "p1", 10f)
        drag.move(25f)
        assertNull("the gap between rows", drag.hit)
        drag.move(20f)
        assertTrue(drag.hit != null)
        drag.end { }
        assertNull(drag.hit)
        assertNull(drag.dragging)
    }
}
