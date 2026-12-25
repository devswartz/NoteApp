package com.notivelo.app.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import com.notivelo.app.R
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.SigningOut
import com.notivelo.app.ui.settings.ConfirmDialog

/** Signing out with changes the server doesn't have: "Syncing your changes…" while they are sent, then the question when some are left. */
@Composable
internal fun SignOutHost(step: SigningOut?, actions: ShellActions, modifier: Modifier = Modifier) {
    when (step) {
        null -> {}
        SigningOut.Syncing -> NotYetToast(stringResource(R.string.signOut_syncing), onDismiss = {}, modifier = modifier)
        is SigningOut.Unsynced -> ConfirmDialog(
            title = if (step.count == 1) stringResource(R.string.signOut_unsynced_titleOne) else stringResource(R.string.signOut_unsynced_title, step.count.toString()),
            message = stringResource(R.string.signOut_unsynced_message) +
                if (step.locked) " " + stringResource(R.string.signOut_unsynced_locked) else "",
            confirmLabel = stringResource(R.string.signOut_unsynced_confirm),
            danger = true,
            onConfirm = actions::confirmSignOut,
            onClose = actions::cancelSignOut,
        )
    }
}
