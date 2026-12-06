package com.notivelo.app.ui.pages

import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import java.io.ByteArrayOutputStream

/**
 * "Export as PDF" (PARITY 127, next to Export as Markdown): the page's Markdown (the core's `pageMarkdown`) laid out as text on A4 sheets with the
 * Android PDF API (`PdfDocument`) and shared as a file; the same text PDF as the Apple apps' Save as PDF. [lines] is pure and tested; [render] draws.
 */
object PagePdf {
    enum class Style { Title, Heading, Subheading, Body, Quote, Code }

    /** One paragraph of the PDF: its text (inline marks removed), how it looks and how far it is indented (dp-like points). */
    data class Line(val text: String, val style: Style, val indent: Int = 0)

    private fun plain(s: String): String {
        var t = s
        t = Regex("\\[([^\\]]*)]\\(([^)\\s]*)\\)").replace(t) { it.groupValues[1] }
        t = Regex("`([^`]*)`").replace(t) { it.groupValues[1] }
        t = Regex("\\*\\*([^*]+)\\*\\*").replace(t) { it.groupValues[1] }
        t = Regex("(?<![*\\w])\\*([^*\\s][^*]*)\\*(?![*\\w])").replace(t) { it.groupValues[1] }
        t = Regex("~~([^~]+)~~").replace(t) { it.groupValues[1] }
        return t
    }

    /** The Markdown as paragraphs: headings, lists (bullets, numbers, ☐ / ☑ for tasks), quotes, code, table rows as lines, blank lines as gaps. */
    fun lines(markdown: String): List<Line> {
        val out = ArrayList<Line>()
        var fence = false
        for (raw in markdown.replace("\r\n", "\n").split("\n")) {
            val t = raw.trim()
            if (t.startsWith("```")) { fence = !fence; continue }
            if (fence) { out += Line(raw, Style.Code, 12); continue }
            when {
                t.isEmpty() -> if (out.isNotEmpty() && out.last().text.isNotEmpty()) out += Line("", Style.Body)
                Regex("^#{1,6}\\s").containsMatchIn(t) -> {
                    val level = t.takeWhile { it == '#' }.length
                    out += Line(plain(t.dropWhile { it == '#' }.trim()), when (level) { 1 -> Style.Title; 2 -> Style.Heading; else -> Style.Subheading })
                }
                t.startsWith(">") -> out += Line(plain(t.removePrefix(">").trim()), Style.Quote, 12)
                t.startsWith("|") -> {
                    val cells = t.trim('|').split("|").map { it.trim() }
                    if (!cells.all { c -> c.isNotEmpty() && c.all { ch -> ch == '-' || ch == ':' } }) out += Line(cells.joinToString("    ") { plain(it) }, Style.Body)
                }
                else -> {
                    val indent = raw.takeWhile { it == ' ' }.length / 2 * 14
                    val task = Regex("^[-*+]\\s+\\[([ xX])]\\s?(.*)$").find(t)
                    val bullet = Regex("^[-*+]\\s+(.*)$").find(t)
                    val number = Regex("^(\\d+[.)])\\s+(.*)$").find(t)
                    out += when {
                        task != null -> Line((if (task.groupValues[1] == " ") "☐ " else "☑ ") + plain(task.groupValues[2]), Style.Body, indent)
                        bullet != null -> Line("• " + plain(bullet.groupValues[1]), Style.Body, indent)
                        number != null -> Line(number.groupValues[1] + " " + plain(number.groupValues[2]), Style.Body, indent)
                        else -> Line(plain(t), Style.Body)
                    }
                }
            }
        }
        while (out.isNotEmpty() && out.last().text.isEmpty()) out.removeAt(out.size - 1)
        return out
    }

    private const val W = 595
    private const val H = 842
    private const val MARGIN = 48

    private fun paint(style: Style) = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        when (style) {
            Style.Title -> { textSize = 22f; typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD) }
            Style.Heading -> { textSize = 17f; typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD) }
            Style.Subheading -> { textSize = 14f; typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD) }
            Style.Body -> { textSize = 11f; typeface = Typeface.SANS_SERIF }
            Style.Quote -> { textSize = 11f; typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.ITALIC); color = 0xFF555555.toInt() }
            Style.Code -> { textSize = 10f; typeface = Typeface.MONOSPACE }
        }
    }

    /** The PDF bytes of [markdown]; an empty page gets a single blank sheet. Needs the Android PDF API (not the JVM tests). */
    fun render(markdown: String): ByteArray {
        val doc = PdfDocument()
        var number = 1
        var page = doc.startPage(PdfDocument.PageInfo.Builder(W, H, number).create())
        var y = MARGIN.toFloat()
        fun next() {
            doc.finishPage(page)
            number++
            page = doc.startPage(PdfDocument.PageInfo.Builder(W, H, number).create())
            y = MARGIN.toFloat()
        }
        for (line in lines(markdown)) {
            val p = paint(line.style)
            val step = p.fontSpacing * 1.15f
            if (line.text.isEmpty()) {
                y += step * 0.6f
                continue
            }
            if (line.style == Style.Title || line.style == Style.Heading) y += step * 0.3f
            val width = W - 2 * MARGIN - line.indent
            val layout = StaticLayout.Builder.obtain(line.text, 0, line.text.length, p, width).setAlignment(Layout.Alignment.ALIGN_NORMAL).build()
            for (i in 0 until layout.lineCount) {
                if (y + step > H - MARGIN) next()
                val text = line.text.substring(layout.getLineStart(i), layout.getLineEnd(i)).trimEnd('\n', ' ')
                page.canvas.drawText(text, (MARGIN + line.indent).toFloat(), y - p.ascent(), p)
                y += step
            }
        }
        doc.finishPage(page)
        val out = ByteArrayOutputStream()
        doc.writeTo(out)
        doc.close()
        return out.toByteArray()
    }
}
