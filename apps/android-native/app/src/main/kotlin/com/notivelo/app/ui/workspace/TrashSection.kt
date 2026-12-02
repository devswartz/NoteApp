package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import com.notivelo.app.ui.tappable
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.ConfirmDialog
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsCard
import com.notivelo.app.ui.settings.bodyScale
import com.notivelo.core.TrashEntry
import com.notivelo.core.TrashKind
import java.time.Instant

private fun icon(kind: TrashKind) = when (kind) {
    TrashKind.PAGE -> Ic.fileText
    TrashKind.SECTION -> Ic.layers
    TrashKind.NOTEBOOK -> Ic.bookOpen
}

/** Workspace settings > Trash (`TrashView.tsx`): each deleted page, section or notebook with where it was, who deleted it and how long is left; Restore, Delete forever (confirmed), Empty Trash for owners and admins. */
@Composable
fun TrashSection(state: AppState, actions: ShellActions) {
    val trash = state.account.trash
    val p = pal()
    val k = bodyScale()
    // The tree moves when something is restored or deleted: ask again for the open workspace.
    LaunchedEffect(state.workspaceId) { actions.account.loadTrash() }
    var forever by remember { mutableStateOf<TrashEntry?>(null) }
    var emptying by remember { mutableStateOf(false) }
    val mine = trash.workspaceId == state.workspaceId
    if (!mine || !trash.loaded) {
        SettingsCard {
            WText(if (mine && trash.failed) "Could not load the Trash." else "Loading…", 14f * k, p.textMuted)
            if (mine && trash.failed) {
                Box(Modifier.padding(top = 12.dp))
                SettingsButton("Try again", actions.account::loadTrash)
            }
        }
        return
    }
    val role = state.workspace?.role
    if (trash.entries.isEmpty()) {
        SettingsCard { WText("Nothing in the Trash.", 14f * k, p.textMuted) }
        return
    }
    if (TrashRules.canEmpty(role)) {
        Row(Modifier.fillMaxWidth().padding(bottom = 16.dp), horizontalArrangement = Arrangement.End) {
            SettingsButton("Empty Trash", { emptying = true }, enabled = trash.busy == null)
        }
    }
    val now = Instant.now()
    SettingsCard {
        for ((i, e) in trash.entries.withIndex()) {
            if (i > 0) Box(Modifier.padding(vertical = 12.dp).fillMaxWidth().height(1.dp).background(p.border))
            val busy = trash.busy == TrashRules.key(e)
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                    LIcon(icon(e.kind), 18.dp, p.textMuted, Modifier.padding(top = 1.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        val open = e.kind == TrashKind.PAGE
                        WText(
                            TrashRules.title(e), 14f * k, if (open) p.accent else p.text, weight = 500, lineHeight = 1.3f,
                            modifier = if (open) Modifier.testTag("trash-open").tappable { actions.account.openTrashedPage(e.id, e.name) } else Modifier,
                        )
                        WText(TrashRules.describe(e, now), 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 4)
                    }
                }
                Row(Modifier.padding(start = 30.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SettingsButton(if (busy) "Working…" else "Restore", { actions.account.restoreFromTrash(e) }, enabled = trash.busy == null)
                    SettingsButton("Delete forever", { forever = e }, enabled = trash.busy == null)
                }
            }
        }
    }
    forever?.let { e ->
        ConfirmDialog(
            title = "Delete “${TrashRules.title(e)}” forever?",
            message = "It cannot be restored after this. Its tasks stay as standalone tasks.",
            confirmLabel = "Delete forever",
            danger = true,
            onConfirm = {
                forever = null
                actions.account.deleteForever(e)
            },
            onClose = { forever = null },
        )
    }
    if (emptying) {
        ConfirmDialog(
            title = "Empty the Trash?",
            message = "Everything in it is deleted forever. Its tasks stay as standalone tasks.",
            confirmLabel = "Empty Trash",
            danger = true,
            onConfirm = {
                emptying = false
                actions.account.emptyTrash()
            },
            onClose = { emptying = false },
        )
    }
}
