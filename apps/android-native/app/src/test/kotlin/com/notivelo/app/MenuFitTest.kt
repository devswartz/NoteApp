package com.notivelo.app

import com.notivelo.app.ui.pages.MenuFit
import org.junit.Assert.assertEquals
import org.junit.Test

/** How tall a row menu's card may be in the room its dialog has (past that its rows scroll). */
class MenuFitTest {
    @Test fun `a phone sheet leaves a strip above it`() {
        assertEquals(336f, MenuFit.maxHeight(360f, phone = true), 0f)
    }

    @Test fun `a tablet card leaves a margin above and below`() {
        assertEquals(568f, MenuFit.maxHeight(600f, phone = false), 0f)
    }

    @Test fun `no room is never a negative height`() {
        assertEquals(0f, MenuFit.maxHeight(10f, phone = true), 0f)
        assertEquals(0f, MenuFit.maxHeight(10f, phone = false), 0f)
    }
}
