package com.notivelo.app.ui.settings

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SessionStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The calls behind Settings, the inbox and the workspace screens, kept out of AppViewModel so the ViewModel stays small.
 * It writes [AppState.account] and says what went wrong through [AppState.notice]; a session that has ended calls [onSignedOut].
 */
class AccountController(
    internal val backend: Backend,
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    internal val state: MutableStateFlow<AppState>,
    private val onSignedOut: () -> Unit,
) : AccountActions {
    init {
        state.update { it.copy(account = it.account.copy(theme = store.theme ?: "hybrid", accent = store.accent ?: Accents.DEFAULT)) }
    }

    internal fun update(f: (AccountState) -> AccountState) {
        state.update { it.copy(account = f(it.account)) }
    }

    /** Tells the user what went wrong (the session ending signs out instead); [what] is the fallback sentence. */
    internal fun fail(e: Exception, what: String) {
        when (e) {
            is BackendError.SignedOut -> onSignedOut()
            is BackendError.Offline -> state.update { it.copy(notice = "Can't reach the server. Check your connection.") }
            is BackendError.Other -> state.update { it.copy(notice = e.message?.takeIf { m -> m.isNotBlank() } ?: what) }
            else -> state.update { it.copy(notice = what) }
        }
    }

    /** Runs [call] off the main thread, then [done] with its answer on the main one; a failure goes to [onError] (default: [fail] with [what]). */
    internal fun <T> run(what: String, call: () -> T, onError: ((Exception) -> Unit)? = null, done: (T) -> Unit) {
        scope.launch {
            try {
                done(withContext(io) { call() })
            } catch (e: Exception) {
                if (onError != null) onError(e) else fail(e, what)
            }
        }
    }

    // Appearance

    override fun setTheme(theme: String) {
        if (theme !in Accents.themes) return
        store.theme = theme
        update { it.copy(theme = theme) }
    }

    override fun setAccent(accent: String) {
        val id = Accents.byId(accent).id
        store.accent = id
        update { it.copy(accent = id) }
    }

    // Account: password, data export, delete account

    override fun changePassword(current: String, next: String) {
        if (state.value.account.password.busy || !PasswordRules.canSubmit(current, next, next)) return
        update { it.copy(password = it.password.copy(busy = true, error = null)) }
        run(
            "Could not change the password.",
            { backend.changePassword(current, next) },
            onError = { e ->
                if (e is BackendError.SignedOut) onSignedOut()
                else update { it.copy(password = it.password.copy(busy = false, error = messageOf(e, "Could not change the password."))) }
            },
        ) { signedIn ->
            // The server signed the other devices out and gave this one a fresh session: keep its token.
            store.refreshToken = signedIn.refreshToken
            update { it.copy(password = PasswordState(changes = it.password.changes + 1)) }
            state.update { it.copy(notice = "Password changed. Other devices have been signed out.") }
        }
    }

    override fun exportMyData() {
        if (state.value.account.export.busy) return
        update { it.copy(export = ExportState(busy = true)) }
        run(
            "Could not export your data.",
            { backend.exportMyData() },
            onError = { e ->
                update { it.copy(export = ExportState()) }
                fail(e, "Could not export your data.")
            },
        ) { f ->
            update { it.copy(export = ExportState(file = ExportFile(f.filename, f.bytes))) }
        }
    }

    override fun clearExport() {
        update { it.copy(export = ExportState()) }
    }

    override fun openDeleteAccount() {
        update { it.copy(deletion = DeletionState(open = true)) }
        run("Could not load what deleting would do.", { backend.accountDeletionPreview() }, onError = { }) { p ->
            update { a -> if (a.deletion.open) a.copy(deletion = a.deletion.copy(preview = p)) else a }
        }
    }

    override fun closeDeleteAccount() {
        if (state.value.account.deletion.busy) return
        update { it.copy(deletion = DeletionState()) }
    }

    override fun deleteAccount(password: String) {
        if (password.isEmpty() || state.value.account.deletion.busy) return
        update { it.copy(deletion = it.deletion.copy(busy = true, error = null)) }
        run(
            "Could not delete the account.",
            { backend.deleteAccount(password) },
            onError = { e ->
                if (e is BackendError.SignedOut) onSignedOut()
                else update { it.copy(deletion = it.deletion.copy(busy = false, error = messageOf(e, "Could not delete the account."))) }
            },
        ) {
            // The core has signed out; the app returns to its sign-in screen.
            onSignedOut()
        }
    }

    private fun messageOf(e: Exception, what: String): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        is BackendError.Other -> e.message?.takeIf { it.isNotBlank() } ?: what
        else -> what
    }
}
