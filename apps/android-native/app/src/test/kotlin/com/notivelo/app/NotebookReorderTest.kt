package com.notivelo.app

import androidx.compose.ui.geometry.Rect
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.ui.NotebookDragState
import com.notivelo.app.ui.NotebookDropHit
import com.notivelo.app.ui.NotebookReorder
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

/** Records the notebook reorder the app asks for. */
class ReorderBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val moves = mutableListOf<String>()

    override fun moveNotebook(notebookId: String, index: Int?) {
        moves += "$notebookId:$index"
    }
}

/** Drag a notebook to reorder it in the notebook dropdown (parity gap #38). */
@OptIn(ExperimentalCoroutinesApi::class)
class NotebookReorderTest {
    private val order = listOf("a", "b", "c")
    private val dispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    @Test fun `the top half of a row drops before it, the bottom half after`() {
        assertEquals(false, NotebookReorder.after(10f, 0f, 40f))
        assertEquals(true, NotebookReorder.after(20f, 0f, 40f))
        assertEquals(true, NotebookReorder.after(139f, 100f, 140f))
        assertEquals(false, NotebookReorder.after(101f, 100f, 140f))
    }

    @Test fun `the index counts the other notebooks, without the dragged one`() {
        assertEquals(0, NotebookReorder.index(order, "c", "a", after = false))
        assertEquals(1, NotebookReorder.index(order, "c", "a", after = true))
        assertEquals(2, NotebookReorder.index(order, "a", "c", after = true))
        assertEquals(1, NotebookReorder.index(order, "a", "c", after = false))
        assertEquals(1, NotebookReorder.index(order, "a", "b", after = true))
    }

    @Test fun `a drop that changes nothing is no move`() {
        assertNull(NotebookReorder.index(order, "b", "b", after = true))
        assertNull(NotebookReorder.index(order, "b", "a", after = true))
        assertNull(NotebookReorder.index(order, "b", "c", after = false))
        assertNull(NotebookReorder.index(order, "a", "b", after = false))
        assertNull(NotebookReorder.index(order, "x", "a", after = false))
        assertNull(NotebookReorder.index(order, "a", "x", after = false))
    }

    private fun dragState(placed: MutableList<String>) = NotebookDragState(slopPx = 4f).apply {
        order = this@NotebookReorderTest.order
        onPlace = { id, at -> placed += "$id:$at" }
        register("a", Rect(0f, 0f, 200f, 40f))
        register("b", Rect(0f, 40f, 200f, 80f))
        register("c", Rect(0f, 80f, 200f, 120f))
    }

    @Test fun `dragging a row onto another shows the line and places it on release`() {
        val placed = mutableListOf<String>()
        val drag = dragState(placed)
        drag.start("a", 20f)
        assertEquals("a", drag.dragging)
        assertNull(drag.hit)
        drag.move(90f)
        assertEquals(NotebookDropHit("c", after = true), drag.hit)
        drag.end()
        assertEquals(listOf("a:2"), placed)
        assertNull(drag.dragging)
        assertNull(drag.hit)
    }

    @Test fun `the top half of the row under the finger drops before it`() {
        val placed = mutableListOf<String>()
        val drag = dragState(placed)
        drag.start("c", 20f)
        drag.move(-95f)
        assertEquals(NotebookDropHit("a", after = false), drag.hit)
        drag.end()
        assertEquals(listOf("c:0"), placed)
    }

    @Test fun `a press that never moves, a drop back in place and a cancelled drag move nothing`() {
        val placed = mutableListOf<String>()
        val drag = dragState(placed)
        drag.start("a", 20f)
        drag.end()
        drag.start("a", 20f)
        drag.move(25f)
        assertEquals(NotebookDropHit("b", after = false), drag.hit)
        drag.end()
        drag.start("a", 20f)
        drag.move(90f)
        drag.cancel()
        drag.end()
        assertTrue(placed.isEmpty())
    }

    @Test fun `carried beside the dropdown, no line stays and letting go moves nothing`() {
        val placed = mutableListOf<String>()
        val drag = dragState(placed)
        drag.start("a", 20f, 50f)
        drag.move(90f)
        assertEquals(NotebookDropHit("c", after = true), drag.hit)
        // Right of every row.
        drag.move(0f, 200f)
        assertNull(drag.hit)
        assertEquals("a", drag.dragging)
        // Back over the rows: the line is back.
        drag.move(0f, -200f)
        assertEquals(NotebookDropHit("c", after = true), drag.hit)
        // Left of every row, and let go there.
        drag.move(0f, -60f)
        assertNull(drag.hit)
        drag.end()
        assertTrue(placed.isEmpty())
        assertNull(drag.dragging)
    }

    @Test fun `a dragged row that leaves the menu ends the drag`() {
        val placed = mutableListOf<String>()
        val drag = dragState(placed)
        drag.start("a", 20f)
        drag.move(90f)
        drag.forget("a")
        assertNull(drag.dragging)
        assertNull(drag.hit)
        drag.end()
        assertTrue(placed.isEmpty())
    }

    @Test fun `placing a notebook asks the server for its new index`() {
        val backend = ReorderBackend()
        backend.base.trees = mapOf(
            "w1" to Tree(
                notebooks = listOf(notebook("n1", position = 0.0), notebook("n2", position = 1.0), notebook("n3", position = 2.0)),
                sections = listOf(section("s1", "n1"), section("s2", "n2"), section("s3", "n3")),
                pages = emptyList(),
            ),
        )
        val m = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        m.pages.placeNotebook("n3", 0)
        assertEquals(listOf("n3:0"), backend.moves)
    }
}
