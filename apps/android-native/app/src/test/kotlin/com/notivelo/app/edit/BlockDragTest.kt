package com.notivelo.app.edit

import android.view.KeyEvent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import com.notivelo.core.ClipboardData
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BlockDragTest {
    @Test fun dropHitsTheEditedBoxFirstThenTheSmallest() {
        val boxes = mapOf(
            "a" to Rect(0f, 0f, 400f, 400f),
            "b" to Rect(100f, 100f, 200f, 200f),
            "c" to Rect(500f, 0f, 600f, 100f),
        )
        assertEquals("a", BlockDrag.hit(boxes, Offset(150f, 150f), "a"))
        assertEquals("b", BlockDrag.hit(boxes, Offset(150f, 150f), "c"))
        assertEquals("c", BlockDrag.hit(boxes, Offset(550f, 50f), "a"))
        assertNull(BlockDrag.hit(boxes, Offset(450f, 450f), "a"))
    }

    @Test fun dropSideIsByTheBlocksMiddle() {
        assertFalse(BlockDrag.after(0f, 40f, 19f))
        assertTrue(BlockDrag.after(0f, 40f, 21f))
    }

    @Test fun dropLineIsTheRowUnderTheFingerOrTheLast() {
        val rows = listOf(Triple(0f, 20f, 0), Triple(20f, 40f, 6), Triple(60f, 20f, 12))
        assertEquals(0, BlockDrag.lineAt(rows, -5f))
        assertEquals(6, BlockDrag.lineAt(rows, 30f))
        assertEquals(12, BlockDrag.lineAt(rows, 500f))
        assertNull(BlockDrag.lineAt(emptyList(), 3f))
    }

    @Test fun pickKeys() {
        assertEquals(PickOp.Copy, LinePicks.keyOp(KeyEvent.KEYCODE_C, true, false, false))
        assertEquals(PickOp.Cut, LinePicks.keyOp(KeyEvent.KEYCODE_X, true, false, false))
        assertEquals(PickOp.Delete, LinePicks.keyOp(KeyEvent.KEYCODE_DEL, false, false, false))
        assertEquals(PickOp.Delete, LinePicks.keyOp(KeyEvent.KEYCODE_FORWARD_DEL, false, false, false))
        assertEquals(PickOp.Indent, LinePicks.keyOp(KeyEvent.KEYCODE_TAB, false, false, false))
        assertEquals(PickOp.Outdent, LinePicks.keyOp(KeyEvent.KEYCODE_TAB, false, false, true))
        assertEquals(PickOp.Up, LinePicks.keyOp(KeyEvent.KEYCODE_DPAD_UP, false, true, true))
        assertEquals(PickOp.Down, LinePicks.keyOp(KeyEvent.KEYCODE_DPAD_DOWN, false, true, true))
        assertEquals(PickOp.Clear, LinePicks.keyOp(KeyEvent.KEYCODE_ESCAPE, false, false, false))
        // Typing, plain arrows, Alt+arrow and Ctrl+V go on as usual.
        assertNull(LinePicks.keyOp(KeyEvent.KEYCODE_A, false, false, false))
        assertNull(LinePicks.keyOp(KeyEvent.KEYCODE_DPAD_UP, false, false, false))
        assertNull(LinePicks.keyOp(KeyEvent.KEYCODE_DPAD_UP, false, true, false))
        assertNull(LinePicks.keyOp(KeyEvent.KEYCODE_V, true, false, false))
        assertTrue(LinePicks.pickGesture(KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON))
        assertFalse(LinePicks.pickGesture(KeyEvent.META_SHIFT_ON))
    }

    @Test fun pickCopyGoesToTheClipboardOnlyWithText() {
        var copied: ClipboardData? = null
        val some = object : TextEngine by FakeTextEngine("") {
            override fun pickCopy() = ClipboardData("<p>a</p>", "a")
        }
        assertTrue(LinePicks.run(some, PickOp.Copy) { copied = it })
        assertEquals("a", copied?.text)
        copied = null
        assertFalse(LinePicks.run(FakeTextEngine(""), PickOp.Copy) { copied = it })
        assertNull(copied)
        assertTrue(LinePicks.run(FakeTextEngine(""), PickOp.Indent) { })
    }
}
