package com.notivelo.app.edit

import com.notivelo.app.edit.CodeHighlight.Kind
import com.notivelo.app.edit.CodeHighlight.Span
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CodeHighlightTest {
    private fun text(src: String, s: Span): String = src.substring(s.start, s.end)

    @Test
    fun kotlinKeywordStringNumberAndLineComment() {
        val src = "val x = \"hi\" + 42 // note"
        val spans = CodeHighlight.spans(src, "kotlin")
        assertEquals(
            listOf(
                Span(0, 3, Kind.Keyword),
                Span(8, 12, Kind.Str),
                Span(15, 17, Kind.Number),
                Span(18, 25, Kind.Comment),
            ),
            spans,
        )
        assertEquals("// note", text(src, spans.last()))
    }

    @Test
    fun pythonHashCommentAndDef() {
        val src = "def f():\n    # hi\n    return 1"
        val spans = CodeHighlight.spans(src, "python")
        assertEquals(Span(0, 3, Kind.Keyword), spans[0])
        val comment = spans.single { it.kind == Kind.Comment }
        assertEquals("# hi", text(src, comment))
        assertTrue(spans.any { it.kind == Kind.Keyword && text(src, it) == "return" })
        assertTrue(spans.any { it.kind == Kind.Number && text(src, it) == "1" })
    }

    @Test
    fun jsonKeysAreAttrAndValuesAreStrings() {
        val src = "{\"name\": \"Ada\", \"ok\": true}"
        val spans = CodeHighlight.spans(src, "json")
        assertEquals(
            listOf(
                Span(1, 7, Kind.Attr),
                Span(9, 14, Kind.Str),
                Span(16, 20, Kind.Attr),
                Span(22, 26, Kind.Keyword),
            ),
            spans,
        )
    }

    @Test
    fun blockCommentSpansLinesAsOneSpan() {
        val src = "/* a\n b */ x"
        val spans = CodeHighlight.spans(src, "c")
        assertEquals(listOf(Span(0, 10, Kind.Comment)), spans)
    }

    @Test
    fun plaintextAndUnknownAreEmpty() {
        assertTrue(CodeHighlight.spans("val x = 1 // c", "plaintext").isEmpty())
        assertTrue(CodeHighlight.spans("val x = 1 // c", "klingon").isEmpty())
        assertTrue(CodeHighlight.spans("val x = 1 // c", "").isEmpty())
    }

    @Test
    fun spansAreInBoundsSortedAndNonOverlapping() {
        val samples = listOf(
            "kotlin" to "/* hdr */\nfun main() {\n  val s = \"a\\\"b\" // x\n  println(String.format(\"%d\", 0x1F))\n}",
            "markdown" to "# Title with `code`\n> quote `q` end\n- item `x`\n```",
            "xml" to "<!-- c --><a href=\"x\" id='y'>t</a>",
            "css" to "@media x { .a { color: #fff; width: 10%; } }",
            "bash" to "echo \"\$HOME\" \${X} # c",
            "diff" to "--- a\n+++ b\n@@ -1 +1 @@\n-old\n+new",
            "sql" to "SELECT id FROM t -- c\nWHERE x = 'y'",
        )
        for ((lang, src) in samples) {
            val spans = CodeHighlight.spans(src, lang)
            assertTrue("$lang has spans", spans.isNotEmpty())
            var prevEnd = 0
            for (s in spans) {
                assertTrue("$lang $s in bounds", s.start >= 0 && s.end <= src.length && s.start < s.end)
                assertTrue("$lang $s after $prevEnd", s.start >= prevEnd)
                prevEnd = s.end
            }
        }
    }

    @Test
    fun colorsAndItalic() {
        assertEquals(0xFF7C3AED.toInt(), CodeHighlight.color(Kind.Keyword, false))
        assertEquals(0xFFC4B5FD.toInt(), CodeHighlight.color(Kind.Keyword, true))
        assertTrue(CodeHighlight.italic(Kind.Comment))
        assertTrue(!CodeHighlight.italic(Kind.Keyword))
    }
    @Test fun editedBoxSplitsBlockSpansPerLine() {
        val r = StaticRender.of(listOf(LineSpec("/* a", "codeBlock"), LineSpec(" b */ val x", "codeBlock")), 0)
        val per = BoxLayoutBuilder.codeSpans(r.view.text, r.view.lines, 0, 2, "kotlin")!!
        assertEquals(2, per.size)
        assertEquals(Span(0, 4, Kind.Comment), per[0][0])
        assertEquals(Span(0, 5, Kind.Comment), per[1][0])
        assertTrue(per[1].any { it.kind == Kind.Keyword && it.start == 6 && it.end == 9 })
        assertEquals(null, BoxLayoutBuilder.codeSpans(r.view.text, r.view.lines, 0, 2, ""))
    }
}
