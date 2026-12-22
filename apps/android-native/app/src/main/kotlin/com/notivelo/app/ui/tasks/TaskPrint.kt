package com.notivelo.app.ui.tasks

import android.content.Context
import android.print.PrintAttributes
import android.print.PrintManager
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Due
import com.notivelo.app.data.ShellActions

/** What the task view on screen shows, as printed groups: its groups (a workspace's name before its pages'), then the finished tasks when it shows them. */
fun viewBlocks(contents: ViewContents): List<TaskBlock> =
    contents.blocks.map { b -> if (b.workspace == null) b else TaskBlock(b.key, b.workspace + " · " + b.title, b.overdue, b.date, b.canAdd, b.tasks) } +
        listOfNotNull(contents.completed?.let { TaskBlock("completed", "Completed", false, null, false, it) })

/** The printed task list (the web's `print/tasks`): the view's title, the date, each group with its rows as text. */
object TaskPrint {
    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    fun html(title: String, blocks: List<TaskBlock>, ctx: TaskContext): String = buildString {
        append("<!doctype html><html><head><meta charset=\"utf-8\"><title>").append(esc(title)).append("</title><style>")
        append("body{font:13px -apple-system,'Segoe UI',Roboto,sans-serif;color:#111;margin:24px}h1{font-size:22px;margin:0 0 4px}")
        append(".sub{color:#666;margin:0 0 18px}h2{font-size:14px;margin:18px 0 6px;padding-bottom:4px;border-bottom:1px solid #ddd}")
        append("h2.overdue{color:#b91c1c}ul{list-style:none;margin:0;padding:0}li{display:flex;gap:8px;padding:5px 0;border-bottom:1px solid #eee;break-inside:avoid}")
        append(".box{width:11px;height:11px;border:1.5px solid #888;border-radius:50%;margin-top:2px;flex:none}.meta{color:#666;font-size:11.5px}")
        append("</style></head><body><h1>").append(esc(title)).append("</h1><p class=\"sub\">").append(esc(Due.fmt(ctx.today, "EEEE d MMMM yyyy"))).append("</p>")
        val rows = blocks.filter { it.tasks.isNotEmpty() }
        if (rows.isEmpty()) append("<p class=\"sub\">No open tasks.</p>")
        for (b in rows) {
            if (b.title.isNotEmpty()) {
                append("<h2").append(if (b.overdue) " class=\"overdue\"" else "").append(">").append(esc(b.title)).append(" (").append(b.tasks.size).append(")</h2>")
            }
            append("<ul>")
            for (t in b.tasks) {
                val meta = listOfNotNull(
                    Due.words(t.dueDate, t.dueTime, ctx.today),
                    t.priority.toInt().takeIf { it < 4 }?.let { "P$it" },
                    t.assigneeId?.let { id -> ctx.members.firstOrNull { it.id == id }?.name },
                    t.tagIds.mapNotNull { id -> ctx.tags.firstOrNull { it.id == id }?.name?.let { n -> "#$n" } }.joinToString(" ").ifEmpty { null },
                )
                append("<li><span class=\"box\"></span><span>").append(esc(if (t.locked) "Locked task" else t.title.ifEmpty { "Untitled" }))
                if (meta.isNotEmpty()) append("<br><span class=\"meta\">").append(esc(meta.joinToString(" · "))).append("</span>")
                append("</span></li>")
            }
            append("</ul>")
        }
        append("</body></html>")
    }

    /** Prints [html] with the system print dialog (Save as PDF is one of its printers). */
    fun print(context: Context, jobName: String, html: String) {
        val web = WebView(context)
        web.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String?) {
                val manager = context.getSystemService(Context.PRINT_SERVICE) as? PrintManager ?: return
                manager.print(jobName, view.createPrintDocumentAdapter(jobName), PrintAttributes.Builder().build())
                held.remove(view)
            }
        }
        // The WebView must live until it has loaded and handed its adapter to the print job.
        held += web
        web.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
    }

    private val held = mutableSetOf<WebView>()
}

/** The Tasks ribbon's Print: the task view on screen as text, through the print dialog. */
@Composable
fun rememberTaskPrinter(state: AppState, actions: ShellActions): () -> Unit {
    val context = LocalContext.current
    val ctx = taskContext(state)
    val title = state.currentView()?.name ?: state.taskList.title
    val contents = rememberViewContents(state, ctx, rememberTaskOrder(state, actions))
    return remember(contents, ctx, title) {
        { TaskPrint.print(context, "Notivelo – $title", TaskPrint.html(title, viewBlocks(contents), ctx)) }
    }
}
