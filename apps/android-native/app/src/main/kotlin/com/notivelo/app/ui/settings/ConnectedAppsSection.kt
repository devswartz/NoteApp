package com.notivelo.app.ui.settings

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
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.core.ConnectedApp

/** Connected apps (`ConnectedApps.tsx`): each AI assistant with what it may do and when it was used, and Revoke (confirmed). */
@Composable
internal fun ConnectedAppsSection(state: AppState, actions: ShellActions) {
    val c = state.account.connected
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(Unit) { actions.account.loadConnectedApps() }
    var revoking by remember { mutableStateOf<ConnectedApp?>(null) }
    if (!c.loaded) {
        SettingsCard {
            WText(if (c.failed) "Could not load the connected apps." else "Loading…", 14f * k, p.textMuted)
            if (c.failed) {
                Box(Modifier.padding(top = 12.dp))
                SettingsButton("Try again", actions.account::loadConnectedApps)
            }
        }
        return
    }
    if (c.apps.isEmpty()) {
        SettingsCard {
            WText(
                "No apps are connected. When you connect an AI assistant such as ChatGPT or Claude to your account, it appears here.",
                13f * k, p.textMuted, lineHeight = 1.45f, maxLines = 4,
            )
        }
        return
    }
    SettingsCard {
        for ((i, app) in c.apps.withIndex()) {
            if (i > 0) RowGap()
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                LIcon(Ic.plug, 18.dp, p.textMuted)
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    WText(app.name, 14f * k, p.text, weight = 500, lineHeight = 1.3f, maxLines = 2)
                    WText(ConnectedAppRules.scopeText(app.scopes), 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 2)
                    WText(ConnectedAppRules.line(app), 13f * k, p.textMuted, lineHeight = 1.4f, maxLines = 2)
                }
                SettingsButton("Revoke", { revoking = app }, kind = ButtonKind.Danger, enabled = c.busyId == null)
            }
        }
        Box(Modifier.padding(top = 14.dp))
        WText("App names are provided by the apps themselves. Revoke anything you don’t recognise.", 13f * k, p.textMuted, lineHeight = 1.45f, maxLines = 3)
    }
    revoking?.let { app ->
        ConfirmDialog(
            title = "Disconnect “${app.name}”?",
            message = "It loses access to your notes straight away. To use it again you’ll have to connect it again.",
            confirmLabel = "Revoke",
            danger = true,
            onConfirm = {
                revoking = null
                actions.account.disconnectApp(app)
            },
            onClose = { revoking = null },
        )
    }
}

/** The web's confirm dialog: a title, a message, Cancel and the confirming button (red when [danger]). */
@Composable
internal fun ConfirmDialog(title: String, message: String, confirmLabel: String, danger: Boolean, onConfirm: () -> Unit, onClose: () -> Unit) {
    SettingsDialog(
        title = title,
        description = message,
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(confirmLabel, onConfirm, kind = if (danger) ButtonKind.Danger else ButtonKind.Primary)
        },
        onEnter = onConfirm,
    ) { Box(Modifier.height(0.dp)) }
}
