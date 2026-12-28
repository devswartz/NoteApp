package com.notivelo.app.ui.settings

import androidx.compose.runtime.Immutable
import com.notivelo.core.AccountDeletionPreview
import com.notivelo.core.ConnectedApp
import com.notivelo.core.NotificationSettings
import com.notivelo.core.NotificationSettingsChange
import com.notivelo.core.QuietHours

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
    val notifications: NotificationsState = NotificationsState(),
    val connected: ConnectedAppsState = ConnectedAppsState(),
    val locked: LockedNotesState = LockedNotesState(),
    val inbox: com.notivelo.app.ui.notifications.InboxState = com.notivelo.app.ui.notifications.InboxState(),
    val workspace: com.notivelo.app.ui.workspace.WorkspaceAdminState = com.notivelo.app.ui.workspace.WorkspaceAdminState(),
    val trash: com.notivelo.app.ui.workspace.TrashState = com.notivelo.app.ui.workspace.TrashState(),
    val activity: com.notivelo.app.ui.workspace.ActivityState = com.notivelo.app.ui.workspace.ActivityState(),
    val feedback: FeedbackState = FeedbackState(),
    val adminStats: AdminStatsState = AdminStatsState(),
    /** "Request access" to a notebook: the ask dialog and the request a notification opens (ui/share/AccessRequestModel.kt). */
    val access: com.notivelo.app.ui.share.AccessRequestsState = com.notivelo.app.ui.share.AccessRequestsState(),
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

/**
 * Delete account: the dialog (with what the server says would happen), the call in flight and the refusal (a wrong password).
 * [shared]: the server said the account is on the shared login (the preview's `deleteConfirm`, or DELETE refused with
 * `delete_at_core`); it stays set, so the password form never comes back for this account.
 */
@Immutable
data class DeletionState(
    val open: Boolean = false,
    val preview: AccountDeletionPreview? = null,
    val busy: Boolean = false,
    val error: String? = null,
    val shared: Boolean = false,
) {
    val step: DeleteStep get() = DeletionRules.step(if (shared) "shared" else preview?.deleteConfirm, preview?.sharedDeleteUrl)
}

/**
 * How "Delete account" is confirmed. [Password]: here, with the password (older servers say nothing). [Shared]: the account is
 * on the shared login and is deleted as a whole on the sign-in service's page, opened in the system browser with the server's
 * address unchanged. [SharedUnavailable]: shared, but the server sent no address that can be opened; the dialog says so.
 */
sealed interface DeleteStep {
    data object Password : DeleteStep
    data class Shared(val url: String) : DeleteStep
    data object SharedUnavailable : DeleteStep

    val isShared: Boolean get() = this !is Password
}

object DeletionRules {
    /** The server's error code when DELETE is refused because the account is on the shared login (409). */
    const val DELETE_AT_CORE = "delete_at_core"

    /** A shared account never gets the password form, and the app never builds the address: only the server's, only https. */
    fun step(confirm: String?, url: String?): DeleteStep {
        if (confirm != "shared") return DeleteStep.Password
        val ok = url != null && try {
            val u = java.net.URI(url)
            u.scheme.equals("https", ignoreCase = true) && !u.host.isNullOrEmpty()
        } catch (e: Exception) {
            false
        }
        return if (ok) DeleteStep.Shared(url!!) else DeleteStep.SharedUnavailable
    }
}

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
    fun names(list: List<String>) = list.joinToString(", ") { "“$it”" }

    /** Deleted for everyone: others are in them (also what an older server's list means). */
    fun forEveryone(p: AccountDeletionPreview): List<String> = p.deletedWorkspaces.filter { it.hasOthers != false }.map { it.name }

    /** Deleted with the account: nobody else is in them. */
    fun alone(p: AccountDeletionPreview): List<String> = p.deletedWorkspaces.filter { it.hasOthers == false }.map { it.name }

    fun lines(p: AccountDeletionPreview): List<Pair<String, String>> = buildList {
        if (forEveryone(p).isNotEmpty()) {
            add("Workspaces deleted for everyone" to " (you own them and there is no admin to hand them to): ${names(forEveryone(p))}.")
        }
        if (p.transferredWorkspaces.isNotEmpty()) {
            add("Handed over:" to " " + p.transferredWorkspaces.joinToString(", ") { "“${it.name}” to ${it.newOwnerName}" } + ".")
        }
        if (p.sharedOwnership.isNotEmpty()) add("Other owners carry on:" to " ${names(p.sharedOwnership.map { it.name })}.")
        if (p.leftWorkspaces.isNotEmpty()) add("You leave:" to " ${names(p.leftWorkspaces.map { it.name })}.")
    }
}

/** The Notifications section: what the server has, loaded when the section opens. */
@Immutable
data class NotificationsState(
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val settings: NotificationSettings? = null,
    val quiet: List<QuietHours> = emptyList(),
    val feedEnabled: Boolean? = null,
    /** The calendar feed's private link: the server shows it once, when it was made. */
    val feedUrl: String? = null,
    val pickingTimeZone: Boolean = false,
)

object NotificationRules {
    const val QUIET_START = "22:00"
    const val QUIET_END = "07:00"

    /** [s] with the fields [c] sets (the screen shows it at once; the server's answer replaces it). */
    fun merge(s: NotificationSettings, c: NotificationSettingsChange) = s.copy(
        timeZone = c.timeZone ?: s.timeZone,
        emailEnabled = c.emailEnabled ?: s.emailEnabled,
        defaultReminderTime = c.defaultReminderTime ?: s.defaultReminderTime,
        digestEnabled = c.digestEnabled ?: s.digestEnabled,
        digestTime = c.digestTime ?: s.digestTime,
    )

    fun withQuiet(list: List<QuietHours>, workspaceId: String, start: String, end: String): List<QuietHours> =
        list.filter { it.workspaceId != workspaceId } + QuietHours(workspaceId, start, end)

    /** The toast after "Send a test notification". */
    fun testMessage(sent: Int): String =
        if (sent > 0) "Test sent to $sent destination${if (sent == 1) "" else "s"}" else "Nothing to send to — turn on email reminders or push first"

    /** HH:mm for a picked time. */
    fun time(hour: Int, minute: Int) = "%02d:%02d".format(hour, minute)

    /** The hour and minute of an HH:mm string (midnight when it can't be read). */
    fun parse(t: String): Pair<Int, Int> {
        val parts = t.split(":")
        val h = parts.getOrNull(0)?.toIntOrNull()?.takeIf { it in 0..23 } ?: return 0 to 0
        val m = parts.getOrNull(1)?.toIntOrNull()?.takeIf { it in 0..59 } ?: 0
        return h to m
    }

    /** The time zones to pick from: every IANA region zone, sorted, with [current] and [device] included. */
    fun zones(all: Collection<String>, current: String, device: String): List<String> =
        (all.filter { it.contains('/') && !it.startsWith("Etc/") && !it.startsWith("SystemV/") } + listOf(current, device, "UTC"))
            .filter { it.isNotBlank() }.distinct().sorted()
}

/** Connected apps: the AI assistants the user allowed, loaded when the section opens. */
@Immutable
data class ConnectedAppsState(val loaded: Boolean = false, val failed: Boolean = false, val apps: List<ConnectedApp> = emptyList(), val busyId: String? = null)

object ConnectedAppRules {
    /** What the app may do, as the web's line says it. */
    fun scopeText(scopes: List<String>): String =
        if ("notes:write" in scopes) "Read your notes, write to your notes" else "Read your notes only"

    /** "3 Dec 2026" for an ISO instant; the text itself when it can't be read. */
    fun day(iso: String, zone: java.time.ZoneId = java.time.ZoneId.systemDefault(), locale: java.util.Locale = java.util.Locale.getDefault()): String = try {
        java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy", locale).format(java.time.Instant.parse(iso).atZone(zone))
    } catch (e: Exception) {
        iso
    }

    fun line(app: ConnectedApp): String =
        "Connected ${day(app.connectedAt)} · " + (app.lastUsedAt?.let { "Last used ${day(it)}" } ?: "Not used yet")
}

/** "Send feedback": the dialog (the draft survives a failed send and closing it; it is cleared only after a send that went through). */
@Immutable
data class FeedbackState(val open: Boolean = false, val draft: String = "", val busy: Boolean = false)

object FeedbackRules {
    const val MAX = 4000

    fun canSend(draft: String) = draft.trim().isNotEmpty() && draft.length <= MAX

    /** The in-app path the web sends: the workspace the user is in. */
    fun page(workspaceId: String?): String? = workspaceId?.let { "/w/$it" }
}

/**
 * Security > Locked notes: what the server says about the account's locked-notes password and this sign-in, a call in flight,
 * the server's refusal to show under the open dialog, whether the reset's code was emailed, and a counter that closes the dialog when a call went through.
 */
@Immutable
data class LockedNotesState(
    val loaded: Boolean = false,
    val failed: Boolean = false,
    val status: com.notivelo.core.LockedNotesStatus? = null,
    val busy: Boolean = false,
    val error: String? = null,
    val codeSent: Boolean = false,
    val done: Int = 0,
    /** The device can check (or fingerprint unlock is on already), and whether it is on for this device. */
    val biometricAvailable: Boolean = false,
    val biometricOn: Boolean = false,
)

/** The locked-notes password's checks, as the web states them (`MIN` in LockedNotes.tsx; the core allows 6 to 72 bytes). */
object LockedRules {
    const val MIN = 6
    const val MAX = 72

    /** What is wrong with a new password and its repeat so far (nothing typed is not an error), or null. */
    fun error(next: String, again: String): String? = when {
        next.isNotEmpty() && next.length < MIN -> "Use at least $MIN characters"
        next.toByteArray().size > MAX -> "Use at most $MAX characters"
        again.isNotEmpty() && again != next -> "The passwords didn’t match"
        else -> null
    }

    fun canSave(next: String, again: String) = next.length >= MIN && next.toByteArray().size <= MAX && next == again

    /** The row's line under "Locked-notes password". */
    fun passwordLine(hasPassword: Boolean, lockedPages: Int): String =
        if (hasPassword) "Set · $lockedPages locked page${if (lockedPages == 1) "" else "s"}"
        else "Not set yet. You’ll be asked to create one when you first lock a page."
}
