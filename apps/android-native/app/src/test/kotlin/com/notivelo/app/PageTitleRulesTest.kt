package com.notivelo.app

import com.notivelo.app.ui.page.PageTitleRules
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PageTitleRulesTest {
    @Test fun aTitleIsOneTrimmedLineAndUnchangedIsNotWritten() {
        assertEquals("Plans", PageTitleRules.commit("Old", "  Plans "))
        assertEquals("A B", PageTitleRules.commit("Old", "A\nB"))
        assertNull(PageTitleRules.commit("Plans", "Plans  "))
        assertEquals("", PageTitleRules.commit("Plans", "   "))
        assertEquals(200, PageTitleRules.commit("", "x".repeat(300))!!.length)
    }

    @Test fun iconSearchUsesTheWords() {
        assertEquals(listOf("🚀"), PageTitleRules.search("rocket"))
        assertTrue(PageTitleRules.search("").size >= 60)
        assertTrue(PageTitleRules.search("zzz").isEmpty())
    }

    @Test fun submitTakesTheFirstMatchOrATypedEmoji() {
        assertEquals("💡", PageTitleRules.submit("idea"))
        assertEquals("🦄", PageTitleRules.submit(" 🦄 "))
        assertNull(PageTitleRules.submit("zzz"))
        assertNull(PageTitleRules.submit("  "))
    }
}
