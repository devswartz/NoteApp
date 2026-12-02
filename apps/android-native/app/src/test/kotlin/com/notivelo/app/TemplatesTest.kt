package com.notivelo.app

import com.notivelo.app.ui.page.PageTemplates
import com.notivelo.core.BoxContent
import com.notivelo.core.PageBox
import com.notivelo.core.Section
import com.notivelo.core.TemplateInfo
import com.notivelo.core.TemplateSectionScope
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TemplatesTest {
    /** Brackets and braces balance outside strings, and every string closes: the JSON is well formed enough for the core. */
    private fun balanced(json: String): Boolean {
        var depth = 0
        var inStr = false
        var esc = false
        for (c in json) {
            if (inStr) {
                when {
                    esc -> esc = false
                    c == '\\' -> esc = true
                    c == '"' -> inStr = false
                }
                continue
            }
            when (c) {
                '"' -> inStr = true
                '{', '[' -> depth++
                '}', ']' -> { depth--; if (depth < 0) return false }
            }
        }
        return depth == 0 && !inStr
    }

    @Test fun builtinsAreTheWebsThreeAsCanvasDocs() {
        assertEquals(listOf("meeting", "project", "journal"), PageTemplates.builtins.map { it.id })
        for (t in PageTemplates.builtins) {
            val json = t.contentJson("Tuesday, November 24, 2026")
            assertTrue(t.id, balanced(json))
            assertTrue(json.startsWith("{\"type\":\"doc\",\"content\":[{\"type\":\"canvasBox\",\"attrs\":{\"x\":0,\"y\":0,"))
        }
        val meeting = PageTemplates.builtin("meeting")!!.contentJson("Tuesday, November 24, 2026")
        assertTrue(meeting.contains("{\"type\":\"text\",\"text\":\"Tuesday, November 24, 2026\"}"))
        assertTrue(meeting.contains("\"marks\":[{\"type\":\"code\"}]"))
        assertTrue(meeting.contains("\"z\":3"))
        assertTrue(PageTemplates.builtin("project")!!.contentJson("x").contains("\"type\":\"tableHeader\""))
        assertTrue(PageTemplates.builtin("journal")!!.contentJson("x").contains("\"attrs\":{\"checked\":false}"))
        assertEquals("Meeting · Nov 24, 2026", PageTemplates.builtin("meeting")!!.title("Tuesday, November 24, 2026", "Nov 24, 2026"))
        assertNull(PageTemplates.builtin("nope"))
    }

    private fun template(scoped: Boolean, vararg scopes: TemplateSectionScope) = TemplateInfo(
        "t", "w", "T", null, "workspace", "canvas", "u", "", "", 0u, 0u, false, scoped, scopes.toList(),
    )

    private val sections = listOf(
        Section("a", "nb", null, "A", "blue", 1.0),
        Section("a1", "nb", "a", "A1", "blue", 1.0),
        Section("a11", "nb", "a1", "A11", "blue", 1.0),
        Section("b", "nb", null, "B", "blue", 2.0),
    )

    @Test fun savedTemplatesAreOfferedWhereTheyAreScoped() {
        assertEquals("everywhere", PageTemplates.offer(template(false), "a", sections))
        val onlyA = template(true, TemplateSectionScope("a", false))
        assertEquals("section", PageTemplates.offer(onlyA, "a", sections))
        assertNull(PageTemplates.offer(onlyA, "a1", sections))
        assertNull(PageTemplates.offer(onlyA, "b", sections))
        assertNull(PageTemplates.offer(onlyA, null, sections))
        val aAndBelow = template(true, TemplateSectionScope("a", true))
        assertEquals("section", PageTemplates.offer(aAndBelow, "a11", sections))
    }

    @Test fun placeholdersFillInAnyCase() {
        assertEquals("Weekly Mon \$5 at 9:00", PageTemplates.filled("Weekly {DATE} at {time}", "Mon \$5", "9:00"))
    }

    @Test fun onlyANewPageIsEmpty() {
        assertTrue(PageTemplates.pageIsEmpty(emptyList(), emptyList()))
        assertTrue(PageTemplates.pageIsEmpty(emptyList(), listOf(BoxContent(null, emptyList()))))
        assertFalse(PageTemplates.pageIsEmpty(listOf(PageBox("b", 0.0, 0.0, 360.0, 1.0, false)), emptyList()))
    }
}
