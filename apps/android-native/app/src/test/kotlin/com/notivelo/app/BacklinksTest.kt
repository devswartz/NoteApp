package com.notivelo.app

import com.notivelo.app.ui.page.PageBacklinks
import com.notivelo.core.BacklinkInfo
import org.junit.Assert.assertEquals
import org.junit.Test

class BacklinksTest {
    @Test fun labelCountsPages() {
        assertEquals("Linked from 1 page", PageBacklinks.label(1))
        assertEquals("Linked from 3 pages", PageBacklinks.label(3))
    }

    @Test fun placeIsNotebookThenSection() {
        assertEquals("Notes › Work", PageBacklinks.place(BacklinkInfo("p", "T", null, "Work", "Notes", "")))
        assertEquals("Work", PageBacklinks.place(BacklinkInfo("p", "T", null, "Work", "", "")))
    }
}
