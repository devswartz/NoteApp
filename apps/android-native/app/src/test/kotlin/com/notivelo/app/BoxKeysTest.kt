package com.notivelo.app

import android.view.KeyEvent
import com.notivelo.app.ui.page.BoxKey
import com.notivelo.app.ui.page.BoxSelection
import com.notivelo.core.PageBox
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class BoxKeysTest {
    private fun k(code: Int, ctrl: Boolean = true, sel: Boolean = true, paste: Boolean = true) = BoxSelection.keyAction(code, ctrl, sel, paste)

    @Test fun ctrlKeysOnSelectedBoxes() {
        assertEquals(BoxKey.Cut, k(KeyEvent.KEYCODE_X))
        assertEquals(BoxKey.Copy, k(KeyEvent.KEYCODE_C))
        assertEquals(BoxKey.Duplicate, k(KeyEvent.KEYCODE_D))
        assertEquals(BoxKey.Paste, k(KeyEvent.KEYCODE_V))
        assertEquals(BoxKey.Delete, k(KeyEvent.KEYCODE_FORWARD_DEL, ctrl = false))
        assertEquals(BoxKey.Delete, k(KeyEvent.KEYCODE_DEL, ctrl = false))
        assertEquals(BoxKey.Clear, k(KeyEvent.KEYCODE_ESCAPE, ctrl = false))
    }

    @Test fun nothingSelectedOnlyPastes() {
        assertNull(k(KeyEvent.KEYCODE_C, sel = false))
        assertNull(k(KeyEvent.KEYCODE_DEL, ctrl = false, sel = false))
        assertEquals(BoxKey.Paste, k(KeyEvent.KEYCODE_V, sel = false))
        assertNull(k(KeyEvent.KEYCODE_V, paste = false))
    }

    @Test fun plainLettersAreLeftAlone() {
        assertNull(k(KeyEvent.KEYCODE_C, ctrl = false))
        assertNull(k(KeyEvent.KEYCODE_A))
    }

    @Test fun enterTabAndArrowsOnASelectedBox() {
        assertEquals(BoxKey.Edit, k(KeyEvent.KEYCODE_ENTER, ctrl = false))
        assertEquals(BoxKey.Next, k(KeyEvent.KEYCODE_TAB, ctrl = false))
        assertEquals(BoxKey.Previous, BoxSelection.keyAction(KeyEvent.KEYCODE_TAB, false, true, true, shift = true))
        assertEquals(BoxKey.NudgeLeft, k(KeyEvent.KEYCODE_DPAD_LEFT, ctrl = false))
        assertEquals(BoxKey.NudgeDown, k(KeyEvent.KEYCODE_DPAD_DOWN, ctrl = false))
        assertNull(k(KeyEvent.KEYCODE_ENTER, ctrl = false, sel = false))
        assertNull(k(KeyEvent.KEYCODE_DPAD_LEFT))
    }

    private fun box(id: String, x: Double, y: Double) = PageBox(id, x, y, 360.0, 1.0, false)

    @Test fun readingOrderAndTheBoxAfterADelete() {
        val boxes = listOf(box("c", 0.0, 300.0), box("b", 400.0, 0.0), box("a", 0.0, 0.0))
        assertEquals(listOf("a", "b", "c"), BoxSelection.readingOrder(boxes))
        assertEquals("b", BoxSelection.adjacent(boxes, "a", back = false))
        assertEquals("a", BoxSelection.adjacent(boxes, "b", back = true))
        assertNull(BoxSelection.adjacent(boxes, "c", back = false))
        assertEquals("c", BoxSelection.afterDelete(boxes, listOf("b")))
        assertEquals("b", BoxSelection.afterDelete(boxes, listOf("c")))
        assertNull(BoxSelection.afterDelete(boxes, listOf("a", "b", "c")))
    }

    @Test fun nudgesTenOneOrARuleLine() {
        val b = box("a", 100.0, 100.0)
        assertEquals(90.0 to 100.0, BoxSelection.nudged(b, BoxKey.NudgeLeft, fine = false, ruled = false))
        assertEquals(100.0 to 101.0, BoxSelection.nudged(b, BoxKey.NudgeDown, fine = true, ruled = false))
        assertEquals(100.0 to 112.0, BoxSelection.nudged(box("a", 100.0, 84.0), BoxKey.NudgeDown, fine = false, ruled = true))
        assertNull(BoxSelection.nudged(b, BoxKey.Copy, fine = false, ruled = false))
    }
}
