package com.notivelo.app.ui.settings

import com.notivelo.core.ConnectedApp
import com.notivelo.core.NotificationSettingsChange

/** What Settings, the inbox and the workspace screens can ask for. [AccountController] does them; the look scenes use [NoAccountActions]. */
interface AccountActions {
    fun setTheme(theme: String) {}
    fun setAccent(accent: String) {}

    /** Password: change it (the server signs the other devices out; this one keeps a new session). */
    fun changePassword(current: String, next: String) {}

    /** Your data: ask for the zip (it comes back in the state's export file to share, then [clearExport]). */
    fun exportMyData() {}
    fun clearExport() {}

    /** Delete account: the confirm dialog with what would happen, and the call with the password. */
    fun openDeleteAccount() {}
    fun closeDeleteAccount() {}
    fun deleteAccount(password: String) {}

    /** Notifications: read what the server has, change settings (shown at once, replaced by the answer), quiet hours per workspace, the calendar feed and a test. */
    fun loadNotifications() {}
    fun saveNotificationSettings(change: NotificationSettingsChange) {}
    fun setQuietHours(workspaceId: String, start: String, end: String) {}
    fun clearQuietHours(workspaceId: String) {}
    fun resetCalendarFeed() {}
    fun disableCalendarFeed() {}
    fun dismissCalendarFeedUrl() {}
    fun pickTimeZone(open: Boolean) {}
    fun sendTestNotification() {}

    /** Connected apps: list them, disconnect one (it loses access at once). */
    fun loadConnectedApps() {}
    fun disconnectApp(app: ConnectedApp) {}

    /** Security > Locked notes: read the status, set or change the password, lock now, reset with the sign-in password and an emailed code. */
    fun loadLockedNotes() {}
    fun saveLockedPassword(password: String, current: String?) {}
    fun lockNotesNow() {}
    fun startLockedReset(accountPassword: String) {}
    fun finishLockedReset(code: String, newPassword: String) {}
    fun clearLockedError() {}

    /** Security > Locked notes: turn fingerprint unlock on (needs this sign-in unlocked with the password, and one device check) or off. */
    fun setBiometricUnlock(on: Boolean) {}

    /** The inbox behind the bell: the unread count (polled), open it, mark one or all read, older ones. */
    fun refreshUnread() {}
    fun openInbox() {}
    fun closeInbox() {}
    fun markNotificationRead(id: String) {}
    fun markAllNotificationsRead() {}
    fun loadMoreNotifications() {}

    /** Missed @mentions (no push on Android): ask on sign-in and on return to the front (throttled); the notice's Open and close. */
    fun catchUpMentions() {}
    fun openMention() {}
    fun dismissMention() {}

    /** Workspaces: the workspace menu and its settings (General). [done] counts the calls that went through so a dialog can close itself. */
    fun openWorkspaceSettings(section: com.notivelo.app.data.SettingsSection) {}
    fun newWorkspaceDialog(open: Boolean) {}

    /** The workspace Trash: list, restore, delete forever, empty. */
    fun loadTrash() {}
    fun restoreFromTrash(entry: com.notivelo.core.TrashEntry) {}
    fun deleteForever(entry: com.notivelo.core.TrashEntry) {}
    fun emptyTrash() {}

    /** A trashed page read-only (Trash > the page's name): open, back to the list, Restore. */
    fun openTrashedPage(id: String, title: String) {}
    fun closeTrashedPage() {}
    fun restoreTrashedPage() {}

    /** The workspace activity feed: the newest page, older ones. */
    fun loadActivity() {}
    fun loadOlderActivity() {}

    /** Teams and tags (owners and admins): read them again, make, rename, recolour, set members, delete. */
    fun loadTeamsAndTags() {}
    fun createTeam(name: String, parentId: String?) {}
    fun renameTeam(id: String, name: String) {}
    fun recolorTeam(id: String, color: String) {}
    fun setTeamMembers(id: String, userIds: List<String>) {}
    fun deleteTeam(id: String) {}
    fun renameTag(id: String, name: String) {}
    fun recolorTag(id: String, color: String) {}
    fun deleteTag(id: String) {}

    /** Send feedback: open or close the dialog, keep the draft, send it with the app version. */
    fun openFeedback() {}
    fun closeFeedback() {}
    fun setFeedbackDraft(text: String) {}
    fun sendFeedback(appVersion: String) {}

    /** Admin stats: ask whether this user runs the server (when Settings opens; the section shows only then), read the numbers. */
    fun checkServerAdmin() {}
    fun loadAdminStats() {}
    fun createWorkspace(name: String) {}
    fun renameWorkspace(workspaceId: String, name: String) {}
    fun deleteWorkspace(workspaceId: String) {}
    fun leaveWorkspace(workspaceId: String) {}

    /** Backup and import (General): the workspace as a zip to share, and a new workspace from a picked export zip. */
    fun exportWorkspaceData(workspaceId: String) {}
    fun clearWorkspaceExport() {}
    fun importWorkspaceData(zip: ByteArray) {}
}

object NoAccountActions : AccountActions
