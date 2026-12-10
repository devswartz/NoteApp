package com.notivelo.app.system

import com.notivelo.app.notebook
import com.notivelo.app.section
import com.notivelo.core.Tree
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ShareContentTest {
    @Test fun `a link with the page title (a browser's share)`() {
        val item = ShareIntake.parse("https://www.example.com/a?b=1", "A good read")!!
        assertEquals(SharedItem("", "A good read", "https://www.example.com/a?b=1"), item)
        val c = ShareContent(item)
        assertEquals("A good read", c.title)
        assertEquals("A good read https://www.example.com/a?b=1", c.quickAdd)
        assertEquals(
            """{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"https://www.example.com/a?b=1","marks":[{"type":"link","attrs":{"href":"https://www.example.com/a?b=1"}}]}]}]}""",
            c.bodyJson,
        )
    }

    @Test fun `text with a link at the end and no subject`() {
        val c = ShareContent(ShareIntake.parse("Buy milk\nand \"bread\"\n\nhttps://shop.test/x", null)!!)
        assertEquals("Buy milk", c.title)
        assertEquals(listOf("and \"bread\""), c.paragraphs)
        assertEquals("Buy milk https://shop.test/x", c.quickAdd)
        assertEquals(
            """{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"and \"bread\""}]},""" +
                """{"type":"paragraph","content":[{"type":"text","text":"https://shop.test/x","marks":[{"type":"link","attrs":{"href":"https://shop.test/x"}}]}]}]}""",
            c.bodyJson,
        )
    }

    @Test fun `a bare link is titled by its host`() {
        val c = ShareContent(ShareIntake.parse("https://www.example.com/a", "")!!)
        assertEquals("example.com", c.title)
        assertEquals("https://www.example.com/a", c.quickAdd)
    }

    @Test fun `one short line is a title only`() {
        val c = ShareContent(ShareIntake.parse("Call the plumber", null)!!)
        assertEquals("Call the plumber", c.title)
        assertNull(c.bodyJson)
        assertEquals("Call the plumber", c.quickAdd)
    }

    @Test fun `a long first line is cut for the title and kept in the body`() {
        val long = "x".repeat(150)
        val c = ShareContent(ShareIntake.parse(long, null)!!)
        assertEquals(120, c.title.length)
        assertEquals(listOf(long), c.paragraphs)
    }

    @Test fun `nothing shared is nothing`() {
        assertNull(ShareIntake.parse("  ", null))
        assertNull(ShareIntake.parse(null, null))
    }

    @Test fun `json escapes control characters`() {
        assertEquals("\"a\\\\b\\n\\u0001\"", ShareContent.json("a\\b\n\u0001"))
    }

    @Test fun `the Inbox section, else the first section`() {
        val tree = Tree(
            listOf(notebook("nb2", position = 2.0), notebook("nb1", position = 1.0)),
            listOf(section("s2", "nb1", "Work", position = 2.0), section("s1", "nb1", "Ideas", position = 1.0), section("in", "nb2", " inbox ")),
            emptyList(),
        )
        assertEquals("in", ShareIntake.inboxSection(tree))
        assertEquals("s1", ShareIntake.inboxSection(tree.copy(sections = tree.sections.filter { it.id != "in" })))
        assertNull(ShareIntake.inboxSection(tree.copy(sections = emptyList())))
    }
}
