package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.hairline
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.ConfirmDialog
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsDialog
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.tappable
import com.notivelo.core.InviteInfo

/** The workspace menu's "Join with invite link": paste the link (or token) from the email, see what it is for, then Join. */
@Composable
fun JoinInviteDialog(state: AppState, actions: ShellActions) {
    val j = state.extras.join ?: return
    val x = actions.extras
    val info = j.info
    SettingsDialog(
        title = "Join with an invite link",
        description = null,
        onClose = { x.closeJoin() },
        footer = {
            SettingsButton("Cancel", { x.closeJoin() }, enabled = !j.busy)
            Box(Modifier.padding(start = 8.dp))
            if (info != null) {
                SettingsButton(JoinText.confirmLabel(info, j.busy), { x.acceptInvite() }, kind = ButtonKind.Primary, enabled = !j.busy && !info.expired)
            } else {
                SettingsButton(if (j.busy) "Looking…" else "Continue", { x.lookUpInvite() }, kind = ButtonKind.Primary, enabled = !j.busy && j.text.isNotBlank())
            }
        },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            if (info != null) {
                InviteBox(info)
            } else {
                SettingsField(
                    "Invite link", j.text, x::setJoinText, enabled = !j.busy, hint = "Paste the link from your email",
                    keyboardType = KeyboardType.Uri, ime = ImeAction.Go, onDone = { x.lookUpInvite() },
                )
            }
            if (j.error != null) WText(j.error, 13f, pal().danger, lineHeight = 1.4f, maxLines = 4)
        }
    }
}

@Composable
private fun InviteBox(i: InviteInfo) {
    val p = pal()
    val shape = RoundedCornerShape(8.dp)
    Column(
        Modifier.fillMaxWidth().background(p.bgSubtle, shape).border(1.dp, p.border, shape).padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        WText(JoinText.headline(i), 14f, p.text, weight = 500, lineHeight = 1.4f, maxLines = 3)
        WText(JoinText.detail(i), 13f, p.text2, lineHeight = 1.4f, maxLines = 3)
        WText("Sent to ${i.email}. Only that account can accept it.", 12.5f, p.textMuted, lineHeight = 1.4f, maxLines = 3)
        if (i.expired) WText("This invite has expired. Ask for a new one.", 13f, p.danger, lineHeight = 1.4f, maxLines = 2)
    }
}

/**
 * "Shared with me" (`SharedWithMe.tsx`): the pages shared with you one by one, with the workspace they live in and a
 * remove button (your own share ends). Nothing is drawn while there are none. Phone: a group on the Notes screen; tablet: a sidebar group.
 */
@Composable
fun SharedWithMeGroup(state: AppState, actions: ShellActions, phone: Boolean, onOpen: () -> Unit = {}) {
    val list = state.extras.shared
    if (list.isEmpty()) return
    val p = pal()
    var removing by remember { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth().padding(top = if (phone) 22.dp else 12.dp)) {
        if (phone) {
            WText("Shared with me", 15f, p.text, weight = 700, lineHeight = 1.45f)
            Spacer(Modifier.height(4.dp))
        } else {
            Row(Modifier.padding(start = 18.dp).height(26.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                LIcon(Ic.users, 12.dp, p.textMuted)
                WText("SHARED WITH ME", 11.5f, p.textMuted, weight = 600, tracking = 0.04f)
            }
        }
        Column(Modifier.fillMaxWidth().then(if (phone) Modifier.hairline(p.border, top = true) else Modifier)) {
            for (e in list) {
                Row(
                    Modifier.fillMaxWidth().height(if (phone) 44.dp else 30.dp).then(if (phone) Modifier.hairline(p.border) else Modifier)
                        .tappable { actions.openPage(e.id); onOpen() }
                        .padding(start = if (phone) 12.dp else 22.dp, end = if (phone) 4.dp else 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    val icon = e.icon
                    if (!icon.isNullOrEmpty()) WText(icon, if (phone) 16f else 14f, p.text) else LIcon(Ic.fileText, 15.dp, p.textMuted)
                    WText(e.title.ifEmpty { "Untitled" }, if (phone) 16f else 13.5f, p.text, Modifier.weight(1f, fill = false))
                    if (e.workspaceId != state.workspaceId) WText(e.workspaceName, 12f, p.textMuted, Modifier.weight(1f, fill = false))
                    Spacer(Modifier.weight(1f))
                    Box(Modifier.size(if (phone) 36.dp else 24.dp).tappable { removing = e.id }, contentAlignment = Alignment.Center) { LIcon(Ic.x, 13.dp, p.textMuted) }
                }
            }
        }
    }
    removing?.let { id ->
        ConfirmDialog(
            "Remove this page from Shared with me?", "You will lose access until it is shared with you again.", "Remove", true,
            { removing = null; actions.extras.removeShared(id) }, { removing = null },
        )
    }
}
