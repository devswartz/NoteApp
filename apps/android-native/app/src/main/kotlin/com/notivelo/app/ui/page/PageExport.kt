package com.notivelo.app.ui.page

import android.content.Intent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.core.content.FileProvider
import com.notivelo.core.Task
import com.notivelo.core.TaskLineInput
import java.io.File

/**
 * Page options › Export as Markdown (the web's `exportMarkdown`, Apple's `Export.swift`): the open page as Markdown from the
 * core (`pageMarkdown`: "# title", then the boxes in reading order, task lines as checklist lines), written to a `Title.md`
 * and handed to the share sheet (Files, Drive, mail...).
 */
object PageExport {
    /** The file to share: name and text (set by AppViewModel, taken by [PageExportEffect]). */
    var ready by mutableStateOf<Pair<String, String>?>(null)

    /** The same page as a PDF to share: title and Markdown (laid out by [com.notivelo.app.ui.pages.PagePdf] when shared). */
    var readyPdf by mutableStateOf<Pair<String, String>?>(null)

    /** "Q4 plan.md": the title without the characters file systems refuse; "Untitled.md" for none. */
    fun fileName(title: String, extension: String = "md"): String {
        val t = title.replace(Regex("[\\\\/:*?\"<>|\n\r\t]"), " ").replace(Regex("\\s+"), " ").trim().take(80)
        return (t.ifEmpty { "Untitled" }) + "." + extension
    }

    /** How each task shows in the Markdown: its title, done and due date. */
    fun taskLines(tasks: List<Task>): Map<String, TaskLineInput> =
        tasks.associate { it.id to TaskLineInput.Shown(it.title, it.done, it.dueDate) }

    /** The Markdown (blocking: the core reads the whole page). */
    fun markdown(document: ByteArray, title: String, tasks: Map<String, TaskLineInput>): String =
        com.notivelo.core.pageMarkdown(document, title, tasks)
}

/** Shares a finished export (cache file + `ACTION_SEND`), then lets it go. */
@Composable
fun PageExportEffect() {
    val context = LocalContext.current
    val r = PageExport.ready
    LaunchedEffect(r) {
        val (name, text) = r ?: return@LaunchedEffect
        try {
            val dir = File(context.cacheDir, "open").apply { mkdirs() }
            val file = File(dir, PageExport.fileName(name))
            file.writeText(text)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".files", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType("text/markdown")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_TITLE, file.name)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(Intent.createChooser(send, "Export as Markdown").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            // No app to share with: nothing happens; the user can ask again.
        }
        PageExport.ready = null
    }
}

/** Shares a finished PDF export (the page's Markdown laid out on A4 sheets, cache file + `ACTION_SEND`), then lets it go. */
@Composable
fun PageExportPdfEffect() {
    val context = LocalContext.current
    val r = PageExport.readyPdf
    LaunchedEffect(r) {
        val (name, markdown) = r ?: return@LaunchedEffect
        try {
            val bytes = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { com.notivelo.app.ui.pages.PagePdf.render(markdown) }
            val dir = File(context.cacheDir, "open").apply { mkdirs() }
            val file = File(dir, PageExport.fileName(name, "pdf"))
            file.writeBytes(bytes)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".files", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType("application/pdf")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .putExtra(Intent.EXTRA_TITLE, file.name)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(Intent.createChooser(send, "Export as PDF").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            // No app to share with: nothing happens; the user can ask again.
        }
        PageExport.readyPdf = null
    }
}
