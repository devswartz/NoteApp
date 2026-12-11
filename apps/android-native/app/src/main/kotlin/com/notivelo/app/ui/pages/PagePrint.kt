package com.notivelo.app.ui.pages

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.ui.tasks.TaskPrint

/** "Print page colour" (Page options): off by default, kept on this device (`SessionStore.printPageColour`); Print follows it. */
object PrintPrefs {
    var colour by mutableStateOf(false)
}

/** A print job waiting for the system print dialog ([PrintHost]). */
class PrintJob(val name: String, val html: String)

/** One page to print: where it is (the "Section › Page" path) and its id. */
class PrintEntry(val path: String, val pageId: String, val title: String)

/**
 * Printing pages, sections and notebooks (the web's `print/`): the page as Markdown turned into HTML for the system print dialog
 * (Save as PDF is one of its printers). Pure, tested in `PagePrintTest`.
 */
object PagePrint {
    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private const val STYLE = "body{font:13px/1.5 -apple-system,'Segoe UI',Roboto,sans-serif;color:#111;margin:24px}h1{font-size:22px;margin:0 0 8px}" +
        "h2{font-size:18px;margin:16px 0 6px}h3{font-size:15px;margin:14px 0 4px}p{margin:6px 0}ul,ol{margin:6px 0;padding-left:22px}" +
        "ul.tasks{list-style:none;padding-left:4px}blockquote{margin:8px 0;padding-left:12px;border-left:3px solid #ccc;color:#444}" +
        "pre{background:#f4f4f5;padding:8px;border-radius:6px;white-space:pre-wrap}code{font-family:monospace;font-size:12px}" +
        "table{border-collapse:collapse;margin:8px 0}td,th{border:1px solid #ccc;padding:4px 8px}.page{break-after:page}.page:last-child{break-after:auto}" +
        ".path{color:#666;font-size:11.5px;margin:0 0 4px}.toc li{margin:2px 0}" +
        "img.pdfpage{display:block;width:100%;height:auto;margin:10px 0;break-inside:avoid;border:1px solid #ddd}" +
        ".pdfmiss{margin:10px 0;padding:24px;background:#f4f4f5;color:#666;break-inside:avoid}"

    private fun inline(text: String): String {
        var s = esc(text)
        s = Regex("`([^`]+)`").replace(s) { "<code>${it.groupValues[1]}</code>" }
        s = Regex("\\*\\*([^*]+)\\*\\*").replace(s) { "<b>${it.groupValues[1]}</b>" }
        s = Regex("(?<![*\\w])\\*([^*\\s][^*]*)\\*(?![*\\w])").replace(s) { "<i>${it.groupValues[1]}</i>" }
        s = Regex("~~([^~]+)~~").replace(s) { "<s>${it.groupValues[1]}</s>" }
        s = Regex("\\[([^\\]]+)]\\(([^)\\s]+)\\)").replace(s) { "<u>${it.groupValues[1]}</u>" }
        return s
    }

    /** Markdown (headings, paragraphs, bullet / numbered / task lists, quotes, code fences, tables) as HTML. */
    fun markdownToHtml(md: String): String = buildString {
        val lines = md.replace("\r\n", "\n").split("\n")
        var i = 0
        var list: String? = null
        fun closeList() { if (list != null) { append("</").append(list!!.substringBefore(' ')).append(">"); list = null } }
        fun openList(tag: String, cls: String = "") {
            val key = "$tag $cls"
            if (list != key) { closeList(); append("<").append(tag).append(if (cls.isEmpty()) "" else " class=\"$cls\"").append(">"); list = key }
        }
        while (i < lines.size) {
            val line = lines[i]
            val t = line.trim()
            when {
                t.startsWith("```") -> {
                    closeList()
                    val code = ArrayList<String>()
                    i++
                    while (i < lines.size && !lines[i].trim().startsWith("```")) { code += lines[i]; i++ }
                    append("<pre><code>").append(esc(code.joinToString("\n"))).append("</code></pre>")
                }
                t.isEmpty() -> closeList()
                t.startsWith("|") -> {
                    closeList()
                    append("<table>")
                    while (i < lines.size && lines[i].trim().startsWith("|")) {
                        val cells = lines[i].trim().trim('|').split("|").map { it.trim() }
                        if (!cells.all { c -> c.isNotEmpty() && c.all { ch -> ch == '-' || ch == ':' } }) {
                            append("<tr>"); for (c in cells) append("<td>").append(inline(c)).append("</td>"); append("</tr>")
                        }
                        i++
                    }
                    i--
                    append("</table>")
                }
                Regex("^#{1,6}\\s").containsMatchIn(t) -> {
                    closeList()
                    val level = t.takeWhile { it == '#' }.length.coerceAtMost(3)
                    append("<h$level>").append(inline(t.dropWhile { it == '#' }.trim())).append("</h$level>")
                }
                t.startsWith(">") -> { closeList(); append("<blockquote>").append(inline(t.removePrefix(">").trim())).append("</blockquote>") }
                Regex("^[-*+]\\s+\\[[ xX]]\\s").containsMatchIn(t) -> {
                    openList("ul", "tasks")
                    val done = t.substringAfter('[').first() != ' '
                    append("<li>").append(if (done) "☑ " else "☐ ").append(inline(t.substringAfter("] ").trim())).append("</li>")
                }
                Regex("^[-*+]\\s").containsMatchIn(t) -> { openList("ul"); append("<li>").append(inline(t.drop(2).trim())).append("</li>") }
                Regex("^\\d+[.)]\\s").containsMatchIn(t) -> { openList("ol"); append("<li>").append(inline(t.substringAfter(' ').trim())).append("</li>") }
                else -> { closeList(); append("<p>").append(inline(t)).append("</p>") }
            }
            i++
        }
        closeList()
    }

    private fun wrap(title: String, body: String, background: String? = null) =
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>${esc(title)}</title><style>$STYLE" +
            (if (background != null) "html,body{background:$background;-webkit-print-color-adjust:exact;print-color-adjust:exact}" else "") +
            "</style></head><body>$body</body></html>"

    /** The page colour as printed (the light page colours, `--bg` of a tinted page); null for none or an unknown name. */
    fun pageColourHex(name: String?): String? = when (name) {
        "yellow" -> "#fdf8e3"
        "green" -> "#eff7f0"
        "blue" -> "#eef4fb"
        "purple" -> "#f5f1fb"
        "pink" -> "#fcf1f5"
        "grey" -> "#f4f4f5"
        else -> null
    }

    /** A printed PDF page (a PDF printout on the page) at the paper's width: its picture as a data URI, or a note when it didn't load. */
    class PrintoutImage(val label: String, val dataUri: String?)

    /** The page's PDF printout pages, one after the other at the paper's width. */
    fun printoutsHtml(images: List<PrintoutImage>): String = buildString {
        for (im in images) {
            if (im.dataUri != null) append("<img class=\"pdfpage\" alt=\"").append(esc(im.label)).append("\" src=\"").append(im.dataUri).append("\">")
            else append("<div class=\"pdfmiss\">").append(esc(im.label)).append("</div>")
        }
    }

    /** One page, from its Markdown (which starts with the title), then its PDF printout pages ([printouts], from [printoutsHtml]). */
    fun pageHtml(title: String, markdown: String, printouts: String = "", background: String? = null): String = wrap(title, markdownToHtml(markdown) + printouts, background)

    /** The pages of a section (with its subsections) or a notebook, in the sidebar's order, each with its path. */
    fun entries(index: TreeIndex, kind: NodeKind, id: String): List<PrintEntry> {
        val out = ArrayList<PrintEntry>()
        fun walk(section: com.notivelo.core.Section, path: String) {
            val here = if (path.isEmpty()) section.name else "$path › ${section.name}"
            for (p in index.pages(section).filter { !it.locked }) out += PrintEntry(here, p.id, p.title.ifEmpty { "Untitled" })
            for (s in index.sections(section)) walk(s, here)
        }
        when (kind) {
            NodeKind.Notebook -> { val nb = index.notebook(id) ?: return out; for (s in index.sections(nb)) walk(s, nb.name) }
            NodeKind.Section -> index.section(id)?.let { walk(it, index.notebook(it.notebookId)?.name.orEmpty()) }
            NodeKind.Page -> {}
        }
        return out
    }

    /** "Contents only": the titles, grouped by their section path. */
    fun contentsHtml(heading: String, entries: List<PrintEntry>): String = wrap(
        heading,
        buildString {
            append("<h1>").append(esc(heading)).append("</h1>")
            if (entries.isEmpty()) append("<p>No pages.</p>")
            var path: String? = null
            for (e in entries) {
                if (e.path != path) { if (path != null) append("</ul>"); append("<h3>").append(esc(e.path)).append("</h3><ul class=\"toc\">"); path = e.path }
                append("<li>").append(esc(e.title)).append("</li>")
            }
            if (path != null) append("</ul>")
        },
    )

    /** "All pages": a cover with the heading, then each page on its own sheet under its path. [markdowns] is parallel to [entries]. */
    fun allPagesHtml(heading: String, entries: List<PrintEntry>, markdowns: List<String>, printouts: List<String> = emptyList()): String = wrap(
        heading,
        buildString {
            for ((i, e) in entries.withIndex()) {
                append("<div class=\"page\"><p class=\"path\">").append(esc(e.path)).append("</p>").append(markdownToHtml(markdowns.getOrElse(i) { "# ${e.title}" })).append(printouts.getOrElse(i) { "" }).append("</div>")
            }
            if (entries.isEmpty()) append("<h1>").append(esc(heading)).append("</h1><p>No pages.</p>")
        },
    )

    fun print(context: Context, job: PrintJob) = TaskPrint.print(context, job.name, job.html)
}

/** Hands a prepared print job to the system print dialog, then lets it go. */
@Composable
fun PrintHost(state: PagesState, pages: PagesActions) {
    val job = state.print ?: return
    val context = LocalContext.current
    LaunchedEffect(job) {
        runCatching { PagePrint.print(context, job) }
        pages.clearPrint()
    }
}

/** Print a section or notebook: All pages (one sheet each) or Contents only (the titles). */
@Composable
internal fun PrintMenu(d: TreeDialog.Print, name: String, pages: PagesActions) {
    MenuSurface("Print ${name}", onClose = { pages.close() }) {
        MenuItem("All pages", com.notivelo.app.look.Ic.printer, "menu-print-all") { pages.printNode(d.kind, d.id, true); pages.close() }
        MenuItem("Contents only", com.notivelo.app.look.Ic.printer, "menu-print-contents") { pages.printNode(d.kind, d.id, false); pages.close() }
    }
}
