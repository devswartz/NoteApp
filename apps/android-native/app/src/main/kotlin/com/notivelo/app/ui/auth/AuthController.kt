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
                // From an invite link: its proof makes the invited address start confirmed and joined (any other address confirms by email).
                val invite = state.value.invite
                val signedIn = withContext(io) {
                    if (invite != null) backend.registerInvited(url, name.trim(), email.trim(), password, invite.token, invite.proof)
                    else backend.register(url, name.trim(), email.trim(), password)
                }
                store.server = url
                if (invite?.proof != null) {
                    val kept = invite.copy(proof = null)
                    store.pendingInvite = kept.encode()
                    state.update { it.copy(invite = kept) }
                }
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

    override fun dismissSignedUp() = update { it.copy(signedUp = false) }

    override fun loadCoreSignIn(server: String) {
        val url = server.trim().ifEmpty { com.notivelo.app.data.DEFAULT_SERVER }
        scope.launch {
            val info = try { withContext(io) { backend.coreSignInInfo(url) } } catch (e: BackendError) { com.notivelo.app.data.CoreSignInInfo() }
            update { it.copy(coreName = info.name, passwords = info.passwords, coreSignUp = info.signUp) }
        }
    }

    override fun startCoreSignIn(server: String, open: (String) -> Unit) = startCore(server, signUp = false, open)

    override fun startCoreSignUp(server: String, open: (String) -> Unit) = startCore(server, signUp = true, open)

    /** The sign-up in the browser, for one more try through the sign-in page when the core refuses its sign-up page. */
    private var signUpOpen: ((String) -> Unit)? = null

    /** The sign-in in the browser was started from "Create account" (also on its one retry). */
    private var signUpPending = false

    private fun startCore(server: String, signUp: Boolean, open: (String) -> Unit, retry: Boolean = false) {
        signUpOpen = if (signUp && !retry) open else null
        signUpPending = signUp
        val url = server.trim().ifEmpty { com.notivelo.app.data.DEFAULT_SERVER }
        if (state.value.signingIn) return
        state.update { it.copy(error = null, server = url) }
        scope.launch {
            try {
                open(withContext(io) { if (signUp) backend.beginCoreSignUp(url, CORE_REDIRECT_URI) else backend.beginCoreSignIn(url, CORE_REDIRECT_URI) })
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
                // A browser the core already knew continues as that account without the sign-up page: say who is signed in.
                if (signUpPending) update { it.copy(signedUp = true) }
                signUpPending = false
                signUpOpen = null
                enter(signedIn)
            } catch (e: BackendError.Offline) {
                state.update { it.copy(signingIn = false, error = "Can't reach the server. Check your connection.") }
            } catch (e: BackendError) {
                // The core refused its sign-up page: once more through its sign-in page (the core sends no `create` now).
                val again = signUpOpen
                if (again != null && (e as? BackendError.Other)?.code == "oidc_create_refused") {
                    state.update { it.copy(signingIn = false, error = null) }
                    startCore(url, signUp = true, again, retry = true)
                    return@launch
                }
                // Cancelled in the browser (the account page's "Back to the app" answers access_denied): say nothing, as on
                // Apple and Windows, and forget that this came from "Create account".
                if ((e as? BackendError.Other)?.code == "access_denied") {
                    signUpPending = false
                    signUpOpen = null
                    state.update { it.copy(signingIn = false, error = null) }
                    return@launch
                }
                // A refusal: say it on the sign-in screen.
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
                    update { it.copy(sending = false, code = "", info = "We sent a new code and link to $email. Older ones no longer work.") }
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

    override fun setCode(code: String) = update { it.copy(code = codeDigits(code), error = null) }

    override fun confirmCode() {
        val a = state.value.auth
        if (a.confirming || a.code.length != 6) return
        update { it.copy(confirming = true, info = null, error = null) }
        scope.launch {
            try {
                withContext(io) { backend.verifyEmailCode(a.code) }
                update { it.copy(confirming = false) }
                recheckVerified()
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                // A used-up or expired code can't work again: a new email is needed, so the field is emptied.
                val spent = e is BackendError.Other && (e.code == "code_too_many" || e.code == "code_expired")
                update { it.copy(confirming = false, code = if (spent) "" else it.code, error = resendMessage(e)) }
            }
        }
    }

    private fun resendMessage(e: BackendError): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        else -> e.message?.takeIf { it.isNotBlank() } ?: "Something went wrong."
    }
}
