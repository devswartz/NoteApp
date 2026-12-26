package com.notivelo.app.ui.share

import com.notivelo.core.AccessRequest
import com.notivelo.core.AccessRequestStatus
import com.notivelo.core.GrantRole

// "Request access" to a notebook (the web's RequestAccess.tsx and AccessRequestPage.tsx, v1.5.40): the state of its two dialogs and their small rules.
// The words are the core's (`accessRequest…`, one copy for every app).

/** The ask dialog, opened for a page that could not be shown. */
data class AskAccessState(val pageId: String, val role: Int = AccessRequestRules.ASK_DEFAULT, val message: String = "", val busy: Boolean = false, val error: String? = null)

/** The request a notification opened. [request] null: loading, or ([missing], [error]) it could not be read. */
data class AccessRequestView(
    val id: String,
    val request: AccessRequest? = null,
    val missing: Boolean = false,
    val error: String? = null,
    /** The role to give (an index of [AccessRequestRules.DECIDE_ROLES]). */
    val role: Int = 0,
    val busy: Boolean = false,
)

data class AccessRequestsState(
    /** The server knows access requests (asked when a page that can't be shown appears); "Request access" is hidden until it says so, as on the web. */
    val supported: Boolean = false,
    val ask: AskAccessState? = null,
    /** The requests sent this session, by the page they were asked from: its button is then the "Access requested" note. */
    val sent: Map<String, AccessRequest> = emptyMap(),
    val withdrawing: Boolean = false,
    val shown: AccessRequestView? = null,
)

object AccessRequestRules {
    /** The ask dialog's "Ask to": Edit is preselected; "Either" sends no role. */
    val ASK_ROLES = listOf("View", "Edit", "Either")
    const val ASK_DEFAULT = 1
    fun askRole(index: Int): GrantRole? = when (index) {
        0 -> GrantRole.VIEW
        1 -> GrantRole.EDIT
        else -> null
    }

    /** The roles someone who decides can give. */
    val DECIDE_ROLES = listOf("View", "Edit", "Manage")
    fun decideRole(index: Int): GrantRole = when (index) {
        2 -> GrantRole.MANAGE
        1 -> GrantRole.EDIT
        else -> GrantRole.VIEW
    }

    /** The role preselected when deciding: the one asked for, else View. */
    fun decideIndex(asked: GrantRole?): Int = when (asked) {
        GrantRole.MANAGE -> 2
        GrantRole.EDIT -> 1
        else -> 0
    }

    /** What a request offers the person looking at it. */
    enum class Actions { Decide, Withdraw, None }

    fun actions(r: AccessRequest): Actions = when {
        r.status != AccessRequestStatus.PENDING -> Actions.None
        r.canDecide -> Actions.Decide
        r.mine -> Actions.Withdraw
        else -> Actions.None
    }

    const val MAX_MESSAGE = 500

    /** The optional message as it is sent: trimmed, at most 500 characters (the web's maxLength). */
    fun message(text: String): String = text.trim().take(MAX_MESSAGE)

    /**
     * The request an `access_request` notification opens: the id in its link `/w/<workspace>/requests/<id>` (an ask to decide, or a decline).
     * None for the others (an approval links to the notebook). The core's `accessRequestIdInLink`, kept here as well so the inbox's rules run without it.
     */
    fun requestId(kind: String, link: String?): String? {
        if (kind != "access_request" || link == null) return null
        val parts = link.substringBefore('?').substringBefore('#').trim('/').split('/')
        return if (parts.size == 4 && parts[0] == "w" && parts[1].isNotEmpty() && parts[2] == "requests" && parts[3].isNotEmpty()) parts[3] else null
    }
}
