package com.notivelo.app

import android.view.KeyEvent
import com.notivelo.app.ui.page.BoxKey
import com.notivelo.app.ui.page.BoxSelection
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
}
