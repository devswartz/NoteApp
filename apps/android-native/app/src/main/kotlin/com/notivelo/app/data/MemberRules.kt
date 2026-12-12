package com.notivelo.app.data

import androidx.compose.runtime.Immutable
import com.notivelo.core.InviteResult
import com.notivelo.core.WorkspacePeople

/** The Members screen's state (null in [AppState.membersScreen] = closed). [people] is null while it loads. */
@Immutable
data class MembersState(
    val people: WorkspacePeople? = null,
    val busy: Boolean = false,
    val error: String? = null,
    /** Invite links by email: the server shows one only when it makes it (invite, resend), so they are kept for the screen's life. */
    val links: Map<String, String> = emptyMap(),
    /** The email whose link the banner shows. */
    val linkFor: String? = null,
    /** Counts invites sent, so the screen clears its email field. */
    val sent: Int = 0,
)

/** What a role may do in the Members screen (the web's `MembersPanel`, the server's rules). */
object MemberRules {
    val all = listOf("owner", "admin", "member", "viewer")

    /** Only owners and admins invite and manage. */
    fun canManage(role: String?) = role == "owner" || role == "admin"

    /** The roles the signed-in person may give, in the web's order: only an owner makes an owner. */
    fun rolesFor(myRole: String?): List<String> =
        if (myRole == "owner") listOf("member", "viewer", "admin", "owner") else listOf("member", "viewer", "admin")

    /** Whether the signed-in person ([myRole], [myId]) may change or remove [member] (the web: owners and admins, never themselves; only an owner touches an owner). */
    fun canChange(myRole: String?, myId: String?, memberId: String, memberRole: String) =
        canManage(myRole) && memberId != myId && (memberRole != "owner" || myRole == "owner")

    /** The roles a member can be switched to, in the web's order (Owner only for an owner). */
    fun changeRoles(myRole: String?): List<String> = if (myRole == "owner") listOf("owner", "admin", "member", "viewer") else listOf("admin", "member", "viewer")

    fun label(role: String) = role.replaceFirstChar { it.uppercase() }

    /** The web's `ROLE_HELP`. */
    fun help(role: String) = when (role) {
        "owner" -> "Full control, including deleting the workspace"
        "admin" -> "Manage members and all content"
        "member" -> "Create and edit pages and tasks"
        else -> "Read-only access to shared notebooks"
    }

    /** Enough of an address to send it (the server checks the rest). */
    fun looksLikeEmail(text: String): Boolean {
        val t = text.trim()
        val parts = t.split('@')
        if (parts.size != 2 || parts[0].isEmpty() || t.contains(' ')) return false
        val host = parts[1]
        return host.contains('.') && !host.startsWith('.') && !host.endsWith('.')
    }

    fun invitedToast(r: InviteResult, email: String) =
        if (r.status == "invited") {
            if (r.emailed) "Invite sent to $email. You can also copy the link." else "Invite created for $email: copy the link."
        } else {
            "$email is a member now"
        }

    fun resentToast(r: InviteResult, email: String) =
        if (r.emailed) "Invite sent again to $email" else "New link made for $email: copy it."
}
