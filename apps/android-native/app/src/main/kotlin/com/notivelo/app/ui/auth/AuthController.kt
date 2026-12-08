package com.notivelo.app.ui.auth

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SessionStore
import com.notivelo.core.SignedIn
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Create account, and the email confirmation that follows (rows 7 and 8). Registering signs in through [enter] like a normal
 * sign-in; an account whose address is not confirmed yet then shows "Check your email" instead of the app (Root).
 */
class AuthController(
    private val backend: Backend,
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val state: MutableStateFlow<AppState>,
    private val enter: suspend (SignedIn) -> Unit,
    private val onSignedOut: () -> Unit,
) : AuthActions {
    private var ticker: Job? = null

    private fun update(f: (AuthState) -> AuthState) = state.update { it.copy(auth = f(it.auth)) }

    override fun register(server: String, name: String, email: String, password: String) {
        val url = server.trim().ifEmpty { com.notivelo.app.data.DEFAULT_SERVER }
        val problem = registerError(name, email, password)
        if (problem != null) {
            state.update { it.copy(error = problem) }
            return
        }
        if (state.value.signingIn) return
        state.update { it.copy(signingIn = true, error = null, server = url) }
        scope.launch {
            try {
                val signedIn = withContext(io) { backend.register(url, name.trim(), email.trim(), password) }
                store.server = url
                enter(signedIn)
            } catch (e: BackendError.SignedOut) {
                state.update { it.copy(signingIn = false, error = "Could not create the account.") }
            } catch (e: BackendError.Offline) {
                state.update { it.copy(signingIn = false, error = "Can't reach the server. Check your connection.") }
            } catch (e: BackendError) {
                state.update { it.copy(signingIn = false, error = e.message?.takeIf { m -> m.isNotBlank() } ?: "Could not create the account.") }
            }
        }
    }

    override fun clearError() = state.update { it.copy(error = null) }

    override fun loadCoreSignIn(server: String) {
        val url = server.trim().ifEmpty { com.notivelo.app.data.DEFAULT_SERVER }
        scope.launch {
            val name = try { withContext(io) { backend.coreSignInName(url) } } catch (e: BackendError) { null }
            update { it.copy(coreName = name) }
        }
    }

    override fun startCoreSignIn(server: String, open: (String) -> Unit) {
        val url = server.trim().ifEmpty { com.notivelo.app.data.DEFAULT_SERVER }
        if (state.value.signingIn) return
        state.update { it.copy(error = null, server = url) }
        scope.launch {
            try {
                open(withContext(io) { backend.beginCoreSignIn(url, CORE_REDIRECT_URI) })
            } catch (e: BackendError.Offline) {
                state.update { it.copy(error = "Can't reach the server. Check your connection.") }
            } catch (e: BackendError) {
                state.update { it.copy(error = e.message?.takeIf { m -> m.isNotBlank() } ?: "Sign-in didn't work. Try again.") }
            }
        }
    }

    override fun finishCoreSignIn(callbackUrl: String) {
        val url = state.value.server
        if (state.value.signingIn) return
        state.update { it.copy(signingIn = true, error = null) }
        scope.launch {
            try {
                val signedIn = withContext(io) { backend.finishCoreSignIn(url, callbackUrl) }
                store.server = url
                enter(signedIn)
            } catch (e: BackendError.Offline) {
                state.update { it.copy(signingIn = false, error = "Can't reach the server. Check your connection.") }
            } catch (e: BackendError) {
                // A cancelled sign-in ("Sign-in was cancelled.") or a refusal: say it on the sign-in screen.
                state.update { it.copy(signingIn = false, error = e.message?.takeIf { m -> m.isNotBlank() } ?: "Sign-in didn't work. Try again.") }
            }
        }
    }

    /** Sends the crashes kept from earlier runs (row 43), oldest first, at most [ErrorReports.KEEP]; one that fails stays for next time. */
    fun flushReports(reports: ErrorReports? = ErrorReports.current) {
        if (reports == null) return
        val kept = reports.pending().take(ErrorReports.KEEP)
        if (kept.isEmpty()) return
        scope.launch {
            for (r in kept) {
                try {
                    withContext(io) { backend.reportClientError(r.message, r.stack, r.source, reports.version, reports.userAgent) }
                    reports.clear(r.id)
                } catch (e: BackendError) {
                    return@launch
                }
            }
        }
    }

    private fun startCooldown() {
        ticker?.cancel()
        update { it.copy(cooldown = RESEND_COOLDOWN_S) }
        ticker = scope.launch {
            while (state.value.auth.cooldown > 0) {
                delay(1000)
                update { it.copy(cooldown = (it.cooldown - 1).coerceAtLeast(0)) }
            }
        }
    }

    override fun resendVerification() {
        val a = state.value.auth
        if (a.sending || a.cooldown > 0) return
        val email = state.value.user?.email.orEmpty()
        update { it.copy(sending = true, info = null, error = null) }
        scope.launch {
            try {
                val already = withContext(io) { backend.resendVerification() }
                if (already) {
                    update { it.copy(sending = false) }
                    recheckVerified()
                } else {
                    update { it.copy(sending = false, info = "We sent a new link to $email. Older links no longer work.") }
                    startCooldown()
                }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                update { it.copy(sending = false, error = resendMessage(e)) }
                // A refusal for sending too often (429) means wait: the web starts its countdown then too.
                if (e is BackendError.Other) startCooldown()
            }
        }
    }

    override fun recheckVerified() {
        if (state.value.auth.checking) return
        update { it.copy(checking = true, info = null, error = null) }
        scope.launch {
            try {
                val user = withContext(io) { backend.profile() }
                if (user.emailVerified) {
                    state.update { it.copy(auth = AuthState()) }
                    enter(SignedIn(user = user, refreshToken = store.refreshToken.orEmpty()))
                } else {
                    update { it.copy(checking = false, info = "Not confirmed yet. Open the link in the email we sent, then try again.") }
                }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                update { it.copy(checking = false, error = resendMessage(e)) }
            }
        }
    }

    private fun resendMessage(e: BackendError): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        else -> e.message?.takeIf { it.isNotBlank() } ?: "Something went wrong."
    }
}
