package com.notivelo.app

import com.notivelo.app.ui.pages.ImportFile
import com.notivelo.app.ui.pages.MarkdownImportRules
import com.notivelo.app.ui.pages.oneNoteImportUrl
import com.notivelo.app.ui.pages.pageLinkUrl
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class MarkdownImportTest {
    @Test fun noticeNamesTheFileOrCountsThem() {
        assertEquals("Imported a.md", MarkdownImportRules.notice(listOf(ImportFile("a.md", "x"))))
        assertEquals("Imported 2 files", MarkdownImportRules.notice(listOf(ImportFile("a.md", "x"), ImportFile("b.txt", "y"))))
    }

    @Test fun acceptsMarkdownAndText() {
        assertTrue(MarkdownImportRules.accepts("Notes.MD"))
        assertTrue(MarkdownImportRules.accepts("a.markdown"))
        assertTrue(MarkdownImportRules.accepts("a.txt"))
        assertFalse(MarkdownImportRules.accepts("a.pdf"))
    }

    @Test fun nextBoxGoesUnderTheLowest() {
        assertNull(MarkdownImportRules.nextY(emptyList()))
        assertEquals(460.0, MarkdownImportRules.nextY(listOf(0.0, 100.0))!!, 0.001)
    }

    @Test fun pageLinkIsTheWebAddressOfThePage() {
        assertEquals("https://app.notiveloapp.com/w/w1/p/p1", pageLinkUrl("https://app.notiveloapp.com/", "w1", "p1"))
        assertEquals(com.notivelo.app.ui.palette.DeepLink("w1", com.notivelo.app.ui.palette.DeepLink.Target.Page("p1")), com.notivelo.app.ui.palette.DeepLink.parse(pageLinkUrl("https://app.notiveloapp.com", "w1", "p1")))
    }

    @Test fun oneNoteUrlOpensWorkspaceSettings() {
        assertEquals("https://app.notiveloapp.com/w/ws%201/settings?s=workspace", oneNoteImportUrl("https://app.notiveloapp.com/", "ws 1"))
    }
}
