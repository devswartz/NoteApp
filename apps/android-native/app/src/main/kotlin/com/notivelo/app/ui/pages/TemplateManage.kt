package com.notivelo.app.ui.pages

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.tappable
import com.notivelo.core.TemplateInfo

/** What a template row says under its name: its tasks and files (the server copies them to the new page). */
fun templateDetail(t: TemplateInfo): String {
    val parts = ArrayList<String>()
    val tasks = t.taskCount.toInt()
    val files = t.fileCount.toInt()
    if (tasks > 0) parts += if (tasks == 1) "1 task" else "$tasks tasks"
    if (files > 0) parts += if (files == 1) "1 file" else "$files files"
    if (t.visibility == "private") parts += "private"
    return parts.joinToString(" · ")
}

/** "New page from template": the workspace's saved templates; a tap makes the page and fills it. */
@Composable
internal fun NewFromTemplateDialog(d: TreeDialog.NewFromTemplate, sectionName: String, state: PagesState, pages: PagesActions) {
    val p = pal()
    LaunchedEffect(d.sectionId) { pages.loadTemplateList() }
    val list = state.templateList
    SettingsDialog(
        title = "New page from template",
        description = "A new page in \"$sectionName\" that starts from a saved template, with its tasks.",
        onClose = { pages.close() },
        footer = { SettingsButton("Cancel", { pages.close() }, enabled = !state.busy, modifier = Modifier.testTag("from-template-cancel")) },
    ) {
        when {
            list == null -> WText(state.error ?: "Loading…", 13f, if (state.error != null) p.danger else p.textMuted, lineHeight = 1.4f, maxLines = 3)
            list.isEmpty() -> WText("No saved templates yet. Use \"Save as template…\" on a page.", 13f, p.textMuted, lineHeight = 1.4f, maxLines = 3)
            else -> Column(Modifier.heightIn(max = 340.dp).verticalScroll(rememberScrollState())) {
                for (t in list) {
                    Row(
                        Modifier.fillMaxWidth().then(if (state.busy) Modifier else Modifier.tappable { pages.newPageFromTemplate(d.sectionId, t.id) }).padding(vertical = 10.dp).testTag("from-template-${t.id}"),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        WText(t.icon ?: "📋", 18f, p.text, Modifier.padding(end = 10.dp), lineHeight = 1.2f)
                        Column(Modifier.weight(1f)) {
                            WText(t.name, 14f, p.text, lineHeight = 1.3f, maxLines = 1)
                            val detail = templateDetail(t)
                            if (detail.isNotEmpty()) WText(detail, 12f, p.textMuted, lineHeight = 1.3f, maxLines = 1)
                        }
                    }
                }
            }
        }
        if (state.error != null && list != null) WText(state.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3)
    }
}

/** "Manage templates": rename or delete a saved template (its creator or a workspace admin). */
@Composable
internal fun ManageTemplatesDialog(state: PagesState, pages: PagesActions) {
    val p = pal()
    LaunchedEffect(Unit) { pages.loadTemplateList() }
    val list = state.templateList
    var editing by rememberSaveable { mutableStateOf<String?>(null) }
    var name by rememberSaveable { mutableStateOf("") }
    var deleting by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsDialog(
        title = "Manage templates",
        description = "Rename or delete the workspace's saved templates. Pages made from a template are not changed.",
        onClose = { pages.close() },
        footer = { SettingsButton("Close", { pages.close() }, modifier = Modifier.testTag("manage-templates-close")) },
    ) {
        when {
            list == null -> WText(state.error ?: "Loading…", 13f, if (state.error != null) p.danger else p.textMuted, lineHeight = 1.4f, maxLines = 3)
            list.isEmpty() -> WText("No saved templates.", 13f, p.textMuted, lineHeight = 1.4f)
            else -> Column(Modifier.heightIn(max = 360.dp).verticalScroll(rememberScrollState())) {
                for (t in list) {
                    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("manage-template-${t.id}")) {
                        if (editing == t.id) {
                            SettingsField("Name", name, { name = it }, ime = ImeAction.Done, onDone = { pages.renameTemplate(t.id, name); editing = null }, modifier = Modifier.testTag("template-rename-field"))
                            Row(Modifier.padding(top = 8.dp)) {
                                SettingsButton("Save", { pages.renameTemplate(t.id, name); editing = null }, kind = ButtonKind.Primary, enabled = name.trim().isNotEmpty() && name.trim().length <= 100 && !state.busy, modifier = Modifier.testTag("template-rename-save"))
                                Box(Modifier.padding(start = 8.dp))
                                SettingsButton("Cancel", { editing = null })
                            }
                        } else {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                WText(t.icon ?: "📋", 18f, p.text, Modifier.padding(end = 10.dp), lineHeight = 1.2f)
                                Column(Modifier.weight(1f)) {
                                    WText(t.name, 14f, p.text, lineHeight = 1.3f, maxLines = 1)
                                    val detail = templateDetail(t)
                                    if (detail.isNotEmpty()) WText(detail, 12f, p.textMuted, lineHeight = 1.3f, maxLines = 1)
                                }
                                if (t.canManage) {
                                    if (deleting == t.id) {
                                        SettingsButton("Delete", { pages.deleteTemplate(t.id); deleting = null }, kind = ButtonKind.Danger, enabled = !state.busy, modifier = Modifier.testTag("template-delete-confirm"))
                                        Box(Modifier.padding(start = 6.dp))
                                        SettingsButton("Keep", { deleting = null })
                                    } else {
                                        SettingsButton("Rename", { editing = t.id; name = t.name }, modifier = Modifier.testTag("template-rename"))
                                        Box(Modifier.padding(start = 6.dp))
                                        SettingsButton("Delete…", { deleting = t.id }, modifier = Modifier.testTag("template-delete"))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        if (state.error != null && list != null) WText(state.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3)
    }
}
