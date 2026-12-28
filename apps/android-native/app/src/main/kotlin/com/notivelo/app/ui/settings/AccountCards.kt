package com.notivelo.app.ui.settings

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.foundation.focusable
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.core.content.FileProvider
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import java.io.File

/** Settings > Profile, under the profile and sign-out cards: Password, Your data, and the Delete account danger zone. */
@Composable
internal fun AccountCards(state: AppState, actions: ShellActions) {
    PasswordCard(state, actions)
    DataCard(state, actions)
    DeleteAccountCard(state, actions)
}

@Composable
private fun PasswordCard(state: AppState, actions: ShellActions) {
    val pw = state.account.password
    // A change that went through empties the form (the counter moves).
    var current by rememberSaveable(pw.changes) { mutableStateOf("") }
    var next by rememberSaveable(pw.changes) { mutableStateOf("") }
    var confirm by rememberSaveable(pw.changes) { mutableStateOf("") }
    val problem = PasswordRules.error(next, confirm)
    val ready = PasswordRules.canSubmit(current, next, confirm) && !pw.busy
    SettingsCard(title = "Password", description = "Changing it signs you out on every other device.") {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(16.dp)) {
            SettingsField("Current password", current, { current = it }, secret = true, enabled = !pw.busy)
            SettingsField("New password", next, { next = it }, secret = true, enabled = !pw.busy)
            SettingsField(
                "Confirm new password", confirm, { confirm = it }, secret = true, enabled = !pw.busy,
                error = problem ?: pw.error, ime = ImeAction.Done, onDone = { if (ready) actions.account.changePassword(current, next) },
            )
        }
        CardFooter {
            SettingsButton("Change password", { actions.account.changePassword(current, next) }, kind = ButtonKind.Primary, enabled = ready)
        }
    }
}

@Composable
private fun DataCard(state: AppState, actions: ShellActions) {
    val export = state.account.export
    val context = LocalContext.current
    // The zip is ready: write it to the cache and hand it to the system's share sheet, then let it go.
    LaunchedEffect(export.file) {
        val f = export.file ?: return@LaunchedEffect
        try {
            val dir = File(context.cacheDir, "open").apply { mkdirs() }
            val file = File(dir, f.name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "notivelo-data.zip" })
            file.writeBytes(f.bytes)
            val uri = FileProvider.getUriForFile(context, context.packageName + ".files", file)
            val send = Intent(Intent.ACTION_SEND)
                .setType("application/zip")
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            context.startActivity(Intent.createChooser(send, "Export my data").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (e: Exception) {
            // Nothing to share with; the user can ask again.
        }
        actions.account.clearExport()
    }
    SettingsCard(title = "Your data") {
        SettingRow(
            "Export my data",
            "A .zip with your profile, every page you can open (as Markdown), files you uploaded, your tasks, your comments and your notification settings.",
        ) {
            SettingsButton(if (export.busy) "Preparing…" else "Export my data", actions.account::exportMyData, icon = Ic.download, enabled = !export.busy)
        }
    }
}

@Composable
internal fun DeleteAccountCard(state: AppState, actions: ShellActions) {
    val p = pal()
    val k = bodyScale()
    val del = state.account.deletion
    // An account on the shared login reads differently (the web's introShared, How: and Refused:), so the card asks the server.
    LaunchedEffect(Unit) { actions.account.loadDeletionPreview() }
    val shared = del.step.isShared
    val provider = sharedProvider(del)
    SettingsCard(
        title = "Delete account",
        description = if (shared) stringResource(R.string.account_delete_introShared, stringResource(R.string.app_name), provider)
        else "Permanently deletes your Notivelo account. This can’t be undone, and we can’t recover it for you.",
        danger = true,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Consequence("Deleted:", " your sign-in, your private notebooks with their pages, tasks, comments and files, your private tasks, reminders, notifications and devices, and any invitations you sent or received.")
            Consequence("Stays:", " what you shared with others in workspaces that continue: pages, tasks, comments and files. They show “Deleted user” as the author, and tasks assigned to you become unassigned.")
            if (shared) {
                Consequence(stringResource(R.string.account_delete_sharedHowLabel), " " + stringResource(R.string.account_delete_sharedHowText, provider))
                val refused = del.preview?.blockedWorkspaces.orEmpty().map { it.name }
                Consequence(
                    stringResource(R.string.account_delete_sharedOwnerLabel),
                    " " + stringResource(R.string.account_delete_sharedOwnerText) +
                        if (refused.isEmpty()) "" else " " + stringResource(R.string.account_delete_sharedOwnerNames, DeletionText.names(refused)),
                )
            }
        }
        androidx.compose.foundation.layout.Box(Modifier.padding(top = 12.dp))
        SettingsButton("Delete account…", actions.account::openDeleteAccount, kind = ButtonKind.Danger, icon = Ic.trash)
    }
    if (del.open) DeleteAccountDialog(state, actions)
}

/** What the server calls the shared account ("Notivelo account" when it didn't say). */
@Composable
private fun sharedProvider(del: DeletionState): String =
    del.preview?.sharedProvider?.takeIf { it.isNotBlank() } ?: stringResource(R.string.account_delete_sharedProvider)

@Composable
private fun Consequence(head: String, rest: String) {
    val p = pal()
    val k = bodyScale()
    Row {
        androidx.compose.material3.Text(
            androidx.compose.ui.text.buildAnnotatedString {
                pushStyle(androidx.compose.ui.text.SpanStyle(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold, color = p.text))
                append(head)
                pop()
                append(rest)
            },
            color = p.textMuted,
            style = com.notivelo.app.look.WebType.style(13f * k, 400, 1.45f),
        )
    }
}

@Composable
internal fun DeleteAccountDialog(state: AppState, actions: ShellActions) {
    val del = state.account.deletion
    val p = pal()
    val k = bodyScale()
    var password by rememberSaveable { mutableStateOf("") }
    val step = del.step
    val provider = sharedProvider(del)
    val app = stringResource(R.string.app_name)
    val uriHandler = androidx.compose.ui.platform.LocalUriHandler.current
    SettingsDialog(
        title = if (step.isShared) stringResource(R.string.account_delete_dialogTitleShared) else "Delete your account?",
        description = if (step.isShared) stringResource(R.string.account_delete_dialogShared, provider, app)
        else "This permanently deletes your Notivelo account and everything listed above. Enter your password to confirm.",
        onClose = actions.account::closeDeleteAccount,
        footer = {
            SettingsButton("Cancel", actions.account::closeDeleteAccount, enabled = !del.busy)
            when (step) {
                // The server's page for the shared account, in the system browser; nothing is deleted here.
                is DeleteStep.Shared -> {
                    androidx.compose.foundation.layout.Spacer(Modifier.padding(start = 8.dp))
                    SettingsButton(
                        stringResource(R.string.account_delete_sharedButton, provider),
                        {
                            try {
                                uriHandler.openUri(step.url)
                            } catch (e: Exception) {
                                // No browser to open it with; the dialog closes and the account is untouched.
                            }
                            actions.account.closeDeleteAccount()
                        },
                        kind = ButtonKind.Danger,
                    )
                }
                DeleteStep.SharedUnavailable -> Unit
                DeleteStep.Password -> {
                    androidx.compose.foundation.layout.Spacer(Modifier.padding(start = 8.dp))
                    SettingsButton("Delete my account", { actions.account.deleteAccount(password) }, kind = ButtonKind.Danger, enabled = password.isNotEmpty() && !del.busy)
                }
            }
        },
    ) {
        // The web's order: deleted for everyone, deleted with the account, closed with it, then the rest.
        val text = del.preview?.let { DeletionText.lines(it) }.orEmpty()
        val everyone = if (del.preview?.let { DeletionText.forEveryone(it) }.orEmpty().isEmpty()) 0 else 1
        val alone = del.preview?.let { DeletionText.alone(it) }.orEmpty()
        val closing = del.preview?.closingWorkspaces.orEmpty().map { it.name }
        val lines = buildList {
            addAll(text.take(everyone))
            if (alone.isNotEmpty()) {
                add(stringResource(R.string.account_delete_wsDeletedAloneLabel) to " " + stringResource(R.string.account_delete_wsDeletedAloneText, DeletionText.names(alone)))
            }
            if (closing.isNotEmpty()) {
                add(stringResource(R.string.account_delete_wsClosingLabel) to " " + stringResource(R.string.account_delete_wsClosingText, DeletionText.names(closing)))
            }
            addAll(text.drop(everyone))
        }
        if (lines.isNotEmpty()) {
            Column(Modifier.padding(bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for ((head, rest) in lines) Consequence(head, rest)
            }
        }
        when (step) {
            DeleteStep.Password -> SettingsField(
                "Password", password, { password = it }, secret = true, enabled = !del.busy, error = del.error,
                ime = ImeAction.Done, onDone = { if (password.isNotEmpty() && !del.busy) actions.account.deleteAccount(password) },
            )
            DeleteStep.SharedUnavailable -> androidx.compose.material3.Text(
                stringResource(R.string.account_delete_sharedUnavailable, provider, app),
                color = p.danger,
                style = com.notivelo.app.look.WebType.style(13f * k, 400, 1.45f),
            )
            is DeleteStep.Shared -> Unit
        }
    }
}

/** True in the look shots (Paparazzi): [SettingsDialog] draws its card in place, without the dialog window. */
internal val LocalDialogInPlace = androidx.compose.runtime.staticCompositionLocalOf { false }

/** The web's `Dialog` (size sm): a 400 dp card on the scrim with a title, a muted line, the body and a right-aligned footer. */
@Composable
internal fun SettingsDialog(
    title: String,
    description: String?,
    onClose: () -> Unit,
    footer: @Composable () -> Unit,
    /** A confirm dialog's action for Enter on a keyboard (dialogs.tsx gives the confirm button focus); Esc closes, as Back does. */
    onEnter: (() -> Unit)? = null,
    content: @Composable () -> Unit,
) {
    val p = pal()
    val k = bodyScale()
    val shape = RoundedCornerShape(12.dp)
    val enterFocus = androidx.compose.runtime.remember { FocusRequester() }
    val card: @Composable () -> Unit = {
        Column(
            Modifier.widthIn(max = 400.dp).fillMaxWidth().background(p.bgElevated, shape).border(1.dp, p.border, shape)
                .then(
                    if (onEnter == null) {
                        Modifier
                    } else {
                        Modifier.onPreviewKeyEvent { e ->
                            if (e.type == KeyEventType.KeyDown && (e.key == Key.Enter || e.key == Key.NumPadEnter)) {
                                onEnter()
                                true
                            } else {
                                false
                            }
                        }.focusRequester(enterFocus).focusable()
                    },
                )
                .padding(20.dp),
        ) {
            if (onEnter != null) LaunchedEffect(Unit) { try { enterFocus.requestFocus() } catch (e: Exception) { } }
            WText(title, 16f, p.text, weight = 600, lineHeight = 1.3f, maxLines = 2)
            if (description != null) WText(description, 13f * k, p.textMuted, Modifier.padding(top = 4.dp, bottom = 14.dp), lineHeight = 1.45f, maxLines = 6)
            else androidx.compose.foundation.layout.Box(Modifier.padding(top = 10.dp))
            content()
            Row(Modifier.fillMaxWidth().padding(top = 16.dp), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) { footer() }
        }
    }
    // The look shots draw the card in place: a dialog window is not in a Paparazzi snapshot.
    if (LocalDialogInPlace.current) card() else Dialog(onDismissRequest = onClose) { card() }
}
