package com.notivelo.app.edit

import com.notivelo.core.ViewMark
import com.notivelo.core.ViewMarkKind
import com.notivelo.core.ViewRange
import com.notivelo.core.ViewRender
import com.notivelo.core.ViewRun
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkEditTest {
    private fun link(h: String) = listOf(ViewMark(ViewMarkKind.LINK, h))

    /** "Read the docs here" on line 0 with "the docs" (5..13) linked (bold on "docs" too: two runs, one link); line 1 plain. */
    private fun frame(anchor: Int, head: Int = anchor): ViewRender {
        val r = StaticRender.of(listOf(LineSpec("Read the docs here"), LineSpec("next line")), anchor, head)
        val runs = listOf(
            ViewRun(0u, 5u, emptyList()),
            ViewRun(5u, 4u, link("https://example.com")),
            ViewRun(9u, 4u, link("https://example.com") + ViewMark(ViewMarkKind.BOLD, null)),
            ViewRun(13u, 5u, emptyList()),
        )
        val lines = r.view.lines.toMutableList()
        lines[0] = lines[0].copy(runs = runs)
        return r.copy(view = r.view.copy(lines = lines, selection = ViewRange(anchor.toUInt(), head.toUInt())))
    }

    @Test fun hrefOfACharacter() {
        val r = frame(0)
        assertNull(LinkEdit.hrefAt(r, 4))
        assertEquals("https://example.com", LinkEdit.hrefAt(r, 5))
        assertEquals("https://example.com", LinkEdit.hrefAt(r, 12))
        assertNull(LinkEdit.hrefAt(r, 13))
        assertNull(LinkEdit.hrefAt(r, 20))
        assertNull(LinkEdit.hrefAt(r, -1))
    }

    @Test fun aCaretInsideALinkTakesTheWholeLink() {
        val p = LinkEdit.prefill(frame(7))
        assertEquals(LinkPrefill(5, 13, "the docs", "https://example.com", true), p)
    }

    @Test fun aCaretRightAfterALinkTakesItToo() {
        val p = LinkEdit.prefill(frame(13))
        assertTrue(p.widened)
        assertEquals(5, p.from)
        assertEquals(13, p.to)
    }

    @Test fun aCaretRightBeforeALinkTakesIt() {
        val p = LinkEdit.prefill(frame(5))
        assertTrue(p.widened)
        assertEquals("the docs", p.text)
    }

    @Test fun aCaretInPlainTextOpensEmpty() {
        val p = LinkEdit.prefill(frame(2))
        assertEquals(LinkPrefill(2, 2, "", "", false), p)
    }

    /** Parity gap #28: Ctrl+K edits a link only with a selection or in a link; a bare caret leaves the key to the palette. */
    @Test fun ctrlKIsTheLinkEditorsOnlyWithASelectionOrInALink() {
        assertFalse(LinkEdit.wantsKey(LinkEdit.prefill(frame(2))))
        assertTrue(LinkEdit.wantsKey(LinkEdit.prefill(frame(7))))
        assertTrue(LinkEdit.wantsKey(LinkEdit.prefill(frame(13))))
        assertTrue(LinkEdit.wantsKey(LinkEdit.prefill(frame(14, 0))))
        assertTrue(LinkEdit.wantsKey(LinkEdit.prefill(frame(6, 9))))
    }

    @Test fun aSelectionKeepsItselfAndShowsItsLinkAndText() {
        val plain = LinkEdit.prefill(frame(14, 0))
        assertEquals(LinkPrefill(0, 14, "Read the docs ", "", false), plain)
        val inLink = LinkEdit.prefill(frame(6, 9))
        assertEquals("https://example.com", inLink.href)
        assertEquals("he ", inLink.text)
        assertFalse(inLink.widened)
        // Across lines the line feed shows as a space.
        assertEquals("here next", LinkEdit.prefill(frame(14, 23)).text)
    }

    @Test fun applyBuildsEditLinkAndSkipsEmpty() {
        assertNull(LinkEdit.apply("", "  "))
        assertEquals("editLink" to "{\"text\":\"docs\",\"href\":\"example.com/a\"}", LinkEdit.apply("docs", " example.com/a "))
        assertEquals("editLink" to "{\"text\":\"say \\\"hi\\\"\",\"href\":\"\"}", LinkEdit.apply("say \"hi\"", ""))
    }

    @Test fun onlyWebAndMailLinksOpen() {
        assertEquals("https://example.com", LinkEdit.openable("example.com"))
        assertEquals("http://a.b/c", LinkEdit.openable(" http://a.b/c "))
        assertEquals("mailto:a@b.c", LinkEdit.openable("mailto:a@b.c"))
        assertNull(LinkEdit.openable("javascript:alert(1)"))
        assertNull(LinkEdit.openable(""))
        assertNull(LinkEdit.openable("notivelo://page/1"))
    }

    @Test fun cardWidthFitsThePhone() {
        assertEquals(360f, LinkEdit.width(820f), 0.01f)
        assertEquals(374f - 16f, LinkEdit.width(374f), 0.01f)
    }
}
