package com.notivelo.app.ui.workspace

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Joining by invite link (row 18) and "Shared with me" (row 92). [onJoined] runs after an invite was accepted:
 * the workspace to open (null for a page invite, which opens the page) and the page to open.
 */
class ExtrasController(
    private val backend: Backend,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val state: MutableStateFlow<AppState>,
    private val onSignedOut: () -> Unit,
    private val onJoined: (workspaceId: String, pageId: String?) -> Unit,
    private val onUnlocked: () -> Unit = {},
    private val biometric: com.notivelo.app.data.BiometricUnlock? = null,
) : ExtrasActions {
    private fun join(f: (JoinState) -> JoinState) = state.update { s -> s.extras.join?.let { s.copy(extras = s.extras.copy(join = f(it))) } ?: s }

    private fun message(e: BackendError, fallback: String) = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        else -> e.message?.takeIf { it.isNotBlank() } ?: fallback
    }

    override fun openJoin(token: String?) {
        state.update { it.copy(extras = it.extras.copy(join = JoinState(text = token.orEmpty()))) }
        if (!token.isNullOrBlank()) lookUpInvite()
    }

    override fun closeJoin() {
        if (state.value.extras.join?.busy == true) return
        state.update { it.copy(extras = it.extras.copy(join = null)) }
    }

    override fun setJoinText(text: String) = join { it.copy(text = text, info = null, token = null, error = null) }

    override fun lookUpInvite() {
        val j = state.value.extras.join ?: return
        val token = inviteToken(j.text)
        if (token.isEmpty() || j.busy) return
        join { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                val info = withContext(io) { backend.inviteInfo(token) }
                join { it.copy(busy = false, info = info, token = token) }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                join { it.copy(busy = false, error = message(e, "This invite link does not work.")) }
            }
        }
    }

    override fun acceptInvite() {
        val j = state.value.extras.join ?: return
        val info = j.info ?: return
        val token = j.token ?: return
        if (j.busy || info.expired) return
        join { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                val accepted = withContext(io) { backend.acceptInvite(token) }
                state.update { it.copy(extras = it.extras.copy(join = null), notice = JoinText.joinedNotice(info)) }
                onJoined(accepted.workspaceId, accepted.pageId)
                loadShared()
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                join { it.copy(busy = false, error = acceptMessage(e)) }
            }
        }
    }

    /** The server's refusals, in the web's words when it sends none. */
    private fun acceptMessage(e: BackendError) = message(e, "Could not join. Check that you are signed in with the invited address.")

    override fun loadShared() {
        scope.launch {
            try {
                val list = withContext(io) { backend.sharedPages() }
                state.update { it.copy(extras = it.extras.copy(shared = list)) }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                // Keep what is shown; the list reads again at the next sign-in.
            }
        }
    }

    override fun removeShared(pageId: String) {
        val me = state.value.user?.id ?: return
        scope.launch {
            try {
                withContext(io) { backend.removePageShare(pageId, me) }
                state.update { s -> s.copy(extras = s.extras.copy(shared = s.extras.shared.filter { it.id != pageId }), notice = "Removed from Shared with me") }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                state.update { it.copy(notice = message(e, "Could not remove the page.")) }
            }
        }
    }

    private fun gate(f: (LockGate) -> LockGate) = state.update { it.copy(extras = it.extras.copy(gate = f(it.extras.gate))) }

    /** The lock screen appeared: ask the server whether this sign-in is unlocked already (then the page opens without the password). */
    override fun checkLockStatus() {
        scope.launch {
            try {
                val st = withContext(io) { backend.lockedNotesStatus() }
                gate { it.copy(status = st, biometric = biometric?.let { b -> b.enabled && b.check.available } == true) }
                if (st.unlocked && !state.value.extras.unlocked) markUnlocked()
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                // The password field still works.
            }
        }
    }

    private fun markUnlocked() {
        state.update { it.copy(extras = it.extras.copy(unlocked = true, gate = LockGate())) }
        onUnlocked()
    }

    override fun unlockPages(password: String) {
        val g = state.value.extras.gate
        if (g.busy || password.isEmpty()) return
        gate { it.copy(busy = true, error = null) }
        scope.launch {
            try {
                withContext(io) { backend.unlockLockedNotes(password) }
                markUnlocked()
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                gate { it.copy(busy = false, error = LockText.refusal(e)) }
                // Tries left, or the pause, from the server.
                try {
                    val st = withContext(io) { backend.lockedNotesStatus() }
                    gate { it.copy(status = st) }
                } catch (x: BackendError) {
                    // Keep the last status.
                }
            }
        }
    }

    override fun unlockWithBiometric() {
        val b = biometric ?: return
        val g = state.value.extras.gate
        if (g.busy || !g.biometric) return
        gate { it.copy(busy = true, error = null) }
        b.check.ask("Unlock locked notes") { ok, message ->
            if (!ok) {
                gate { it.copy(busy = false, error = message) }
                return@ask
            }
            scope.launch {
                try {
                    withContext(io) { b.unlockWithDevice() }
                    markUnlocked()
                } catch (e: BackendError.SignedOut) {
                    onSignedOut()
                } catch (e: BackendError) {
                    // A secret the server refused is forgotten: the password is asked for from now on.
                    gate { it.copy(busy = false, error = LockText.refusal(e), biometric = b.enabled && b.check.available) }
                }
            }
        }
    }

    override fun lockKeepalive() {
        if (!state.value.extras.unlocked) return
        scope.launch {
            try {
                val k = withContext(io) { backend.keepLockedNotesUnlocked() }
                if (!k.unlocked) state.update { it.copy(extras = it.extras.copy(unlocked = false)) }
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: BackendError) {
                // Offline: the next minute tries again.
            }
        }
    }

    override fun relock() {
        if (!state.value.extras.unlocked) return
        state.update { it.copy(extras = it.extras.copy(unlocked = false)) }
        scope.launch {
            try {
                withContext(io) { backend.lockLockedNotes() }
            } catch (e: BackendError) {
                // The server's own lapse locks it anyway.
            }
        }
    }
}

/** The lock screen's words (the web's `LockScreen`). */
object LockText {
    const val INTRO = "This page is locked. Enter your locked-notes password to open it."
    const val UNLOCK_NOTE = "Unlocking opens all your locked pages until they lock again (after 5 minutes without activity)."
    const val KEEPALIVE_MS = 60_000L

    fun refusal(e: BackendError): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        else -> {
            val m = e.message.orEmpty()
            if (m.contains("wrong", true) || m.contains("isn't right", true) || m.contains("incorrect", true)) "That password isn’t right." else m.ifBlank { "Couldn’t unlock" }
        }
    }

    /** "2 tries left before unlocking is paused for 15 minutes." once a try went wrong ([left] is the core's `triesBeforeLockout`); null otherwise. */
    fun triesLeft(failures: Int, left: Int): String? {
        if (failures <= 0 || left <= 0) return null
        return "$left ${if (left == 1) "try" else "tries"} left before unlocking is paused for 15 minutes."
    }
}
