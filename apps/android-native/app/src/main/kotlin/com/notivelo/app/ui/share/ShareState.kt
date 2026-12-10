package com.notivelo.app.ui.share

import androidx.compose.runtime.Immutable
import com.notivelo.core.PageInviteEntry
import com.notivelo.core.PageShareEntry
import com.notivelo.core.PageVersion
import com.notivelo.core.WorkspaceMember

/** The page Share dialog: who the page is shared with, its pending invites and the public link. */
@Immutable
data class ShareState(
    val pageId: String? = null,
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val shares: List<PageShareEntry> = emptyList(),
    val invites: List<PageInviteEntry> = emptyList(),
    /** The public "anyone with the link can view" address, null while the link is off. */
    val link: String? = null,
    /** A call in flight (the key of the row, "add" for the add box, "link" for the link switch). */
    val busy: String? = null,
    val error: String? = null,
    /** A line under the add box: who was shared with, or the invite link that was made. */
    val message: String? = null,
)

/** The page's saved versions (Version history). */
@Immutable
data class HistoryState(
    val pageId: String? = null,
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val versions: List<PageVersion> = emptyList(),
    val busy: String? = null,
    val error: String? = null,
)

interface ShareActions {
    fun load(pageId: String) {}
    fun shareWithMember(pageId: String, userId: String, canEdit: Boolean) {}
    fun shareByEmail(pageId: String, email: String, canEdit: Boolean) {}
    fun setEdit(pageId: String, userId: String, canEdit: Boolean) {}
    fun remove(pageId: String, userId: String) {}
    fun revokeInvite(pageId: String, email: String) {}

    /** Turn the public link on or off. */
    fun setLink(pageId: String, on: Boolean) {}
}

interface HistoryActions {
    fun load(pageId: String) {}

    /** Put a version back into the open page. */
    fun restore(versionId: String) {}
}

object NoShareActions : ShareActions
object NoHistoryActions : HistoryActions

/** Pure rules of the Share dialog (tested in `ShareTest`). */
object ShareRules {
    private val email = Regex("""^[^@\s]+@[^@\s]+\.[^@\s]+$""")

    fun emailOk(text: String) = email.matches(text.trim())

    /** Only owners and admins may share with someone outside the workspace (the server answers 403 otherwise). */
    fun canInviteOutside(role: String?) = role == "owner" || role == "admin"

    /** Members who match what was typed (name or email contains it), are not already on the page and are not the signed-in user. */
    fun candidates(members: List<WorkspaceMember>, shares: List<PageShareEntry>, meId: String?, query: String): List<WorkspaceMember> {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return emptyList()
        val taken = shares.map { it.userId }.toSet()
        return members.filter { m ->
            m.id != meId && m.id !in taken && (m.name.lowercase().contains(q) || m.email.lowercase().contains(q))
        }.take(6)
    }

    /** A viewer in the workspace only views whatever the share says. */
    fun effectiveEdit(share: PageShareEntry, memberRole: String?) = share.canEdit && memberRole != "viewer"

    /** The line under a person's name. */
    fun subline(share: PageShareEntry): String = if (share.member) share.email else share.email + " (not in the workspace)"

    fun linkNote(on: Boolean) = if (on) "Anyone with the link can view this page without signing in." else "Anyone with the link can view. Off."

    fun inviteToast(url: String?, emailed: Boolean) = when {
        emailed -> "Invite sent"
        url != null -> "Invite link made"
        else -> "Invited"
    }
}
