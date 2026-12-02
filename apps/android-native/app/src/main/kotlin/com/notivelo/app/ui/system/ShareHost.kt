package com.notivelo.app.ui.system

import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Phase
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.system.ShareContent
import com.notivelo.app.system.ShareIntake
import com.notivelo.app.system.SharedItem
import com.notivelo.app.ui.pages.MenuDivider
import com.notivelo.app.ui.pages.MenuItem
import com.notivelo.app.ui.pages.MenuSurface

/**
 * The share target's choice (Android share sheet > Notivelo), as Apple's share extension and Windows' share dialog:
 * "Add as task" opens quick add with the text filled in; "Save as note" makes a page in the Inbox section (or the first
 * section) with the text and link and opens it. Shown once signed in with a workspace's tree read, and not over the
 * app lock; it stays waiting until then.
 */
@Composable
fun ShareHost(state: AppState, actions: ShellActions, locked: Boolean) {
    val item = ShareIntake.pending ?: return
    if (state.phase != Phase.SignedIn || state.tree == null || locked) return
    ShareChooser(state, item, actions)
}

@Composable
internal fun ShareChooser(state: AppState, item: SharedItem, actions: ShellActions) {
    val p = pal()
    val content = ShareContent(item)
    val role = state.workspaces.firstOrNull { it.id == state.workspaceId }?.role
    val canWrite = role != "viewer"
    val close = { ShareIntake.pending = null }
    MenuSurface("Save to Notivelo", close) {
        WText(content.title, 14f, p.text, Modifier.padding(horizontal = 10.dp, vertical = 4.dp), weight = 600, maxLines = 2)
        if (!canWrite) WText("You can only view this workspace.", 13f, p.textMuted, Modifier.padding(horizontal = 10.dp, vertical = 4.dp), maxLines = 2)
        MenuDivider()
        MenuItem("Add as task", Ic.squareCheck, "share-task", enabled = canWrite) {
            close()
            actions.newTaskFrom(content.quickAdd)
        }
        MenuItem("Save as note", Ic.filePlus, "share-note", enabled = canWrite) {
            close()
            actions.saveSharedNote(content.title, content.bodyJson)
        }
        MenuItem("Cancel", Ic.x, "share-cancel") { close() }
    }
}
