package com.notivelo.app

import com.notivelo.app.ui.tablet.SidebarWidth
import org.junit.Assert.assertEquals
import org.junit.Test

/** The sidebar resizer's rules (the web's PanelResizer). */
class SidebarWidthTest {
    @Test fun `width stays between 180 and 420`() {
        assertEquals(180f, SidebarWidth.clamp(100f), 0f)
        assertEquals(420f, SidebarWidth.clamp(900f), 0f)
        assertEquals(250f, SidebarWidth.clamp(250f), 0f)
    }

    @Test fun `a stored width outside the range is the default`() {
        assertEquals(217f, SidebarWidth.restore(5f), 0f)
        assertEquals(217f, SidebarWidth.restore(Float.NaN), 0f)
        assertEquals(300f, SidebarWidth.restore(300f), 0f)
    }

    @Test fun `arrow keys step by 16`() {
        assertEquals(233f, SidebarWidth.clamp(SidebarWidth.DEFAULT + SidebarWidth.KEY_STEP), 0f)
        assertEquals(180f, SidebarWidth.clamp(190f - SidebarWidth.KEY_STEP), 0f)
    }
}
