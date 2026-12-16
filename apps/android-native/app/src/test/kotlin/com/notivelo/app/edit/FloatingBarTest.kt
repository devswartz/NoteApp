package com.notivelo.app.edit

import com.notivelo.core.ViewActive
import com.notivelo.core.ViewMark
import com.notivelo.core.ViewMarkKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FloatingBarTest {
    private fun active(
        marks: List<ViewMark> = emptyList(), block: String = "paragraph", level: Int = 0, inQuote: Boolean = false,
    ) = ViewActive(marks, block, level.toUByte(), null, inQuote, false)

    private fun ids(rows: List<List<BarItem>>) = rows.map { r -> r.map { it.id } }

    @Test fun phoneWidthWrapsTheHighlightOntoASecondRow() {
        // iphone/edit-selection.png: Highlight, then Task and Comment, on the second row of a 390 dp screen.
        val rows = FloatingBar.rows(390f - 16f)
        assertEquals(
            listOf(
                listOf("h1", "h2", "h3", "quote", "|", "bold", "italic", "underline", "strike", "code", "link", "color"),
                listOf("highlight", "|", "task", "comment"),
            ),
            ids(rows),
        )
        val (w, h) = FloatingBar.size(rows, 374f)
        assertEquals(374f, w, 0.01f)
        assertEquals(67f, h, 0.01f)
    }

    @Test fun aWideScreenKeepsOneRowAndNoSeparatorHangs() {
        val rows = FloatingBar.rows(600f)
        assertEquals(1, rows.size)
        assertEquals("comment", rows[0].last().id)
        assertFalse(rows[0].first().separator)
        assertEquals(36f, FloatingBar.size(rows, 600f).second, 0.01f)
        // A width that breaks right after a separator drops it from the end of the row.
        for (w in 150..400) for (r in FloatingBar.rows(w.toFloat())) {
            assertFalse("separator at the end of a row at $w", r.last().separator)
            assertFalse("separator at the start of a row at $w", r.first().separator)
        }
    }

    @Test fun activeButtonsFollowTheMarksAndTheBlock() {
        val a = active(listOf(ViewMark(ViewMarkKind.BOLD, null), ViewMark(ViewMarkKind.TEXT_COLOR, "red")), "heading", 2, inQuote = true)
        assertTrue(FloatingBar.isActive("bold", a))
        assertTrue(FloatingBar.isActive("color", a))
        assertTrue(FloatingBar.isActive("h2", a))
        assertTrue(FloatingBar.isActive("quote", a))
        assertFalse(FloatingBar.isActive("h1", a))
        assertFalse(FloatingBar.isActive("italic", a))
        assertFalse(FloatingBar.isActive("task", a))
        assertEquals("red", FloatingBar.markValue(a, ViewMarkKind.TEXT_COLOR))
        assertNull(FloatingBar.markValue(a, ViewMarkKind.HIGHLIGHT))
        assertFalse(FloatingBar.isActive("h1", active(block = "paragraph", level = 1)))
    }

    @Test fun buttonsMapToEngineCommands() {
        assertEquals("toggleHeading" to """{"level":3}""", FloatingBar.command("h3"))
        assertEquals("toggleQuote" to "{}", FloatingBar.command("quote"))
        assertEquals("toggleMark" to """{"mark":"strike"}""", FloatingBar.command("strike"))
        assertEquals("convertToTask" to "{}", FloatingBar.command("task"))
        assertNull(FloatingBar.command("link"))
        assertNull(FloatingBar.command("color"))
        assertEquals("setColor" to """{"color":"red"}""", FloatingBar.colorCommand(false, "red"))
        assertEquals("unsetColor" to "{}", FloatingBar.colorCommand(false, null))
        assertEquals("setHighlight" to """{"color":"yellow"}""", FloatingBar.colorCommand(true, "yellow"))
        assertEquals("unsetHighlight" to "{}", FloatingBar.colorCommand(true, null))
    }

    @Test fun aTapRunsTheButtonsCommandOnTheEngine() {
        val e = FakeTextEngine("Box c", 0, 5)
        for (id in listOf("bold", "h1", "task")) FloatingBar.command(id)?.let { (n, a) -> e.command(n, a) }
        FloatingBar.colorCommand(true, "green").let { (n, a) -> e.command(n, a) }
        assertEquals(
            listOf(
                """command:toggleMark:{"mark":"bold"}""", """command:toggleHeading:{"level":1}""", "command:convertToTask:{}",
                """command:setHighlight:{"color":"green"}""",
            ),
            e.calls,
        )
    }

    @Test fun theBarSitsAboveTheSelectionCentredAndKeptOnScreen() {
        val p = FloatingBar.place(300f, 500f, 400f, 530f, 200f, 70f, 0f, 100f, 1000f, 150f, 8f, 8f, 28f)
        assertFalse(p.below)
        assertEquals(250, p.x)
        assertEquals(500 - 8 - 70, p.y)
        // Near the right edge it is pushed in; near the left too (the view starts 16 px in).
        assertEquals(1000 - 8 - 200 - 16, FloatingBar.place(950f, 500f, 990f, 530f, 200f, 70f, 16f, 100f, 1000f, 150f, 8f, 8f, 28f).x)
        assertEquals(8 - 16, FloatingBar.place(0f, 500f, 20f, 530f, 200f, 70f, 16f, 100f, 1000f, 150f, 8f, 8f, 28f).x)
    }

    @Test fun nearTheTopTheBarFlipsBelowTheSelection() {
        // View top 100, selection top 20: the bar would start at 100 + 20 - 78 = 42, above the limit 150.
        val p = FloatingBar.place(300f, 20f, 400f, 50f, 200f, 70f, 0f, 100f, 1000f, 150f, 8f, 8f, 28f)
        assertTrue(p.below)
        assertEquals(50 + 28, p.y)
    }
}
