package com.notivelo.app.ui.pages

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** A picked Markdown file: its name and text. */
class ImportFile(val name: String, val text: String)

/** Where an import goes: into the open page ([pageId]), or into a new page in [sectionId]. */
data class ImportRequest(val pageId: String?, val sectionId: String?)

/** Pure rules of the Markdown import (tested in `MarkdownImportTest`). */
object MarkdownImportRules {
    /** The toast: "Imported notes.md" or "Imported 3 files". */
    fun notice(files: List<ImportFile>): String = if (files.size == 1) "Imported ${files[0].name}" else "Imported ${files.size} files"

    /** Whether a file is one the picker offers (the web's accept list: .md, .markdown, .txt). */
    fun accepts(name: String): Boolean = name.lowercase().let { it.endsWith(".md") || it.endsWith(".markdown") || it.endsWith(".txt") }

    /** Where the next file's box goes: under the lowest box (the core cannot measure heights, so a page-sized gap), null on an empty page. */
    fun nextY(boxTops: List<Double>): Double? = boxTops.maxOrNull()?.plus(360.0)
}

/**
 * The file picker for "Import Markdown…" (the page menu and the Notes ribbon's Import menu): [PagesState.importRequest] opens it once,
 * then the files go to [PagesActions.importMarkdown].
 */
@Composable
fun ImportHost(state: PagesState, pages: PagesActions) {
    // The look shots (Paparazzi) have no activity result registry; there is nothing to pick there.
    if (androidx.activity.compose.LocalActivityResultRegistryOwner.current == null) return
    ImportPicker(state, pages)
}

@Composable
private fun ImportPicker(state: PagesState, pages: PagesActions) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val request = state.importRequest
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        val req = state.importRequest
        pages.clearImportRequest()
        if (req != null && uris.isNotEmpty()) {
            scope.launch {
                val files = withContext(Dispatchers.IO) { uris.mapNotNull { readFile(context, it) } }
                if (files.isNotEmpty()) pages.importMarkdown(req, files)
            }
        }
    }
    LaunchedEffect(request) {
        if (request != null) picker.launch(arrayOf("text/markdown", "text/plain", "text/x-markdown", "application/octet-stream"))
    }
}

private fun readFile(context: Context, uri: Uri): ImportFile? = try {
    val name = context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
        if (c.moveToFirst()) c.getString(0) else null
    } ?: uri.lastPathSegment ?: "notes.md"
    val text = context.contentResolver.openInputStream(uri)?.bufferedReader()?.use { it.readText() }
    if (text == null) null else ImportFile(name, text)
} catch (e: Exception) {
    null
}

/** Where the web's OneNote importer is (workspace settings), for the browser. */
fun oneNoteImportUrl(server: String, workspaceId: String): String =
    server.trimEnd('/') + "/w/" + java.net.URLEncoder.encode(workspaceId, "UTF-8").replace("+", "%20") + "/settings?s=workspace"

/** "Copy link" in a page's menu (the web's notesRows.tsx): the page's web address, `{origin}/w/{workspace}/p/{page}`, on the server in use. */
fun pageLinkUrl(server: String, workspaceId: String, pageId: String): String {
    fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")
    return server.trimEnd('/') + "/w/" + enc(workspaceId) + "/p/" + enc(pageId)
}

/** The Notes ribbon's Import menu: "Markdown files…" and "From OneNote…" (opens the web's workspace settings, where the importer is). */
@Composable
internal fun ImportMenu(d: TreeDialog.Import, state: com.notivelo.app.data.AppState, pages: PagesActions) {
    val uri = androidx.compose.ui.platform.LocalUriHandler.current
    MenuSurface("Import", onClose = { pages.close() }) {
        if (d.sectionId != null) MenuItem("Markdown files…", com.notivelo.app.look.Ic.fileText, "menu-import-md-files") { pages.requestImport(null, d.sectionId) }
        MenuItem("From OneNote…", com.notivelo.app.look.Ic.externalLink, "menu-import-onenote", enabled = state.workspaceId != null) {
            state.workspaceId?.let { ws -> runCatching { uri.openUri(oneNoteImportUrl(state.server, ws)) } }
            pages.close()
        }
    }
}
