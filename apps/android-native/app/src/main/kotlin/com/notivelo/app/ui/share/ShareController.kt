package com.notivelo.app.ui.share

import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.PageHandle
import com.notivelo.app.ui.pages.PagesState
import com.notivelo.core.PageShares
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Runs a backend call off the main thread and says what went wrong in plain words. */
class Calls(
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    private val onSignedOut: () -> Unit,
) {
    fun <T> run(call: () -> T, onError: (String) -> Unit, done: (T) -> Unit) {
        scope.launch {
            try {
                done(withContext(io) { call() })
            } catch (e: BackendError.SignedOut) {
                onSignedOut()
            } catch (e: Exception) {
                onError(
                    when (e) {
                        is BackendError.Offline -> "Can't reach the server. Check your connection."
                        else -> e.message?.takeIf { it.isNotBlank() } ?: "Something went wrong."
                    },
                )
            }
        }
    }
}

/** The page Share dialog's calls (`TreeDialog.Share`). Writes [PagesState.share]. */
class ShareController(
    private val backend: Backend,
    private val calls: Calls,
    private val update: ((PagesState) -> PagesState) -> Unit,
) : ShareActions {
    private fun share(f: (ShareState) -> ShareState) = update { it.copy(share = f(it.share)) }

    override fun load(pageId: String) {
        share { ShareState(pageId = pageId) }
        // The lists and the link load together; the dialog shows them once both are in.
        calls.run(
            { backend.pageShares(pageId) to backend.pageShareLink(pageId) },
            onError = { m -> share { it.copy(failed = true, error = m) } },
        ) { (shares, link) ->
            share { if (it.pageId != pageId) it else it.copy(loaded = true, failed = false, error = null, shares = shares.shares, invites = shares.invites, link = link) }
        }
    }

    private fun write(pageId: String, busy: String, call: () -> PageShares, message: String? = null) {
        share { it.copy(busy = busy, error = null, message = null) }
        calls.run(call, onError = { m -> share { it.copy(busy = null, error = m) } }) { s ->
            share { if (it.pageId != pageId) it else it.copy(busy = null, shares = s.shares, invites = s.invites, message = message) }
        }
    }

    override fun shareWithMember(pageId: String, userId: String, canEdit: Boolean) {
        write(pageId, "add", { backend.sharePageWithMember(pageId, userId, canEdit).shares }, "Shared")
    }

    override fun shareByEmail(pageId: String, email: String, canEdit: Boolean) {
        share { it.copy(busy = "add", error = null, message = null) }
        calls.run({ backend.sharePageByEmail(pageId, email.trim(), canEdit) }, onError = { m -> share { it.copy(busy = null, error = m) } }) { r ->
            share {
                if (it.pageId != pageId) {
                    it
                } else {
                    it.copy(
                        busy = null, shares = r.shares.shares, invites = r.shares.invites,
                        message = if (r.status == "shared") "Shared" else ShareRules.inviteToast(r.inviteUrl, r.emailed),
                    )
                }
            }
        }
    }

    override fun setEdit(pageId: String, userId: String, canEdit: Boolean) {
        write(pageId, userId, { backend.setPageShareEdit(pageId, userId, canEdit) })
    }

    override fun remove(pageId: String, userId: String) {
        write(pageId, userId, { backend.removePageShare(pageId, userId) })
    }

    override fun revokeInvite(pageId: String, email: String) {
        write(pageId, "invite:$email", { backend.revokePageInvite(pageId, email) })
    }

    override fun setLink(pageId: String, on: Boolean) {
        share { it.copy(busy = "link", error = null, message = null) }
        calls.run(
            {
                if (on) {
                    backend.createPageShareLink(pageId)
                } else {
                    backend.deletePageShareLink(pageId)
                    null
                }
            },
            onError = { m -> share { it.copy(busy = null, error = m) } },
        ) { url ->
            share { if (it.pageId != pageId) it else it.copy(busy = null, link = url) }
        }
    }
}

/** Version history's calls (`TreeDialog.History`). Writes [PagesState.history]. */
class HistoryController(
    private val backend: Backend,
    private val calls: Calls,
    private val update: ((PagesState) -> PagesState) -> Unit,
    private val handle: () -> PageHandle?,
    private val onRestored: () -> Unit,
) : HistoryActions {
    private fun history(f: (HistoryState) -> HistoryState) = update { it.copy(history = f(it.history)) }

    override fun load(pageId: String) {
        history { HistoryState(pageId = pageId) }
        calls.run({ backend.pageVersions(pageId) }, onError = { m -> history { it.copy(failed = true, error = m) } }) { list ->
            history { if (it.pageId != pageId) it else it.copy(loaded = true, versions = list) }
        }
    }

    override fun restore(versionId: String) {
        val h = handle() ?: return
        history { it.copy(busy = versionId, error = null) }
        calls.run({ h.restoreVersion(versionId) }, onError = { m -> history { it.copy(busy = null, error = m) } }) {
            update { PagesState(favourites = it.favourites) }
            onRestored()
        }
    }
}
