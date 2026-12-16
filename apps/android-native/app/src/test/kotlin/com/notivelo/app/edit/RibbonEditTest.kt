package com.notivelo.app.edit

import com.notivelo.core.ViewActive
import com.notivelo.core.ViewMark
import com.notivelo.core.ViewMarkKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class RibbonEditTest {
    private fun active(
        block: String = "paragraph", level: Int = 0, list: String? = null, inQuote: Boolean = false, inCode: Boolean = false,
        marks: List<ViewMark> = emptyList(),
    ) = ViewActive(marks, block, level.toUByte(), list, inQuote, inCode)

    @Test fun blockTypeLabelFollowsTheSelection() {
        assertEquals("Normal", RibbonEdit.blockLabel(null))
        assertEquals("Normal", RibbonEdit.blockLabel(active()))
        assertEquals("Heading 2", RibbonEdit.blockLabel(active("heading", 2)))
        assertEquals("Quote", RibbonEdit.blockLabel(active(inQuote = true)))
        assertEquals("Heading 1", RibbonEdit.blockLabel(active("heading", 1, inQuote = true)))
        assertEquals("Code", RibbonEdit.blockLabel(active("codeBlock", inCode = true)))
        // Heading levels past 3 are not in the menu: Normal.
        assertEquals("Normal", RibbonEdit.blockLabel(active("heading", 4)))
    }

    @Test fun blockPicksRunTheirCommandAndTheCurrentOneIsANoOp() {
        assertEquals("setHeading" to """{"level":1}""", RibbonEdit.blockCommand("h1", active()))
        assertEquals("setParagraph" to "{}", RibbonEdit.blockCommand("paragraph", active("heading", 3)))
        assertNull(RibbonEdit.blockCommand("h3", active("heading", 3)))
        assertNull(RibbonEdit.blockCommand("paragraph", active()))
        // Quote and Code toggle: picking them again takes them off.
        assertEquals("toggleQuote" to "{}", RibbonEdit.blockCommand("quote", active(inQuote = true)))
        assertEquals("toggleCodeBlock" to "{}", RibbonEdit.blockCommand("code", active("codeBlock", inCode = true)))
        assertNull(RibbonEdit.blockCommand("nope", active()))
    }

    @Test fun listAndMarkButtonsArePressedByTheSelection() {
        val a = active(list = "orderedList", marks = listOf(ViewMark(ViewMarkKind.ITALIC, null), ViewMark(ViewMarkKind.LINK, "https://x.y")))
        assertTrue(RibbonEdit.listPressed("ordered", a))
        assertFalse(RibbonEdit.listPressed("bullet", a))
        assertTrue(RibbonEdit.listPressed("checklist", active(list = "taskList")))
        assertTrue(RibbonEdit.markPressed("italic", a))
        assertTrue(RibbonEdit.markPressed("link", a))
        assertFalse(RibbonEdit.markPressed("bold", a))
        assertFalse(RibbonEdit.markPressed("bold", null))
        assertFalse(RibbonEdit.listPressed("bullet", null))
    }

    @Test fun commandsGoToTheEditedViewOnly() {
        // Nothing edited: the ribbon's commands do nothing.
        assertFalse(EditorFocus.editing)
        assertFalse(EditorFocus.run("toggleMark", """{"mark":"bold"}"""))
        assertFalse(EditorFocus.openLinkEditor())
        assertNull(EditorFocus.active)
    }
}
