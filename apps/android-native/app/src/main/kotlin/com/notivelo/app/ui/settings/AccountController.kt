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
}
