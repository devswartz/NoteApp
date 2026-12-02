package com.notivelo.app.ui.workspace

import androidx.compose.runtime.Immutable
import com.notivelo.core.InviteInfo
import com.notivelo.core.SharedPageEntry

/** The "Join with an invite link" dialog: what was typed, what the server says the link is for, and a call in flight. */
@Immutable
data class JoinState(
    val text: String = "",
    val info: InviteInfo? = null,
    /** The token [info] was read for (accepting uses it, not the text typed since). */
    val token: String? = null,
    val busy: Boolean = false,
    val error: String? = null,
)

/** Joining by invite link, and "Shared with me". */
@Immutable
data class ExtrasState(
    val join: JoinState? = null,
    val shared: List<SharedPageEntry> = emptyList(),
)

interface ExtrasActions {
    /** Open the dialog; a [token] (from a link that was opened) is looked up at once. */
    fun openJoin(token: String?) {}
    fun closeJoin() {}
    fun setJoinText(text: String) {}
    fun lookUpInvite() {}
    fun acceptInvite() {}

    /** Read "Shared with me" again; remove a page from it (your own share ends). */
    fun loadShared() {}
    fun removeShared(pageId: String) {}
}

object NoExtrasActions : ExtrasActions

/** The token of an invite link: the part after `/invite/` or `/invites/` (query and fragment dropped), or the last part of the text, or the text itself. */
fun inviteToken(text: String): String {
    val t = text.trim().substringBefore('#').substringBefore('?').trimEnd('/')
    val parts = t.split('/').filter { it.isNotEmpty() }
    val i = parts.indexOfFirst { it == "invite" || it == "invites" }
    return when {
        i >= 0 && i + 1 < parts.size -> parts[i + 1]
        parts.isNotEmpty() -> parts.last()
        else -> t
    }
}

/** What the dialog says about an invite (the web's wording; page invites name the page). */
object JoinText {
    fun headline(i: InviteInfo): String = i.page?.let { "${i.invitedByName} shared “${it.title.ifEmpty { "Untitled" }}” with you" }
        ?: "${i.invitedByName} invited you to “${i.workspaceName}”"

    fun detail(i: InviteInfo): String = i.page?.let { "In “${i.workspaceName}”. You can ${if (it.canEdit) "edit" else "view"} it." } ?: "You join as ${i.role}."

    fun confirmLabel(i: InviteInfo, busy: Boolean) = if (busy) "Joining…" else if (i.page != null) "Open the page" else "Join"

    fun joinedNotice(i: InviteInfo) = if (i.page != null) "The page is shared with you" else "You joined “${i.workspaceName}”"
}
