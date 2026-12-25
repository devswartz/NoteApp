package com.notivelo.app.ui.pages

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import com.notivelo.app.R
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.TreeIndex
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.tappable

/** The page menu's "Move to" | "Copy to" tabs over notebooks and sections (also reached from a section's "Move to…"). */
@Composable
internal fun MoveDialog(d: TreeDialog.Move, index: TreeIndex, state: PagesState, pages: PagesActions) {
    val p = pal()
    var copy by rememberSaveable(d.id) { mutableStateOf(d.copy) }
    val name = TreeRules.nameOf(index, d.kind, d.id) ?: return
    val targets = remember(index, d.kind, d.id, copy) {
        val all = TreeRules.targets(index, d.kind, d.id)
        // A copied section lands at the top of a notebook; a copied page goes into any section.
        if (d.kind == NodeKind.Section && copy) all.filter { it.sectionId == null } else all
    }
    var filter by rememberSaveable(d.id) { mutableStateOf("") }
    val shown = remember(index, targets, filter) { TreeRules.filterTargets(index, targets, filter) }
    val here = if (d.kind == NodeKind.Page) index.page(d.id)?.sectionId else index.section(d.id)?.parentId
    SettingsDialog(
        // The page menu's "Copy to…" opens on the Copy tab: "Copy page to…" (Apple's Dialogs.swift).
        title = if (copy && d.kind == NodeKind.Page) stringResource(R.string.pageMenu_copyPageTo) else (if (copy) "Copy " else "Move ") + "\"$name\"",
        description = null,
        onClose = { pages.close() },
        footer = { SettingsButton("Cancel", { pages.close() }, enabled = !state.busy) },
    ) {
        Row(Modifier.fillMaxWidth().padding(bottom = 10.dp).background(p.bgSubtle, RoundedCornerShape(8.dp)).padding(2.dp)) {
            for ((label, isCopy) in listOf("Move to" to false, "Copy to" to true)) {
                val on = copy == isCopy
                Box(
                    Modifier.weight(1f).background(if (on) p.bgElevated else Color.Transparent, RoundedCornerShape(6.dp))
                        .tappable { copy = isCopy }.padding(vertical = 7.dp).testTag(if (isCopy) "tab-copy" else "tab-move"),
                    contentAlignment = Alignment.Center,
                ) { WText(label, 13f, if (on) p.text else p.textMuted, weight = 500) }
            }
        }
        // The web's "Filter…" box over the destinations: it narrows them to those whose path holds what is typed.
        SettingsField("Filter", filter, { filter = it }, Modifier.padding(bottom = 8.dp).testTag("move-filter"), ime = ImeAction.Done)
        Column(Modifier.heightIn(max = 320.dp).verticalScroll(rememberScrollState())) {
            var lastNotebook: String? = null
            for (t in shown) {
                if (t.notebookId != lastNotebook && t.sectionId != null) {
                    lastNotebook = t.notebookId
                    if (shown.none { it.notebookId == t.notebookId && it.sectionId == null }) {
                        WText(index.notebook(t.notebookId)?.name.orEmpty(), 12f, p.textMuted, Modifier.padding(start = 8.dp, top = 8.dp, bottom = 2.dp), weight = 600)
                    }
                }
                // Where it is now is ticked in both tabs; a page can't be moved to its own section, but it can be copied there.
                val current = t.sectionId == here && d.kind == NodeKind.Page || (d.kind == NodeKind.Section && t.sectionId == here && t.notebookId == index.section(d.id)?.notebookId)
                val enabled = t.enabled && !state.busy && !(current && !copy && d.kind == NodeKind.Page)
                MoveTargetRow(t, index, enabled, current && d.kind == NodeKind.Page) { pick(d, t, copy, pages) }
            }
        }
        if (state.error != null) WText(state.error, 13f, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3)
    }
}

/** One destination of a Move picker: a notebook or a section, dimmed when it can't be picked, ticked "current" where the thing is now. */
@Composable
internal fun MoveTargetRow(t: TreeRules.Target, index: TreeIndex, enabled: Boolean, current: Boolean, onPick: () -> Unit) {
    val p = pal()
    Row(
        Modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.45f)
            .then(if (enabled) Modifier.tappable(onPick) else Modifier)
            .padding(start = (8 + 14 * maxOf(0, t.depth - 1)).dp, top = 9.dp, bottom = 9.dp, end = 8.dp)
            .testTag("target-${t.sectionId ?: t.notebookId}"),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (t.sectionId == null) {
            LIcon(Ic.bookOpen, 15.dp, p.textMuted)
        } else {
            val color = index.section(t.sectionId)?.color
            Box(Modifier.padding(horizontal = 5.dp).background(if (color != null) parseHex(color) else p.border, RoundedCornerShape(2.dp)).padding(horizontal = 2.dp, vertical = 7.dp))
        }
        WText(t.label, 14f, p.text, Modifier.padding(start = 8.dp).weight(1f), weight = if (t.sectionId == null) 600 else 400)
        if (current) {
            WText("current", 12f, p.textMuted)
            LIcon(Ic.check, 14.dp, p.accent, Modifier.padding(start = 6.dp))
        }
    }
}

private fun pick(d: TreeDialog.Move, t: TreeRules.Target, copy: Boolean, pages: PagesActions) {
    when {
        d.kind == NodeKind.Page && copy -> t.sectionId?.let { pages.copyPage(d.id, it) }
        d.kind == NodeKind.Page -> t.sectionId?.let { pages.movePage(d.id, it) }
        copy -> pages.copySection(d.id, t.notebookId)
        else -> pages.moveSection(d.id, t.notebookId, t.sectionId)
    }
}
