package com.notivelo.app.ui.settings

import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.share.AccessRequestRules
import com.notivelo.app.ui.share.AccessRequestView
import com.notivelo.app.ui.share.AccessRequestsState
import com.notivelo.app.ui.share.AskAccessState
import com.notivelo.core.accessRequestApprovedText
import com.notivelo.core.accessRequestAskError
import com.notivelo.core.accessRequestDeclinedText
import com.notivelo.core.accessRequestSentText

/** "Request access" to a notebook: asking, the request a notification opens, Approve / Decline and Withdraw, written onto the controller's state. */
internal class AccessRequestCalls(private val c: AccountController) {
    private fun access(f: (AccessRequestsState) -> AccessRequestsState) = c.update { it.copy(access = f(it.access)) }
    private val now: AccessRequestsState get() = c.state.value.account.access

    private fun shown(id: String, f: (AccessRequestView) -> AccessRequestView) = access { s ->
        val v = s.shown
        if (v != null && v.id == id) s.copy(shown = f(v)) else s
    }

    /** Ask the server once whether it knows access requests (an older one answers 404: nothing is offered). */
    fun check() {
        if (now.supported) return
        c.run("", { c.backend.accessRequests() }, onError = { }) { list -> access { it.copy(supported = list.supported) } }
    }

    fun openAsk(pageId: String) = access { it.copy(ask = AskAccessState(pageId)) }
    fun closeAsk() = access { if (it.ask?.busy == true) it else it.copy(ask = null) }
    fun setAskRole(index: Int) = access { it.copy(ask = it.ask?.copy(role = index)) }
    fun setAskMessage(text: String) = access { it.copy(ask = it.ask?.copy(message = text.take(AccessRequestRules.MAX_MESSAGE))) }

    fun send() {
        val a = now.ask ?: return
        if (a.busy) return
        access { it.copy(ask = a.copy(busy = true, error = null)) }
        c.run(
            "Could not send the request.",
            { c.backend.requestAccess(null, a.pageId, AccessRequestRules.askRole(a.role), AccessRequestRules.message(a.message)) },
            onError = { e ->
                if (e is BackendError.SignedOut) {
                    access { it.copy(ask = null) }
                    c.fail(e, "Could not send the request.")
                } else {
                    val status = (e as? BackendError.Other)?.status
                    // the web's words for "not in that workspace" and "you can already open it"; else the server's own
                    val text = if (status != null) accessRequestAskError(status.toUShort(), e.message ?: "") else c.messageOf(e, "Could not send the request.")
                    access { it.copy(ask = it.ask?.copy(busy = false, error = text)) }
                }
            },
        ) { r ->
            access { it.copy(ask = null, sent = it.sent + (a.pageId to r)) }
            c.setNotice(accessRequestSentText(r))
        }
    }

    fun withdraw(id: String) {
        if (now.withdrawing) return
        access { it.copy(withdrawing = true) }
        c.run(
            "Could not withdraw the request.",
            { c.backend.withdrawAccessRequest(id) },
            onError = { e ->
                access { it.copy(withdrawing = false) }
                c.fail(e, "Could not withdraw the request.")
                if (now.shown?.id == id) load(id)
            },
        ) {
            access { s -> s.copy(withdrawing = false, sent = s.sent.filterValues { it.id != id }) }
            c.setNotice("Request withdrawn")
            if (now.shown?.id == id) load(id)
        }
    }

    fun open(id: String) {
        access { it.copy(shown = AccessRequestView(id)) }
        load(id)
    }

    fun close() = access { if (it.shown?.busy == true) it else it.copy(shown = null) }
    fun setRole(index: Int) = access { it.copy(shown = it.shown?.copy(role = index)) }

    private fun load(id: String) {
        c.run(
            "Could not load the request.",
            { c.backend.accessRequest(id) },
            onError = { e ->
                if (e is BackendError.SignedOut) {
                    access { it.copy(shown = null) }
                    c.fail(e, "Could not load the request.")
                } else {
                    val missing = (e as? BackendError.Other)?.status == 404
                    shown(id) { it.copy(request = null, missing = missing, error = if (missing) null else c.messageOf(e, "Could not load the request.")) }
                }
            },
        ) { r ->
            shown(id) { v -> v.copy(request = r, missing = false, error = null, role = if (v.request == null) AccessRequestRules.decideIndex(r.role) else v.role) }
        }
    }

    fun decide(approve: Boolean) {
        val v = now.shown ?: return
        val r = v.request ?: return
        if (v.busy) return
        val role = AccessRequestRules.decideRole(v.role)
        shown(v.id) { it.copy(busy = true) }
        c.run(
            "Could not save.",
            { if (approve) c.backend.approveAccessRequest(r.id, role) else c.backend.declineAccessRequest(r.id) },
            onError = { e ->
                // Someone else decided meanwhile, or the requester left: say so and show the request as it is now.
                shown(v.id) { it.copy(busy = false) }
                c.fail(e, "Could not save.")
                load(v.id)
            },
        ) { done ->
            shown(v.id) { it.copy(busy = false, request = done) }
            c.setNotice(if (approve) accessRequestApprovedText(r, role) else accessRequestDeclinedText(r))
        }
    }
}
