package com.notivelo.app.ui.workspace

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.MemberRules
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.WorkspaceIcon
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.ConfirmDialog
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsCard
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField

/** Workspace settings > General (`WorkspaceSection`): the name (owners and admins rename), your role, Leave, and the owner's Delete danger zone. */
@Composable
fun WorkspaceGeneralSection(state: AppState, actions: ShellActions) {
    val ws = state.workspace ?: return
    val p = pal()
    val k = if (LocalPhone.current) 15f / 14f else 1f
    val admin = state.account.workspace
    val canRename = WorkspaceRules.canRename(ws.role)
    var name by rememberSaveable(ws.id, ws.name) { mutableStateOf(ws.name) }
    var leaving by rememberSaveable { mutableStateOf(false) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    // Whether Leave is offered here (the core's membership policy: not in a personal workspace, for instance).
    LaunchedEffect(ws.id) { actions.loadMemberPolicy(ws.id) }
    val canLeave = MemberRules.canLeave(state.memberPolicies[ws.id])
    // A call that went through closes its dialog.
    LaunchedEffect(admin.done) {
        leaving = false
        deleting = false
    }
    SettingsCard {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Bottom) {
            WorkspaceIcon(ws.id, 40.dp)
            SettingsField(
                "Workspace name", name, { name = it }, modifier = Modifier.weight(1f), enabled = canRename && !admin.busy,
                ime = ImeAction.Done, onDone = { if (WorkspaceRules.renameChanges(ws.name, name)) actions.account.renameWorkspace(ws.id, name) },
            )
        }
        if (canRename) {
            Box(Modifier.padding(top = 12.dp))
            SettingsButton("Rename", { actions.account.renameWorkspace(ws.id, name) }, enabled = WorkspaceRules.renameChanges(ws.name, name) && !admin.busy)
        }
        androidx.compose.foundation.layout.Spacer(Modifier.padding(top = 12.dp))
        WText("Your role: ${MemberRules.label(ws.role)} — ${MemberRules.help(ws.role)}", 13f * k, p.textMuted, lineHeight = 1.45f, maxLines = 3)
    }
    SettingsCard(title = WorkspaceIconText.TITLE, description = WorkspaceIconText.help(canRename)) {
        val look = state.workspaceLooks[ws.id]
        androidx.compose.runtime.key(ws.id) {
            WorkspaceIconPicker(look?.icon, look?.color, canRename, actions.account::workspaceEmojiIcon) { icon, color ->
                actions.account.setWorkspaceLook(ws.id, icon, color)
            }
        }
    }
    BackupCard(state, actions)
    if (canLeave) {
        SettingsCard(title = "Leave workspace", description = "You lose access to everything in it unless someone invites you again. The last owner can’t leave: make someone else an owner first.") {
            SettingsButton("Leave workspace…", { leaving = true }, kind = ButtonKind.Danger, icon = Ic.logOut)
        }
    }
    if (WorkspaceRules.canDelete(ws.role)) {
        SettingsCard(
            title = "Danger zone", danger = true,
            description = "Deleting a workspace removes every notebook, page and task in it for everyone. This can’t be undone.",
        ) {
            SettingsButton("Delete workspace", { deleting = true }, kind = ButtonKind.Danger, icon = Ic.trash)
        }
    }
    if (leaving) {
        ConfirmDialog(
            title = "Leave “${ws.name}”?",
            message = "You lose access to everything in it unless someone invites you again.",
            confirmLabel = "Leave",
            danger = true,
            onConfirm = { actions.account.leaveWorkspace(ws.id) },
            onClose = { leaving = false },
        )
    }
    if (deleting) DeleteWorkspaceDialog(ws.name, admin.busy, admin.error, { actions.account.deleteWorkspace(ws.id) }) { deleting = false }
}

/** The web's prompt: type the workspace's name to confirm. */
@Composable
private fun DeleteWorkspaceDialog(name: String, busy: Boolean, error: String?, onDelete: () -> Unit, onClose: () -> Unit) {
    var typed by rememberSaveable { mutableStateOf("") }
    val ok = WorkspaceRules.confirmsDelete(typed, name) && !busy
    SettingsDialog(
        title = "Delete this workspace?",
        description = "This deletes every notebook, page and task in it, for everyone. It can’t be undone. Type the workspace name (“$name”) to confirm.",
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose, enabled = !busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton("Delete workspace", onDelete, kind = ButtonKind.Danger, enabled = ok)
        },
    ) {
        SettingsField("Workspace name", typed, { typed = it }, enabled = !busy, error = error, ime = ImeAction.Done, onDone = { if (ok) onDelete() })
    }
}

/** The workspace menu's "New workspace": a name, Create. Open while the account state says so. */
@Composable
fun NewWorkspaceDialog(state: AppState, actions: ShellActions) {
    val admin = state.account.workspace
    if (!admin.creating) return
    var name by rememberSaveable { mutableStateOf("") }
    var icon by rememberSaveable { mutableStateOf<String?>(null) }
    var color by rememberSaveable { mutableStateOf<String?>(null) }
    val create = { actions.account.createWorkspaceWithLook(name, icon, color) }
    val close = { actions.account.newWorkspaceDialog(false) }
    SettingsDialog(
        title = "New team workspace",
        description = null,
        onClose = { if (!admin.busy) close() },
        footer = {
            SettingsButton("Cancel", { close() }, enabled = !admin.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton("Create", { create() }, kind = ButtonKind.Primary, enabled = WorkspaceRules.nameOk(name) && !admin.busy)
        },
    ) {
        SettingsField(
            "Name", name, { name = it }, enabled = !admin.busy, error = admin.error,
            ime = ImeAction.Done, onDone = { if (WorkspaceRules.nameOk(name) && !admin.busy) create() },
        )
        WText(WorkspaceIconText.TITLE, 13f * (if (LocalPhone.current) 15f / 14f else 1f), pal().text, Modifier.padding(top = 14.dp, bottom = 6.dp), weight = 500, lineHeight = 1.3f)
        WorkspaceIconPicker(icon, color, !admin.busy, actions.account::workspaceEmojiIcon) { i, c ->
            icon = i
            color = c
        }
    }
}
