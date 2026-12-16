package com.notivelo.app.ui.auth

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.PendingInvite
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SessionStore
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * Invite links (the web's InvitePage + CheckEmail): the link is kept ([PendingInvite], in the [SessionStore]) from the moment it
 * arrives, through sign-up (pre-filled, sent with its proof by [AuthController.register]) and the email confirmation, until its
 * workspace is open:
 * - signed out: the sign-in screen opens on "Create your account" with the invited address;
 * - signed in, not confirmed, with the emailed link's proof: `verifyInvite` confirms and joins in one step;
 * - signed in and confirmed: the workspace opens directly when it is in the list; otherwise the invite is looked up, and a 404
 *   (used: already joined) reads the list again and opens it; anything else goes to the Join dialog as before.
 */
class InviteController(
    private val backend: Backend,
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val state: MutableStateFlow<AppState>,
    private val recheck: () -> Unit,
    private val focusWorkspace: (String) -> Unit,
    private val reloadWorkspaces: (String?) -> Unit,
    private val openJoin: (String) -> Unit,
) {
    private var busy = false

    /** The kept invite, read at launch. */
    fun load() {
        PendingInvite.decode(store.pendingInvite)?.let { inv -> state.update { it.copy(invite = inv) } }
    }

    private fun save(inv: PendingInvite?) {
        store.pendingInvite = inv?.encode()
        state.update { it.copy(invite = inv) }
    }

    /** An invite link opened the app (any phase): kept, looked up for its workspace and address, then followed as far as it can go. */
    fun take(link: String): Boolean {
        val fresh = PendingInvite.fromLink(link) ?: return false
        val inv = state.value.invite?.merge(fresh) ?: fresh
        save(inv)
        scope.launch {
            lookUp(inv.token)
            resume()
        }
        return true
    }

    /** The invite's workspace and address (the lookup works before signing in too). Failures change nothing. */
    private suspend fun lookUp(token: String) {
        val s = state.value
        val info = try {
            withContext(io) { if (s.phase == Phase.SignedIn) backend.inviteInfo(token) else backend.inviteInfoAt(store.server, token) }
        } catch (e: BackendError) {
            return
        }
        val now = state.value.invite ?: return
        if (now.token != token) return
        // A page invite opens through the Join dialog (it shares one page), so its workspace is not kept as the place to open.
        save(now.copy(workspaceId = info.workspaceId.takeIf { it.isNotBlank() && info.page == null } ?: now.workspaceId, email = info.email.takeIf { it.isNotBlank() } ?: now.email))
    }

    /** Take the invite as far as the current phase allows (after a sign-in, when "Check your email" shows, when the workspaces are read). */
    fun resume() {
        val inv = state.value.invite ?: return
        val s = state.value
        if (busy || s.phase != Phase.SignedIn) return
        val user = s.user ?: return
        if (!user.emailVerified) {
            val proof = inv.proof ?: return
            busy = true
            state.update { it.copy(auth = it.auth.copy(joining = true, info = null, error = null)) }
            scope.launch {
                try {
                    val ws = withContext(io) { backend.verifyInvite(inv.token, proof) }
                    save(inv.copy(proof = null, workspaceId = ws ?: inv.workspaceId))
                    busy = false
                    state.update { it.copy(auth = it.auth.copy(joining = false)) }
                    recheck() // confirmed: the app takes over, and this runs again with the workspace list
                } catch (e: BackendError) {
                    busy = false
                    // Not for this address (or used up): the code and link in the confirmation email still work.
                    if (e !is BackendError.Offline) save(inv.copy(proof = null))
                    state.update { it.copy(auth = it.auth.copy(joining = false)) }
                }
            }
            return
        }
        if (s.workspaces.isEmpty()) return
        val ws = inv.workspaceId
        if (ws != null && s.workspaces.any { it.id == ws }) {
            save(null)
            focusWorkspace(ws)
            return
        }
        busy = true
        scope.launch {
            try {
                withContext(io) { backend.inviteInfo(inv.token) }
                save(null)
                openJoin(inv.token)
            } catch (e: BackendError.Other) {
                save(null)
                // 404 after confirming: the invite was used, i.e. already joined. Read the list again and open it when it is there.
                if (e.status == 404) reloadWorkspaces(ws) else openJoin(inv.token)
            } catch (e: BackendError) {
                // Offline or signed out: kept for next time.
            } finally {
                busy = false
            }
        }
    }
}
