package com.notivelo.app

import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.pages.NodeKind
import com.notivelo.app.ui.pages.PagePrint
import com.notivelo.core.Tree
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PagePrintTest {
    @Test fun markdownBecomesHtml() {
        val html = PagePrint.markdownToHtml("# Title\n\nSome **bold** and *it* <b>\n\n- one\n- two\n\n1. a\n2. b\n\n- [x] done\n- [ ] open\n\n> quote\n\n```\ncode <x>\n```")
        assertTrue(html.contains("<h1>Title</h1>"))
        assertTrue(html.contains("<p>Some <b>bold</b> and <i>it</i> &lt;b&gt;</p>"))
        assertTrue(html.contains("<ul><li>one</li><li>two</li></ul>"))
        assertTrue(html.contains("<ol><li>a</li><li>b</li></ol>"))
        assertTrue(html.contains("<li>☑ done</li><li>☐ open</li>"))
        assertTrue(html.contains("<blockquote>quote</blockquote>"))
        assertTrue(html.contains("<pre><code>code &lt;x&gt;</code></pre>"))
    }

    @Test fun tablesSkipTheRuleRow() {
        val html = PagePrint.markdownToHtml("| a | b |\n| --- | --- |\n| 1 | 2 |")
        assertEquals("<table><tr><td>a</td><td>b</td></tr><tr><td>1</td><td>2</td></tr></table>", html)
    }

    private val index = TreeIndex(
        Tree(
            notebooks = listOf(notebook("n", "Work")),
            sections = listOf(section("s1", "n", "Plans", 1.0), section("s1a", "n", "Q1", 1.0, parent = "s1"), section("s2", "n", "Notes", 2.0)),
            pages = listOf(page("p1", "s1", "Roadmap", 1.0), page("p2", "s1a", "Goals", 1.0), page("p3", "s2", "Misc", 1.0)),
        ),
    )

    @Test fun entriesWalkSectionsDepthFirst() {
        val all = PagePrint.entries(index, NodeKind.Notebook, "n")
        assertEquals(listOf("p1", "p2", "p3"), all.map { it.pageId })
        assertEquals(listOf("Work › Plans", "Work › Plans › Q1", "Work › Notes"), all.map { it.path })
        assertEquals(listOf("p1", "p2"), PagePrint.entries(index, NodeKind.Section, "s1").map { it.pageId })
    }

    @Test fun contentsGroupsByPath() {
        val html = PagePrint.contentsHtml("Work", PagePrint.entries(index, NodeKind.Notebook, "n"))
        assertTrue(html.contains("<h3>Work › Plans</h3><ul class=\"toc\"><li>Roadmap</li></ul>"))
        assertFalse(html.contains("No pages"))
    }

    @Test fun allPagesGivesEachPageASheet() {
        val entries = PagePrint.entries(index, NodeKind.Section, "s1")
        val html = PagePrint.allPagesHtml("Plans", entries, listOf("# Roadmap", "# Goals"))
        assertEquals(2, Regex("class=\"page\"").findAll(html).count())
        assertTrue(html.contains("<h1>Goals</h1>"))
    }
}
