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
    /** The last failure was `core_reauth_required`: the screen offers "Sign in again" (with the identity core) under [error]. */
    val reauth: Boolean = false,
    /** What an invite can carry besides the role (the workspace's Teams, the notebooks you manage); null or both empty: no pickers. */
    val extras: com.notivelo.core.InviteExtras? = null,
)

/**
 * What the member screens may offer for one workspace (the core's `membershipPolicy`, online; null in the app until read, and on
 * servers or fakes without it: then [MemberRules]' role rules apply). [assignableRoles] is in menu order and empty when you can't
 * change roles; [blockedReason] is a full sentence to show when membership changes can't be made from this sign-in.
 */
@Immutable
data class MemberPolicy(
    val authority: String = "server",
    val myRole: String = "",
    val personal: Boolean = false,
    val canInvite: Boolean = false,
    val assignableRoles: List<String> = emptyList(),
    val canLeave: Boolean = true,
    val canRename: Boolean = false,
    val blockedReason: String? = null,
    val blockedCode: String? = null,
)

/** A workspace the core dropped from this device because the server no longer lists it (`takeRemovedWorkspaces`): one notice each. */
@Immutable
data class RemovedWorkspace(val workspaceId: String, val name: String, val droppedChanges: Int)

/** What a role may do in the Members screen (the web's `MembersPanel`, the server's rules). */
object MemberRules {
    val all = listOf("owner", "admin", "member", "viewer")

    /** Only owners and admins invite and manage. */
    fun canManage(role: String?) = role == "owner" || role == "admin"

    /** The roles the signed-in person may give when inviting, in the web's order: only an owner gives admin or owner (Q7). */
    fun rolesFor(myRole: String?): List<String> =
        if (myRole == "owner") listOf("member", "viewer", "admin", "owner") else listOf("member", "viewer")

    /**
     * Whether the signed-in person ([myRole], [myId]) may change or remove [member] (owners and admins, never themselves; Q7: an admin
     * only touches members and viewers, an owner anyone).
     */
    fun canChange(myRole: String?, myId: String?, memberId: String, memberRole: String) =
        canManage(myRole) && memberId != myId && (myRole == "owner" || memberRole == "member" || memberRole == "viewer")

    /** The roles a member can be switched to, in the web's order (Q7: admin and owner only for an owner). */
    fun changeRoles(myRole: String?): List<String> = if (myRole == "owner") listOf("owner", "admin", "member", "viewer") else listOf("member", "viewer")

    // With the core's [MemberPolicy] (null: not read, the rules above).

    /** Show the invite form: not in a personal workspace, nor when this sign-in can't change members. */
    fun canInvite(myRole: String?, policy: MemberPolicy?) =
        if (policy == null) canManage(myRole) else policy.canInvite && !policy.personal && policy.blockedReason == null

    /** The roles offered when inviting. */
    fun inviteRoles(myRole: String?, policy: MemberPolicy?): List<String> = policy?.assignableRoles ?: rolesFor(myRole)

    /** The roles offered in a member's role menu. */
    fun changeRoles(myRole: String?, policy: MemberPolicy?): List<String> = policy?.assignableRoles ?: changeRoles(myRole)

    /** Whether [memberId] (with [memberRole]) may be changed or removed: with a policy, only roles you may give, never yourself, never while blocked. */
    fun canChange(myRole: String?, myId: String?, memberId: String, memberRole: String, policy: MemberPolicy?) =
        if (policy == null) canChange(myRole, myId, memberId, memberRole)
        else policy.blockedReason == null && memberId != myId && memberRole in policy.assignableRoles

    /** Show Leave (the places that offer it keep their own conditions too). */
    fun canLeave(policy: MemberPolicy?) = policy?.canLeave ?: true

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
