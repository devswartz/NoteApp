package com.notivelo.app.look

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cash.paparazzi.DeviceConfig
import app.cash.paparazzi.Paparazzi
import com.android.resources.Density
import com.notivelo.app.data.AppState
import com.notivelo.app.data.NoActions
import com.notivelo.app.data.Phase
import com.notivelo.app.ui.settings.AccountState
import com.notivelo.app.ui.settings.DeleteAccountCard
import com.notivelo.app.ui.settings.DeleteAccountDialog
import com.notivelo.app.ui.settings.DeletionState
import com.notivelo.app.ui.settings.LocalDialogInPlace
import com.notivelo.core.AccountDeletionPreview
import com.notivelo.core.DeletionWorkspace
import org.junit.Rule
import org.junit.Test

/**
 * Settings > Profile > Delete account with example data: the card and the confirm dialog for an account on the shared login
 * (no password field, the button to the sign-in service's page) and for a password account. The dialog's card is drawn in
 * place ([LocalDialogInPlace]). collect-shots.py puts them under shots/delete-account/; compare by eye with the web's card
 * and dialog (AccountDangerZone.tsx).
 */
class DeleteAccountShots {
    @get:Rule
    val paparazzi = Paparazzi(
        deviceConfig = DeviceConfig.PIXEL_5.copy(screenWidth = 860, screenHeight = 1400, xdpi = 320, ydpi = 320, density = Density.XHIGH, softButtons = false),
        theme = "android:Theme.Material.Light.NoActionBar",
    )

    private val workspaces = AccountDeletionPreview(
        deletedWorkspaces = listOf(DeletionWorkspace("w1", "Sample Person’s notes", hasOthers = false)),
        transferredWorkspaces = emptyList(),
        sharedOwnership = emptyList(),
        leftWorkspaces = listOf(DeletionWorkspace("w4", "Book club")),
        privateNotebooks = 2u,
    )

    private val shared = workspaces.copy(
        deleteConfirm = "shared",
        sharedDeleteUrl = "https://id.example.com/account/delete?app=notivelo",
        sharedProvider = "Notivelo account",
        blockedWorkspaces = listOf(DeletionWorkspace("w2", "Riverside Choir")),
        closingWorkspaces = listOf(DeletionWorkspace("w3", "Recipe drafts")),
    )

    private fun state(preview: AccountDeletionPreview, open: Boolean) = AppState(
        phase = Phase.SignedIn,
        preview = true,
        account = AccountState(deletion = DeletionState(open = open, preview = preview)),
    )

    /** One piece per shot: Paparazzi caps a snapshot's height, and the card with the dialog under it does not fit. */
    private fun shot(preview: AccountDeletionPreview, dialog: Boolean, mode: ThemeMode = ThemeMode.Light) = paparazzi.snapshot {
        NotiveloTheme(mode) {
            CompositionLocalProvider(LocalPhone provides true, LocalDialogInPlace provides true) {
                Column(Modifier.background(pal().bg).padding(16.dp).widthIn(max = 398.dp).fillMaxWidth()) {
                    // The dialog's card is drawn in place (on a device it is a window over the page).
                    if (dialog) DeleteAccountDialog(state(preview, open = true), NoActions)
                    else DeleteAccountCard(state(preview, open = false), NoActions)
                }
            }
        }
    }

    @Test fun shared_card() = shot(shared, dialog = false)
    @Test fun dark_shared_card() = shot(shared, dialog = false, mode = ThemeMode.Dark)
    @Test fun shared_dialog() = shot(shared, dialog = true)
    @Test fun dark_shared_dialog() = shot(shared, dialog = true, mode = ThemeMode.Dark)

    /** Shared, but the server sent no address that can be opened: the message, no button, no password field. */
    @Test fun shared_dialog_without_address() = shot(shared.copy(sharedDeleteUrl = null), dialog = true)

    /** A password account: today's card and dialog. */
    @Test fun password_card() = shot(workspaces, dialog = false)
    @Test fun password_dialog() = shot(workspaces, dialog = true)
}
