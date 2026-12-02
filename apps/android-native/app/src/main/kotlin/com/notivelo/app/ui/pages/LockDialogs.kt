package com.notivelo.app.ui.pages

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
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

/** What the lock dialogs say (LOOK.md 4.9: the web's page menu). */
object LockRules {
    const val NOT_PRIVATE = "Only pages only you can see can be locked. Move it to a private notebook first."

    fun lockBody() = "Only you will be able to see this page, and you need your locked-notes password to open it. Set the password in Settings > Security first."

    fun removeBody() = "The page becomes an ordinary page again. Enter your locked-notes password to confirm."

    /** The server's refusal, in the web's words where it has them. */
    fun friendly(message: String?): String? = when {
        message == null -> null
        message.contains("not_private", ignoreCase = true) || message.contains("only you can see", ignoreCase = true) -> NOT_PRIVATE
        message.contains("no_lock_password", ignoreCase = true) -> "Set a locked-notes password in Settings > Security first."
        else -> message
    }
}

@Composable
internal fun LockDialog(d: TreeDialog.Lock, state: PagesState, pages: PagesActions) {
    if (d.remove) {
        PasswordDialog("Remove lock", LockRules.removeBody(), "Remove lock", state, pages) { pages.removeLock(d.pageId, it) }
    } else {
        SettingsDialog(
            title = "Lock page",
            description = LockRules.lockBody(),
            onClose = { pages.close() },
            footer = {
                SettingsButton("Cancel", { pages.close() }, enabled = !state.busy)
                Box(Modifier.padding(start = 8.dp))
                SettingsButton("Lock page", { pages.lockPage(d.pageId) }, kind = ButtonKind.Primary, enabled = !state.busy, modifier = Modifier.testTag("lock-confirm"))
            },
        ) {
            val error = LockRules.friendly(state.error)
            if (error != null) WText(error, 13f, pal().danger, lineHeight = 1.4f, maxLines = 4)
        }
    }
}

/** A dialog asking for the locked-notes password (unlock, remove a lock). */
@Composable
internal fun PasswordDialog(title: String, description: String, confirm: String, state: PagesState, pages: PagesActions, onConfirm: (String) -> Unit) {
    var password by rememberSaveable(title) { mutableStateOf("") }
    val ok = password.isNotEmpty() && !state.busy
    SettingsDialog(
        title = title,
        description = description,
        onClose = { pages.close() },
        footer = {
            SettingsButton("Cancel", { pages.close() }, enabled = !state.busy)
            Box(Modifier.padding(start = 8.dp))
            SettingsButton(confirm, { onConfirm(password) }, kind = ButtonKind.Primary, enabled = ok, modifier = Modifier.testTag("password-confirm"))
        },
    ) {
        SettingsField(
            "Locked-notes password", password, { password = it }, secret = true, error = LockRules.friendly(state.error), ime = ImeAction.Done,
            onDone = { if (ok) onConfirm(password) }, modifier = Modifier.testTag("password-field"),
        )
    }
}
