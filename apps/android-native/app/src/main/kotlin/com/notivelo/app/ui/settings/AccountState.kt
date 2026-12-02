package com.notivelo.app.ui.settings

import androidx.compose.runtime.Immutable
import com.notivelo.core.AccountDeletionPreview

/**
 * Everything Settings, the notification inbox and the workspace screens hold that [com.notivelo.app.data.AppState] doesn't already:
 * one value, written by [AccountController] only. Each part has its own field so a screen reads just its own.
 */
@Immutable
data class AccountState(
    /** The theme (`light`, `dark`, `hybrid`, `system`) and accent id, kept per device. */
    val theme: String = "hybrid",
    val accent: String = Accents.DEFAULT,
    val password: PasswordState = PasswordState(),
    val export: ExportState = ExportState(),
    val deletion: DeletionState = DeletionState(),
) {
    /** What stays when the session ends: the device's own choices, nothing of the account. */
    fun signedOut() = AccountState(theme = theme, accent = accent)
}

/** The Password card: a call in flight, the server's refusal to show under the form, and a counter that clears the form when a change went through. */
@Immutable
data class PasswordState(val busy: Boolean = false, val error: String? = null, val changes: Int = 0)

/** A file the system should share (the data export); the screen writes it to the cache and clears it. */
@Immutable
class ExportFile(val name: String, val bytes: ByteArray)

@Immutable
data class ExportState(val busy: Boolean = false, val file: ExportFile? = null)

/** Delete account: the dialog (with what the server says would happen), the call in flight and the refusal (a wrong password). */
@Immutable
data class DeletionState(
    val open: Boolean = false,
    val preview: AccountDeletionPreview? = null,
    val busy: Boolean = false,
    val error: String? = null,
)

/** The Password card's checks, as the web's form states them. */
object PasswordRules {
    const val MIN = 8
    const val MAX = 72

    /** What is wrong with the new password and its confirmation so far (nothing typed is not an error), or null. */
    fun error(next: String, confirm: String): String? = when {
        next.isNotEmpty() && next.length < MIN -> "At least $MIN characters"
        next.length > MAX -> "At most $MAX characters"
        confirm.isNotEmpty() && confirm != next -> "Passwords don't match"
        else -> null
    }

    fun canSubmit(current: String, next: String, confirm: String): Boolean =
        current.isNotEmpty() && next.isNotEmpty() && confirm.isNotEmpty() && error(next, confirm) == null
}

/** The sentences of "Delete account" for what [preview] says will happen to the user's workspaces; empty lists say nothing. */
object DeletionText {
    private fun names(list: List<String>) = list.joinToString(", ") { "“$it”" }

    fun lines(p: AccountDeletionPreview): List<Pair<String, String>> = buildList {
        if (p.deletedWorkspaces.isNotEmpty()) {
            add("Workspaces deleted for everyone" to " (you own them and there is no admin to hand them to): ${names(p.deletedWorkspaces.map { it.name })}.")
        }
        if (p.transferredWorkspaces.isNotEmpty()) {
            add("Handed over:" to " " + p.transferredWorkspaces.joinToString(", ") { "“${it.name}” to ${it.newOwnerName}" } + ".")
        }
        if (p.sharedOwnership.isNotEmpty()) add("Other owners carry on:" to " ${names(p.sharedOwnership.map { it.name })}.")
        if (p.leftWorkspaces.isNotEmpty()) add("You leave:" to " ${names(p.leftWorkspaces.map { it.name })}.")
    }
}
