package com.notivelo.app.ui.share

import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.LocalNow
import com.notivelo.app.ui.pages.PagesActions
import com.notivelo.app.ui.relativeTime
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.core.PageVersion

/** What a version row says about how it was saved (the web's version list). */
object HistoryRules {
    fun reasonLabel(v: PageVersion) = when (v.reason) {
        "manual" -> "Saved"
        "restore" -> "Before restore"
        else -> "Auto-saved"
    }

    /** "Before restore" versions are how a restore is undone; the newest version is the page as it is. */
    fun canRestore(index: Int) = index > 0

    fun authorName(v: PageVersion, names: Map<String, String>, meId: String?): String? =
        v.authorId?.let { if (it == meId) "you" else names[it] }

    fun restoreNotice() = "Version restored. The page as it was is in Version history."
}

/** Version history: the saved versions of the page, newest first, with Restore (confirmed). */
@Composable
fun HistoryDialog(pageId: String, title: String, state: AppState, pages: PagesActions) {
    val p = pal()
    val h = state.pages.history
    val history = pages.history
    LaunchedEffect(pageId) { history.load(pageId) }
    var confirming by rememberSaveable(pageId) { mutableStateOf<String?>(null) }
    val names = state.members.associate { it.id to it.name }
    val now = LocalNow.current
    SettingsDialog(
        title = "Version history",
        description = "\"$title\"",
        onClose = { pages.close() },
        footer = { SettingsButton("Close", { pages.close() }, modifier = Modifier.testTag("history-close")) },
    ) {
        Column(Modifier.heightIn(max = 420.dp).verticalScroll(rememberScrollState())) {
            when {
                h.failed -> WText(h.error ?: "Could not load the versions.", 13f, p.danger, lineHeight = 1.4f, maxLines = 3)
                !h.loaded -> WText("Loading…", 13f, p.textMuted)
                h.versions.isEmpty() -> WText("No earlier versions yet. They are saved as the page is edited.", 13f, p.textMuted, lineHeight = 1.45f, maxLines = 3)
                else -> h.versions.forEachIndexed { i, v ->
                    Column(Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("version-${v.id}")) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                WText(relativeTime(v.at, now), 14f, p.text, weight = 500)
                                val who = HistoryRules.authorName(v, names, state.user?.id)
                                WText(HistoryRules.reasonLabel(v) + (who?.let { " by $it" } ?: ""), 12.5f, p.textMuted)
                            }
                            if (HistoryRules.canRestore(i) && confirming != v.id) {
                                SettingsButton("Restore", { confirming = v.id }, enabled = h.busy == null, modifier = Modifier.testTag("restore-${v.id}"))
                            }
                        }
                        if (confirming == v.id) {
                            WText("Restore this version? The page as it is now is saved first, so you can undo it.", 13f, p.text2, Modifier.padding(top = 6.dp), lineHeight = 1.4f, maxLines = 4)
                            Row(Modifier.padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                SettingsButton("Cancel", { confirming = null }, enabled = h.busy == null)
                                SettingsButton("Restore", { history.restore(v.id); confirming = null }, kind = ButtonKind.Primary, enabled = h.busy == null, modifier = Modifier.testTag("restore-confirm"))
                            }
                        }
                    }
                }
            }
            if (h.error != null && h.loaded) WText(h.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3)
            Box(Modifier.padding(top = 2.dp))
        }
    }
}
