package com.notivelo.app

import com.notivelo.app.ui.pages.PagePdf
import com.notivelo.app.ui.pages.PagePdf.Line
import com.notivelo.app.ui.pages.PagePdf.Style
import org.junit.Assert.assertEquals
import org.junit.Test

/** The paragraphs the PDF export lays out (the drawing itself needs the Android PDF API). */
class PagePdfTest {
    @Test fun `headings, lists, quotes, code and tables become paragraphs without marks`() {
        val md = "# Plan\n\nSome **bold** and a [link](https://x.test).\n\n## Steps\n- one\n  - nested\n1. first\n- [ ] open task\n- [x] done task\n> quoted\n```\ncode here\n```\n| a | b |\n|---|---|\n| 1 | 2 |"
        assertEquals(
            listOf(
                Line("Plan", Style.Title), Line("", Style.Body), Line("Some bold and a link.", Style.Body), Line("", Style.Body),
                Line("Steps", Style.Heading), Line("• one", Style.Body), Line("• nested", Style.Body, 14), Line("1. first", Style.Body),
                Line("☐ open task", Style.Body), Line("☑ done task", Style.Body), Line("quoted", Style.Quote, 12), Line("code here", Style.Code, 12),
                Line("a    b", Style.Body), Line("1    2", Style.Body),
            ),
            PagePdf.lines(md),
        )
    }

    @Test fun `trailing blank lines are dropped and an empty page has no paragraphs`() {
        assertEquals(listOf(Line("Only", Style.Body)), PagePdf.lines("Only\n\n\n"))
        assertEquals(emptyList<Line>(), PagePdf.lines(""))
    }
}
