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
import androidx.compose.ui.res.stringResource
import com.notivelo.app.R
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
import com.notivelo.core.TrashKind
import com.notivelo.core.TrashedTask
import java.time.Instant

private fun icon(kind: TrashKind) = when (kind) {
    TrashKind.PAGE -> Ic.fileText
    TrashKind.SECTION -> Ic.layers
    TrashKind.NOTEBOOK -> Ic.bookOpen
}

@Composable
private fun taskTitle(t: TrashedTask) = t.title.ifBlank { stringResource(R.string.trash_untitledTask) }

/** "1 subtask" / "3 subtasks" for the subtasks that went to the Trash with a task; null when it had none. */
@Composable
private fun subtasksText(t: TrashedTask): String? = when (val n = t.subtasks.toInt()) {
    0 -> null
    1 -> stringResource(R.string.trash_subtaskOne)
    else -> stringResource(R.string.trash_subtasks, n.toString())
}

/** Workspace settings > Trash (`TrashView.tsx`): each deleted page, section, notebook or task with where it was, who deleted it and how long is left; Restore, Delete forever (confirmed), Empty Trash for owners and admins. */
@Composable
fun TrashSection(state: AppState, actions: ShellActions) {
    val trash = state.account.trash
    val p = pal()
    val k = bodyScale()
    // The tree moves when something is restored or deleted: ask again for the open workspace.
    LaunchedEffect(state.workspaceId) { actions.account.loadTrash() }
    var forever by remember { mutableStateOf<TrashRow?>(null) }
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
    val rows = remember(trash.entries, trash.tasks) { TrashRules.rows(trash.entries, trash.tasks) }
    if (rows.isEmpty()) {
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
        for ((i, row) in rows.withIndex()) {
            if (i > 0) Box(Modifier.padding(vertical = 12.dp).fillMaxWidth().height(1.dp).background(p.border))
            val busy = trash.busy == TrashRules.key(row)
            val e = (row as? TrashRow.Entry)?.entry
            val name = when (row) {
                is TrashRow.Entry -> TrashRules.title(row.entry)
                is TrashRow.Task -> taskTitle(row.task)
            }
            val detail = when (row) {
                is TrashRow.Entry -> TrashRules.describe(row.entry, now)
                is TrashRow.Task -> TrashRules.describe(row.task, subtasksText(row.task), now)
            }
            Column(Modifier.testTag(if (e == null) "trash-task" else "trash-row"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
                    LIcon(if (e == null) Ic.squareCheckBig else icon(e.kind), 18.dp, p.textMuted, Modifier.padding(top = 1.dp))
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        val open = e?.kind == TrashKind.PAGE
                        WText(
                            name, 14f * k, if (open) p.accent else p.text, weight = 500, lineHeight = 1.3f,
                            modifier = if (e != null && open) Modifier.testTag("trash-open").tappable { actions.account.openTrashedPage(e.id, e.name) } else Modifier,
                        )
                        WText(detail, 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 4)
                    }
                }
                Row(Modifier.padding(start = 30.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SettingsButton(
                        if (busy) "Working…" else "Restore",
                        {
                            when (row) {
                                is TrashRow.Entry -> actions.account.restoreFromTrash(row.entry)
                                is TrashRow.Task -> actions.account.restoreTaskFromTrash(row.task)
                            }
                        },
                        enabled = trash.busy == null,
                    )
                    SettingsButton("Delete forever", { forever = row }, enabled = trash.busy == null)
                }
            }
        }
    }
    forever?.let { row ->
        val name = when (row) {
            is TrashRow.Entry -> TrashRules.title(row.entry)
            is TrashRow.Task -> taskTitle(row.task)
        }
        ConfirmDialog(
            title = "Delete “$name” forever?",
            message = when (row) {
                is TrashRow.Entry -> "It cannot be restored after this. Its tasks stay as standalone tasks."
                is TrashRow.Task -> stringResource(R.string.trash_foreverTask)
            },
            confirmLabel = "Delete forever",
            danger = true,
            onConfirm = {
                forever = null
                when (row) {
                    is TrashRow.Entry -> actions.account.deleteForever(row.entry)
                    is TrashRow.Task -> actions.account.deleteTaskForever(row.task)
                }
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
