package com.notivelo.app.data

import java.net.URLDecoder

/**
 * An invite link the app was opened with (`https://<host>/invite/<token>#e=<proof>`, `notivelo://invite/<token>`), kept in the
 * [SessionStore] across restarts and the whole sign-up and confirmation (the web's `noteapp.pendingInvite` and `pendingInviteProof`).
 * [proof] is the emailed link's `#e=` (32 hex characters): it confirms the invited address at sign-up (`registerInvited`) or on
 * "Check your email" (`verifyInvite`). [workspaceId] and [email] come from the invite lookup; [email] fills in the sign-up form.
 * The same reading as the core's `parse_invite_link`, here so the JVM tests need no native library.
 */
data class PendingInvite(val token: String, val proof: String? = null, val workspaceId: String? = null, val email: String? = null) {
    /** Kept as four lines (token, proof, workspace, email); empty lines for what is not known. */
    fun encode(): String = listOf(token, proof.orEmpty(), workspaceId.orEmpty(), email.orEmpty()).joinToString("\n")

    /** The same link opened again keeps what was learnt about it; a new proof replaces the old one. */
    fun merge(newer: PendingInvite): PendingInvite =
        if (newer.token != token) newer else copy(proof = newer.proof ?: proof, workspaceId = newer.workspaceId ?: workspaceId, email = newer.email ?: email)

    companion object {
        private val PROOF = Regex("^[0-9a-f]{32}$")

        fun decode(s: String?): PendingInvite? {
            val parts = s?.split("\n") ?: return null
            val token = parts.getOrNull(0)?.takeIf { it.isNotBlank() } ?: return null
            fun at(i: Int) = parts.getOrNull(i)?.takeIf { it.isNotBlank() }
            return PendingInvite(token, at(1), at(2), at(3))
        }

        /** The invite a link holds (with its `#e=` proof when it has a good one), or null when it is not an invite link. */
        fun fromLink(link: String): PendingInvite? {
            val url = link.trim()
            val hash = url.substringAfter('#', "")
            val beforeHash = url.substringBefore('#').substringBefore('?')
            val path = when {
                beforeHash.startsWith("notivelo://") -> "/" + beforeHash.removePrefix("notivelo://")
                beforeHash.contains("://") -> beforeHash.substringAfter("://").let { r -> if ('/' in r) r.substring(r.indexOf('/')) else return null }
                else -> beforeHash
            }
            val rest = when {
                path.startsWith("/invite/") -> path.removePrefix("/invite/")
                path.startsWith("/invites/") -> path.removePrefix("/invites/")
                else -> return null
            }.trimEnd('/')
            if (rest.isEmpty() || '/' in rest) return null
            val token = try { URLDecoder.decode(rest.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { rest }
            val proof = hash.split('&').firstNotNullOfOrNull { kv -> kv.removePrefix("e=").takeIf { kv.startsWith("e=") } }?.takeIf { PROOF.matches(it) }
            return PendingInvite(token, proof)
        }
    }
}
