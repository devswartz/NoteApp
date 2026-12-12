package com.notivelo.app.ui.settings

import kotlinx.coroutines.flow.update
import com.notivelo.app.data.BackendError

/** The calls behind Settings > Security > Locked notes, written onto the controller's state. */
internal class LockedCalls(private val c: AccountController) {
    private fun locked(f: (LockedNotesState) -> LockedNotesState) = c.update { it.copy(locked = f(it.locked)) }

    fun load() {
        c.run(
            "Could not load the locked-notes settings.",
            { c.backend.lockedNotesStatus() },
            onError = { e ->
                locked { it.copy(failed = true) }
                c.fail(e, "Could not load the locked-notes settings.")
            },
        ) { s ->
            locked { it.copy(loaded = true, failed = false, status = s, biometricAvailable = c.biometric?.available == true, biometricOn = c.biometric?.enabled == true) }
        }
    }

    fun clearError() {
        locked { it.copy(error = null, codeSent = false) }
    }

    /** Sets the password, or changes it (the current one is sent then). It locks every sign-in but this one, so the status is read again. */
    fun save(password: String, current: String?) {
        val s = c.state.value.account.locked
        if (s.busy || password.length < LockedRules.MIN) return
        locked { it.copy(busy = true, error = null) }
        val had = s.status?.hasPassword == true
        call(
            "Could not save the locked-notes password.",
            { c.backend.setLockedNotesPassword(password, current.takeIf { had }); c.backend.lockedNotesStatus() },
            if (had) "Locked-notes password changed. Biometric unlock was turned off on every device." else "Locked-notes password set",
        )
    }

    /** Turning it on asks the device check, then registers this device; off forgets it here and on the server. */
    fun setBiometric(on: Boolean) {
        val b = c.biometric ?: return
        val s = c.state.value.account.locked
        if (s.busy) return
        if (!on) {
            locked { it.copy(busy = true) }
            c.run("Could not turn off fingerprint unlock.", { b.forget() }, onError = { e -> locked { it.copy(busy = false) }; c.fail(e, "Could not turn off fingerprint unlock.") }) {
                locked { it.copy(busy = false, biometricOn = false) }
            }
            return
        }
        if (s.status?.unlocked != true) { c.setNotice("Open a locked page and unlock it with your password first, then turn this on."); return }
        locked { it.copy(busy = true) }
        b.check.ask("Turn on fingerprint unlock") { ok, message ->
            if (!ok) { locked { it.copy(busy = false) }; message?.let { m -> c.setNotice(m) }; return@ask }
            c.run("Could not turn on fingerprint unlock.", { b.register("Android") }, onError = { e -> locked { it.copy(busy = false) }; c.fail(e, "Could not turn on fingerprint unlock.") }) {
                locked { it.copy(busy = false, biometricOn = true) }
                c.setNotice("Fingerprint unlock is on for this device.")
            }
        }
    }

    fun lockNow() {
        if (c.state.value.account.locked.busy) return
        locked { it.copy(busy = true, error = null) }
        c.run(
            "Could not lock your notes.",
            { c.backend.lockLockedNotes(); c.backend.lockedNotesStatus() },
            onError = { e ->
                locked { it.copy(busy = false) }
                c.fail(e, "Could not lock your notes.")
            },
        ) { st ->
            locked { it.copy(busy = false, status = st) }
            c.state.update { it.copy(extras = it.extras.copy(unlocked = false)) }
        }
    }

    /** Emails a 6-digit code (needs the sign-in password); the dialog then asks for the code and a new password. */
    fun startReset(accountPassword: String) {
        if (c.state.value.account.locked.busy || accountPassword.isEmpty()) return
        locked { it.copy(busy = true, error = null) }
        c.run(
            "Could not send the code.",
            { c.backend.startLockedNotesReset(accountPassword) },
            onError = { e -> failed(e, "Could not send the code.") },
        ) {
            locked { it.copy(busy = false, codeSent = true) }
        }
    }

    fun finishReset(code: String, newPassword: String) {
        if (c.state.value.account.locked.busy || code.isBlank() || newPassword.length < LockedRules.MIN) return
        locked { it.copy(busy = true, error = null) }
        call(
            "Could not reset the locked-notes password.",
            { c.backend.finishLockedNotesReset(code.trim(), newPassword); c.backend.lockedNotesStatus() },
            "Locked-notes password reset. Unlock with the new one.",
        )
    }

    private fun call(what: String, call: () -> com.notivelo.core.LockedNotesStatus, notice: String) {
        c.run(what, call, onError = { e -> failed(e, what) }) { st ->
            // A changed or reset password makes the server drop every device.
            if (st.devices.isEmpty()) c.biometric?.clearLocal()
            locked { it.copy(busy = false, error = null, codeSent = false, status = st, done = it.done + 1, biometricOn = c.biometric?.enabled == true) }
            c.setNotice(notice)
        }
    }

    /** A refusal (a wrong password or code) shows under the form; a session that ended signs out. */
    private fun failed(e: Exception, what: String) {
        if (e is BackendError.SignedOut) c.fail(e, what)
        else locked { it.copy(busy = false, error = c.messageOf(e, what)) }
    }
}
