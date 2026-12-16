package com.notivelo.app.ui.pages

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.core.content.FileProvider
import com.notivelo.app.data.AppState
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.tappable
import java.io.File

/** Hands an exported page (Markdown) to the system share sheet through the FileProvider, then lets it go. */
@Composable
fun ExportHost(state: AppState, pages: PagesActions) {
    ImportHost(state.pages, pages)
    PdfImportHost(state.pages, pages)
    PrintHost(state.pages, pages)
    val export = state.pages.export ?: return
    val context = LocalContext.current
    LaunchedEffect(export) {
        try {
            val dir = File(context.cacheDir, "open").apply { mkdirs() }
            val file = File(dir, export.name)
            if (export.pdf) file.writeBytes(kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) { PagePdf.render(export.text) }) else file.writeText(export.text)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".files", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType(if (export.pdf) "application/pdf" else "text/markdown")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(Intent.createChooser(send, if (export.pdf) "Export as PDF" else "Export as Markdown").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            // Nothing to share with; the user can ask again.
        }
        pages.clearExport()
    }
}

/** "Save as template…": the template's name (1 to 100 characters; the page title to start with). */
@Composable
internal fun SaveTemplateDialog(d: TreeDialog.SaveTemplate, title: String, state: PagesState, pages: PagesActions) {
    var name by rememberSaveable(d.pageId) { mutableStateOf(title.takeIf { it != "Untitled" }.orEmpty()) }
    val ok = name.trim().isNotEmpty() && name.trim().length <= 100 && !state.busy
    SettingsDialog(
        title = "Save as template",
        description = "New pages can start from this page's text boxes, tasks and files.",
        onClose = { pages.close() },
        footer = {
            SettingsButton("Cancel", { pages.close() }, enabled = !state.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton("Save", { pages.saveAsTemplate(d.pageId, name) }, kind = ButtonKind.Primary, enabled = ok, modifier = Modifier.testTag("template-save"))
        },
    ) {
        SettingsField("Name", name, { name = it }, error = state.error, ime = ImeAction.Done, onDone = { if (ok) pages.saveAsTemplate(d.pageId, name) }, modifier = Modifier.testTag("template-name"))
    }
}

/** "Default template…": inherit from the parent section, no template, or one of the workspace's templates. */
@Composable
internal fun DefaultTemplateDialog(d: TreeDialog.DefaultTemplate, sectionName: String, state: PagesState, pages: PagesActions) {
    val p = pal()
    val data = state.defaults
    LaunchedEffect(d.sectionId) { pages.loadDefaults(d.sectionId) }
    SettingsDialog(
        title = "Default template",
        description = "New pages in \"$sectionName\" start from this.",
        onClose = { pages.close() },
        footer = { SettingsButton("Close", { pages.close() }, modifier = Modifier.testTag("default-close")) },
    ) {
        if (!data.loaded) {
            WText(state.error ?: "Loading…", 13f, if (state.error != null) p.danger else p.textMuted, lineHeight = 1.4f, maxLines = 3)
        } else {
            Column(Modifier.heightIn(max = 340.dp).verticalScroll(rememberScrollState())) {
                ChoiceRow("Inherit from the parent section", "inherit", data.choice, state.busy) { pages.setDefaultTemplate(d.sectionId, "inherit") }
                ChoiceRow("None (blank page)", "none", data.choice, state.busy) { pages.setDefaultTemplate(d.sectionId, "none") }
                for (t in data.templates) {
                    ChoiceRow(t.name, t.id, data.choice, state.busy) { pages.setDefaultTemplate(d.sectionId, t.id) }
                }
            }
            if (state.error != null) WText(state.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3)
        }
    }
}

@Composable
private fun ChoiceRow(label: String, value: String, current: String, busy: Boolean, onClick: () -> Unit) {
    val p = pal()
    val on = value == current
    Row(
        Modifier.fillMaxWidth().then(if (busy) Modifier else Modifier.tappable(onClick)).padding(vertical = 10.dp).testTag("default-$value"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(16.dp).border(1.5.dp, if (on) p.accent else p.borderStrong, CircleShape).padding(3.dp)
                .then(if (on) Modifier.background(p.accent, CircleShape) else Modifier),
        )
        WText(label, 14f, p.text, Modifier.padding(start = 10.dp), weight = if (on) 600 else 400)
    }
}
