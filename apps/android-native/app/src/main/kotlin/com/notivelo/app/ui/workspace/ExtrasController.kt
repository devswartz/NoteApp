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
}
