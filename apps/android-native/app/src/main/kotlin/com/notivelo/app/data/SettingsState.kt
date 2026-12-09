package com.notivelo.app.data

import androidx.compose.runtime.Immutable
import com.notivelo.core.User

/** The sections of Settings (the web's `SECTIONS`, the ones that work here), in the order of its nav. */
enum class SettingsSection(val title: String, val description: String?, val group: String) {
    Profile("Profile", "How you appear to your team, and how you sign in.", "Account"),
    Workspaces("Workspaces", "Every workspace you’re in: people, Teams, tags, notebooks, and which one is your default.", "Account"),
    Appearance("Appearance", "How the app looks on this device.", "Account"),
    Security("Security", "Locked notes, and locking the app on this device.", "Account"),
    Notifications("Notifications", "How and when you hear about due tasks.", "Account"),
    ConnectedApps("Connected apps", "AI assistants and other apps you’ve allowed to use your notes.", "Account"),
    Shortcuts("Keyboard shortcuts", "Keys the editor answers to with a hardware keyboard.", "App"),
    About("About", null, "App"),
    AdminStats("Admin stats", "Health and usage numbers for this server. Only server admins see this.", "Server"),
    General("General", "Name, backups and imports for this workspace.", "Workspace"),
    Teams("Teams", "Groups of people that tasks can belong to, with subteams.", "Workspace"),
    Tags("Tags", "Labels for tasks, shared across the workspace.", "Workspace"),
    Trash("Trash", "Deleted pages, sections and notebooks stay here for 60 days, then they are removed for good.", "Workspace"),
    Activity("Activity", "Who changed what in this workspace, newest first.", "Workspace"),

    ;

    companion object {
        /** The sections of the personal settings (Account and App) or of the workspace's (the Workspace group), in nav order. */
        fun of(workspace: Boolean, admin: Boolean = false): List<SettingsSection> = groups(workspace, admin).flatMap { g -> entries.filter { it.group == g } }

        /** The nav's groups; "Server" (Admin stats) only for a server admin ([admin]), in the personal settings. */
        fun groups(workspace: Boolean, admin: Boolean = false): List<String> =
            if (workspace) listOf("Workspace") else if (admin) listOf("Account", "App", "Server") else listOf("Account", "App")
    }
}

/** Settings open: the section on screen (the phone's list when null; the tablet shows Profile then) and the pending saves. */
@Immutable
data class SettingsState(
    val section: SettingsSection? = null,
    /** The workspace's settings (its Workspace group) rather than the personal ones. */
    val workspace: Boolean = false,
    val saving: Boolean = false,
    /** A page from the Trash opened read-only (Workspace settings > Trash), over the section. */
    val trashedPage: TrashedPage? = null,
    /** Settings > About > Third-party notices open over the About section. */
    val notices: Boolean = false,
)

/** A trashed page being read: [info] once the core has read its saved document, [failed] when it could not be read. */
@Immutable
data class TrashedPage(
    val id: String,
    val title: String,
    val info: com.notivelo.core.PageInfo? = null,
    val failed: String? = null,
    val restoring: Boolean = false,
)

/** The avatar colours the web offers (`COLORS` in shared/config.ts). */
val AVATAR_COLORS = listOf("#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6")

/** What the Save button would send: the name (trimmed) and colour that differ from the user's, or null when nothing would change. */
fun profileChanges(user: User, name: String, color: String): Pair<String?, String?>? {
    val n = name.trim().takeIf { it.isNotEmpty() && it != user.name }
    val c = color.takeIf { !it.equals(user.color, ignoreCase = true) }
    return if (n == null && c == null) null else n to c
}
