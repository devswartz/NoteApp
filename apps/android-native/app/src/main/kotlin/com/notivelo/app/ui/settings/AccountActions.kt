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
    /** Reads what deleting would do, for the Delete account card (it says so when the account is on the shared login). */
    fun loadDeletionPreview() {}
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
    /** A row's Dismiss: the notification is removed for good. */
    fun dismissNotification(id: String) {}
    /** "Clear read": the read notifications are removed for good; unread ones stay. */
    fun clearReadNotifications() {}
    fun loadMoreNotifications() {}
    /** For you: list read notifications too, or hide them again (this session only). */
    fun showReadNotifications(on: Boolean) {}

    /** Missed @mentions (no push on Android): ask on sign-in and on return to the front (throttled); the notice's Open and close. */
    fun catchUpMentions() {}
    fun openMention() {}
    fun dismissMention() {}

    /** The app went to the background: the next return measures its time away from now (the Catch up summary). */
    fun appLeft() {}

    /** The return toast's "Don't show again": the summary setting off (the toast closes). */
    fun catchUpToastOff() {}

    /** Catch up (the bell's second tab): switch tabs, open the panel on Catch up (scoped to a notebook or not), the count, more, mark read, seen. */
    fun showInboxTab(tab: com.notivelo.app.ui.notifications.InboxTab) {}
    fun openCatchUp(scope: String?) {}
    fun refreshCatchUpCount() {}
    fun loadMoreCatchUp() {}
    fun markCatchUpRead(scope: String) {}
    fun catchUpPageSeen(pageId: String) {}

    /** Follow levels: read them (the notebook menu, Settings), the Follow dialog of a notebook (null closes it), set one. */
    fun loadFollowLevels() {}
    fun openFollow(notebookId: String?) {}
    fun setFollowLevel(id: String, level: com.notivelo.core.FollowLevel) {}

    /** Settings → Notifications → Catch up. */
    fun loadCatchUpSettings() {}
    fun saveCatchUpSettings(change: com.notivelo.core.CatchUpSettingsChange) {}

    /** Workspaces: the workspace menu and its settings (General). [done] counts the calls that went through so a dialog can close itself. */
    fun openWorkspaceSettings(section: com.notivelo.app.data.SettingsSection) {}
    fun newWorkspaceDialog(open: Boolean) {}

    /** The workspace Trash: list, restore, delete forever, empty. */
    fun loadTrash() {}
    fun restoreFromTrash(entry: com.notivelo.core.TrashEntry) {}
    fun deleteForever(entry: com.notivelo.core.TrashEntry) {}
    fun emptyTrash() {}

    /** A task in the Trash (deleted on its own): back with its subtasks and its line, or gone for good. */
    fun restoreTaskFromTrash(task: com.notivelo.core.TrashedTask) {}
    fun deleteTaskForever(task: com.notivelo.core.TrashedTask) {}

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
    fun createTag(name: String) {}
    fun renameTag(id: String, name: String) {}
    fun recolorTag(id: String, color: String) {}
    fun deleteTag(id: String) {}

    /** Settings > Tags > New tag with the colour picked there (the web's tag editor). */
    fun createTagColored(name: String, color: String) {}

    /** Settings > Tags: how many tasks carry each tag (tag id to count), asked fresh; null when it could not be asked. */
    fun loadTagUsage(done: (Map<String, Int>?) -> Unit) = done(null)

    /** Send feedback: open or close the dialog, keep the draft, send it with the app version. */
    fun openFeedback() {}
    fun closeFeedback() {}
    fun setFeedbackDraft(text: String) {}
    fun sendFeedback(appVersion: String) {}

    /** Request access to a notebook: whether the server knows it, the ask dialog (for a page that can't be shown), and the request a notification opens. */
    fun checkAccessRequests() {}
    fun openRequestAccess(pageId: String) {}
    fun closeRequestAccess() {}
    fun setRequestAccessRole(index: Int) {}
    fun setRequestAccessMessage(text: String) {}
    fun sendRequestAccess() {}
    fun withdrawAccessRequest(id: String) {}
    fun openAccessRequest(id: String) {}
    fun closeAccessRequest() {}
    fun setAccessRequestRole(index: Int) {}
    fun decideAccessRequest(approve: Boolean) {}

    /** Admin stats: ask whether this user runs the server (when Settings opens; the section shows only then), read the numbers. */
    fun checkServerAdmin() {}
    fun loadAdminStats() {}
    fun createWorkspace(name: String) {}
    fun renameWorkspace(workspaceId: String, name: String) {}
    /** Workspace icon, colour and order (ui/workspace/WorkspaceIconPicker.kt, Settings > Workspaces). */
    fun createWorkspaceWithLook(name: String, icon: String?, iconColor: String?) {}
    fun setWorkspaceLook(workspaceId: String, icon: String?, iconColor: String?) {}
    fun moveWorkspace(workspaceId: String, delta: Int) {}
    fun refreshWorkspaceLooks() {}
    /** `emoji:<emoji>` for one typed emoji, else none. */
    fun workspaceEmojiIcon(text: String): String? = com.notivelo.app.data.WsLooks.emojiIcon(text)
    fun deleteWorkspace(workspaceId: String) {}
    fun leaveWorkspace(workspaceId: String) {}

    /** Backup and import (General): the workspace as a zip to share, and a new workspace from a picked export zip. */
    fun exportWorkspaceData(workspaceId: String) {}
    fun clearWorkspaceExport() {}
    fun importWorkspaceData(zip: ByteArray) {}
}

object NoAccountActions : AccountActions
