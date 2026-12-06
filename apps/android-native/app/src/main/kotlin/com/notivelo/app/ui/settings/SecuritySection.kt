package com.notivelo.app.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal

/**
 * Security > This device: the app lock switch (`AppLockSettings.tsx`). Turning it on asks the device check once (fingerprint, face or screen lock);
 * turning it off needs no check. Shown only where the device has a check set up (or the lock is already on, so it can be turned off).
 */
@Composable
internal fun AppLockCard(lock: com.notivelo.app.ui.palette.AppLockState) {
    if (!lock.available && !lock.enabled) return
    val p = pal()
    val k = bodyScale()
    SettingsCard(title = "This device") {
        SettingRow(
            "Lock the app",
            "Ask for your fingerprint, face or screen lock when Notivelo opens and after it has been in the background for over a minute.",
            Modifier.testTag("app-lock-row"),
        ) {
            SwitchToggle(lock.enabled, { lock.turn(it) }, Modifier.testTag("app-lock-switch"))
        }
        lock.error?.let { WText(it, 13f * k, p.danger, Modifier.padding(top = 8.dp), lineHeight = 1.4f, maxLines = 3) }
    }
}

private enum class LockDialog { Change, Reset }

/** Security (`LockedNotesSettings` in LockedNotes.tsx): the locked-notes password (create, change), this device's status with Lock now, and Forgot it (reset by email code). */
@Composable
internal fun SecuritySection(state: AppState, actions: ShellActions) {
    val l = state.account.locked
    val p = pal()
    val k = bodyScale()
    LaunchedEffect(Unit) { actions.account.loadLockedNotes() }
    var dialog by rememberSaveable { mutableStateOf<LockDialog?>(null) }
    // A call that went through closes the dialog (the counter moves).
    LaunchedEffect(l.done) { if (l.done > 0) dialog = null }
    AppLockCard(com.notivelo.app.ui.palette.LocalShellUi.current.appLock)
    val status = l.status
    if (status == null) {
        SettingsCard {
            WText(if (l.failed) "Could not load the locked-notes settings." else "Loading…", 14f * k, p.textMuted)
            if (l.failed) {
                Box(Modifier.padding(top = 12.dp))
                SettingsButton("Try again", actions.account::loadLockedNotes)
            }
        }
        return
    }
    SettingsCard(
        title = "Locked notes",
        description = "Lock a page from its ⋯ menu. Only you can open a locked page, with a password separate from your sign-in password; it disappears for everyone else in the workspace, admins included, and from search, tasks and connected AI apps.",
    ) {
        Column(Modifier.fillMaxWidth()) {
            SettingRow("Locked-notes password", LockedRules.passwordLine(status.hasPassword, status.lockedPages.toInt())) {
                SettingsButton(if (status.hasPassword) "Change…" else "Create…", { actions.account.clearLockedError(); dialog = LockDialog.Change })
            }
            if (status.hasPassword) {
                RowGap()
                SettingRow(
                    "Status on this device",
                    (if (status.unlocked) "Unlocked. " else "Locked: open a locked page to unlock. ") +
                        "Locked pages lock again after 5 minutes without activity, when the app goes to the background, and when you sign out.",
                ) {
                    if (status.unlocked) SettingsButton("Lock now", actions.account::lockNotesNow, icon = Ic.lock, enabled = !l.busy)
                }
                if (l.biometricAvailable || l.biometricOn) {
                    RowGap()
                    SettingRow(
                        "Unlock with fingerprint",
                        "Open locked pages with your fingerprint, face or screen lock instead of the password, on this device only. Turning it on needs the notes unlocked with your password first.",
                        Modifier.testTag("biometric-row"),
                    ) {
                        SwitchToggle(l.biometricOn, { actions.account.setBiometricUnlock(it) }, Modifier.testTag("biometric-switch"), enabled = !l.busy)
                    }
                }
                RowGap()
                SettingRow("Forgot it?", "Reset with your sign-in password and a code sent to your email. Your locked pages stay locked.") {
                    SettingsButton("Reset…", { actions.account.clearLockedError(); dialog = LockDialog.Reset })
                }
            }
        }
    }
    when (dialog) {
        LockDialog.Change -> ChangeDialog(state, status.hasPassword, actions) { dialog = null }
        LockDialog.Reset -> ResetDialog(state, actions) { dialog = null }
        null -> {}
    }
}

@Composable
private fun ChangeDialog(state: AppState, has: Boolean, actions: ShellActions, onClose: () -> Unit) {
    val l = state.account.locked
    var current by rememberSaveable { mutableStateOf("") }
    var next by rememberSaveable { mutableStateOf("") }
    var again by rememberSaveable { mutableStateOf("") }
    val ready = LockedRules.canSave(next, again) && (!has || current.isNotEmpty()) && !l.busy
    val save = { if (ready) actions.account.saveLockedPassword(next, current.takeIf { has }) }
    SettingsDialog(
        title = if (has) "Change locked-notes password" else "Create a locked-notes password",
        description = "Separate from your sign-in password. You will need it to open locked pages. At least ${LockedRules.MIN} characters.",
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose, enabled = !l.busy)
            Spacer(Modifier.padding(start = 8.dp))
            SettingsButton("Save password", save, kind = ButtonKind.Primary, enabled = ready)
        },
    ) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            if (has) SettingsField("Current locked-notes password", current, { current = it }, secret = true, enabled = !l.busy)
            SettingsField("New locked-notes password", next, { next = it }, secret = true, enabled = !l.busy)
            SettingsField(
                "Type it again", again, { again = it }, secret = true, enabled = !l.busy,
                error = LockedRules.error(next, again) ?: l.error, ime = ImeAction.Done, onDone = { save() },
            )
        }
    }
}

@Composable
private fun ResetDialog(state: AppState, actions: ShellActions, onClose: () -> Unit) {
    val l = state.account.locked
    var login by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var next by rememberSaveable { mutableStateOf("") }
    var again by rememberSaveable { mutableStateOf("") }
    val email = state.user?.email.orEmpty()
    val readyCode = LockedRules.canSave(next, again) && code.isNotBlank() && !l.busy
    SettingsDialog(
        title = if (l.codeSent) "Enter the code" else "Reset locked-notes password",
        description = if (l.codeSent) "Sent to $email. It works for 15 minutes." else "We’ll email a code to $email. Resetting sets a new password; it doesn’t unlock anything by itself.",
        onClose = onClose,
        footer = {
            SettingsButton("Cancel", onClose, enabled = !l.busy)
            Spacer(Modifier.padding(start = 8.dp))
            if (l.codeSent) SettingsButton("Reset password", { actions.account.finishLockedReset(code, next) }, kind = ButtonKind.Primary, enabled = readyCode)
            else SettingsButton("Email me a code", { actions.account.startLockedReset(login) }, kind = ButtonKind.Primary, enabled = login.isNotEmpty() && !l.busy)
        },
    ) {
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            if (!l.codeSent) {
                SettingsField(
                    "Your sign-in password", login, { login = it }, secret = true, enabled = !l.busy, error = l.error,
                    ime = ImeAction.Done, onDone = { if (login.isNotEmpty()) actions.account.startLockedReset(login) },
                )
            } else {
                SettingsField("6-digit code", code, { code = it }, enabled = !l.busy, keyboardType = KeyboardType.Number)
                SettingsField("New locked-notes password", next, { next = it }, secret = true, enabled = !l.busy)
                SettingsField(
                    "Type it again", again, { again = it }, secret = true, enabled = !l.busy,
                    error = LockedRules.error(next, again) ?: l.error, ime = ImeAction.Done, onDone = { if (readyCode) actions.account.finishLockedReset(code, next) },
                )
            }
        }
    }
}
