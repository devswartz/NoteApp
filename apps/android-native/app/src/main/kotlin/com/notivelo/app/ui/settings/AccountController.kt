package com.notivelo.app.ui.settings

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.SessionStore
import com.notivelo.core.ConnectedApp
import com.notivelo.core.NotificationSettingsChange
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/**
 * The calls behind Settings, the inbox and the workspace screens, kept out of AppViewModel so the ViewModel stays small.
 * It writes [AppState.account] and says what went wrong through [AppState.notice]; a session that has ended calls [onSignedOut].
 */
class AccountController(
    internal val backend: Backend,
    private val store: SessionStore,
    private val scope: CoroutineScope,
    private val io: CoroutineDispatcher,
    internal val state: MutableStateFlow<AppState>,
    private val onSignedOut: () -> Unit,
    private val onWorkspaces: (select: String?) -> Unit = {},
    private val onTreeChanged: () -> Unit = {},
    private val onTeamsChanged: () -> Unit = {},
    internal val biometric: com.notivelo.app.data.BiometricUnlock? = null,
    /** Follows an in-app link (`/w/<ws>/p/<page>`) through the deep-link router: the mention notice's Open. */
    private val onOpenLink: (String) -> Unit = {},
    /** A task came back from the Trash (or left it for good): the task lists are read again. */
    private val onTasksChanged: () -> Unit = {},
    /** Workspace looks or the workspace order changed: the app shows them (and sorts its lists). */
    private val onWorkspaceLooks: (com.notivelo.app.data.WsLooks) -> Unit = {},
) : AccountActions {
    init {
        state.update { it.copy(account = it.account.copy(theme = store.theme ?: "hybrid", accent = store.accent ?: Accents.DEFAULT)) }
    }

    internal fun update(f: (AccountState) -> AccountState) {
        state.update { it.copy(account = f(it.account)) }
    }

    internal fun setNotice(text: String) {
        state.update { it.copy(notice = text) }
    }

    /** Tells the user what went wrong (the session ending signs out instead); [what] is the fallback sentence. */
    internal fun fail(e: Exception, what: String) {
        when (e) {
            is BackendError.SignedOut -> onSignedOut()
            is BackendError.Offline -> state.update { it.copy(notice = "Can't reach the server. Check your connection.") }
            is BackendError.Other -> state.update { it.copy(notice = e.message?.takeIf { m -> m.isNotBlank() } ?: what) }
            else -> state.update { it.copy(notice = what) }
        }
    }

    /** Runs [call] off the main thread, then [done] with its answer on the main one; a failure goes to [onError] (default: [fail] with [what]). */
    internal fun <T> run(what: String, call: () -> T, onError: ((Exception) -> Unit)? = null, done: (T) -> Unit) {
        scope.launch {
            try {
                done(withContext(io) { call() })
            } catch (e: Exception) {
                if (onError != null) onError(e) else fail(e, what)
            }
        }
    }

    // Appearance

    override fun setTheme(theme: String) {
        if (theme !in Accents.themes) return
        store.theme = theme
        update { it.copy(theme = theme) }
    }

    override fun setAccent(accent: String) {
        val id = Accents.byId(accent).id
        store.accent = id
        update { it.copy(accent = id) }
    }

    // Account: password, data export, delete account

    override fun changePassword(current: String, next: String) {
        if (state.value.account.password.busy || !PasswordRules.canSubmit(current, next, next)) return
        update { it.copy(password = it.password.copy(busy = true, error = null)) }
        run(
            "Could not change the password.",
            { backend.changePassword(current, next) },
            onError = { e ->
                if (e is BackendError.SignedOut) onSignedOut()
                else update { it.copy(password = it.password.copy(busy = false, error = messageOf(e, "Could not change the password."))) }
            },
        ) { signedIn ->
            // The server signed the other devices out and gave this one a fresh session: keep its token.
            store.refreshToken = signedIn.refreshToken
            update { it.copy(password = PasswordState(changes = it.password.changes + 1)) }
            state.update { it.copy(notice = "Password changed. Other devices have been signed out.") }
        }
    }

    override fun exportMyData() {
        if (state.value.account.export.busy) return
        update { it.copy(export = ExportState(busy = true)) }
        run(
            "Could not export your data.",
            { backend.exportMyData() },
            onError = { e ->
                update { it.copy(export = ExportState()) }
                fail(e, "Could not export your data.")
            },
        ) { f ->
            update { it.copy(export = ExportState(file = ExportFile(f.filename, f.bytes))) }
        }
    }

    override fun clearExport() {
        update { it.copy(export = ExportState()) }
    }

    override fun loadDeletionPreview() {
        run("Could not load what deleting would do.", { backend.accountDeletionPreview() }, onError = { }) { p ->
            update { a -> a.copy(deletion = a.deletion.copy(preview = p, shared = a.deletion.shared || p.deleteConfirm == "shared")) }
        }
    }

    override fun openDeleteAccount() {
        // What is known about a shared account stays (the card shows it); a password account starts fresh, as before.
        update { it.copy(deletion = if (it.deletion.step.isShared) it.deletion.copy(open = true, busy = false, error = null) else DeletionState(open = true)) }
        run("Could not load what deleting would do.", { backend.accountDeletionPreview() }, onError = { }) { p ->
            update { a -> if (a.deletion.open) a.copy(deletion = a.deletion.copy(preview = p, shared = a.deletion.shared || p.deleteConfirm == "shared")) else a }
        }
    }

    override fun closeDeleteAccount() {
        if (state.value.account.deletion.busy) return
        update { it.copy(deletion = if (it.deletion.step.isShared) it.deletion.copy(open = false, busy = false, error = null) else DeletionState()) }
    }

    override fun deleteAccount(password: String) {
        // An account on the shared login is deleted on its own page, never from here.
        if (password.isEmpty() || state.value.account.deletion.busy || state.value.account.deletion.step.isShared) return
        update { it.copy(deletion = it.deletion.copy(busy = true, error = null)) }
        run(
            "Could not delete the account.",
            { backend.deleteAccount(password) },
            onError = { e ->
                if (e is BackendError.SignedOut) onSignedOut()
                else if (e is BackendError.Other && e.code == DeletionRules.DELETE_AT_CORE) {
                    // The account is on the shared login after all: nothing was deleted. No password form from here on;
                    // read the preview again for the page to open.
                    update { it.copy(deletion = it.deletion.copy(busy = false, error = null, shared = true)) }
                    loadDeletionPreview()
                } else update { it.copy(deletion = it.deletion.copy(busy = false, error = messageOf(e, "Could not delete the account."))) }
            },
        ) {
            // The core has signed out; the app returns to its sign-in screen.
            onSignedOut()
        }
    }

    internal fun messageOf(e: Exception, what: String): String = when (e) {
        is BackendError.Offline -> "Can't reach the server. Check your connection."
        is BackendError.Other -> e.message?.takeIf { it.isNotBlank() } ?: what
        else -> what
    }

    // Notifications settings

    private fun notifications(f: (NotificationsState) -> NotificationsState) = update { it.copy(notifications = f(it.notifications)) }

    override fun loadNotifications() {
        run(
            "Could not load the notification settings.",
            { Triple(backend.notificationSettings(), backend.quietHours(), backend.calendarFeedEnabled()) },
            onError = { e ->
                notifications { it.copy(failed = true) }
                fail(e, "Could not load the notification settings.")
            },
        ) { (settings, quiet, feed) ->
            notifications { it.copy(loaded = true, failed = false, settings = settings, quiet = quiet, feedEnabled = feed) }
        }
    }

    override fun saveNotificationSettings(change: NotificationSettingsChange) {
        val before = state.value.account.notifications.settings ?: return
        notifications { it.copy(settings = NotificationRules.merge(before, change)) }
        run(
            "Could not save the notification settings.",
            { backend.updateNotificationSettings(change) },
            onError = { e ->
                notifications { it.copy(settings = before) }
                fail(e, "Could not save the notification settings.")
            },
        ) { saved ->
            notifications { it.copy(settings = saved) }
        }
    }

    override fun setQuietHours(workspaceId: String, start: String, end: String) {
        val before = state.value.account.notifications.quiet
        notifications { it.copy(quiet = NotificationRules.withQuiet(before, workspaceId, start, end)) }
        run(
            "Could not save the quiet hours.",
            { backend.setQuietHours(workspaceId, start, end) },
            onError = { e ->
                notifications { it.copy(quiet = before) }
                fail(e, "Could not save the quiet hours.")
            },
        ) { saved ->
            notifications { it.copy(quiet = NotificationRules.withQuiet(it.quiet, saved.workspaceId, saved.start, saved.end)) }
        }
    }

    override fun clearQuietHours(workspaceId: String) {
        val before = state.value.account.notifications.quiet
        notifications { n -> n.copy(quiet = n.quiet.filter { it.workspaceId != workspaceId }) }
        run(
            "Could not turn the quiet hours off.",
            { backend.clearQuietHours(workspaceId) },
            onError = { e ->
                notifications { it.copy(quiet = before) }
                fail(e, "Could not turn the quiet hours off.")
            },
        ) { }
    }

    override fun resetCalendarFeed() {
        run("Could not make the calendar link.", { backend.resetCalendarFeed() }) { url ->
            notifications { it.copy(feedEnabled = true, feedUrl = url) }
        }
    }

    override fun disableCalendarFeed() {
        run("Could not turn the calendar feed off.", { backend.disableCalendarFeed() }) {
            notifications { it.copy(feedEnabled = false, feedUrl = null) }
        }
    }

    override fun dismissCalendarFeedUrl() {
        notifications { it.copy(feedUrl = null) }
    }

    override fun pickTimeZone(open: Boolean) {
        notifications { it.copy(pickingTimeZone = open) }
    }

    override fun sendTestNotification() {
        run("Could not send a test notification.", { backend.sendTestNotification() }) { r ->
            state.update { it.copy(notice = NotificationRules.testMessage(r.sent.toInt())) }
        }
    }

    // Connected apps

    private fun connected(f: (ConnectedAppsState) -> ConnectedAppsState) = update { it.copy(connected = f(it.connected)) }

    override fun loadConnectedApps() {
        run(
            "Could not load the connected apps.",
            { backend.connectedApps() },
            onError = { e ->
                connected { it.copy(failed = true) }
                fail(e, "Could not load the connected apps.")
            },
        ) { apps ->
            connected { it.copy(loaded = true, failed = false, apps = apps) }
        }
    }

    override fun disconnectApp(app: ConnectedApp) {
        if (state.value.account.connected.busyId != null) return
        connected { it.copy(busyId = app.clientId) }
        run(
            "Could not disconnect the app.",
            { backend.disconnectApp(app.clientId); backend.connectedApps() },
            onError = { e ->
                connected { it.copy(busyId = null) }
                fail(e, "Could not disconnect the app.")
            },
        ) { apps ->
            connected { it.copy(apps = apps, busyId = null) }
            state.update { it.copy(notice = "${app.name} disconnected") }
        }
    }

    // Locked notes

    private val lockedCalls = LockedCalls(this)
    override fun loadLockedNotes() = lockedCalls.load()
    override fun saveLockedPassword(password: String, current: String?) = lockedCalls.save(password, current)
    override fun lockNotesNow() = lockedCalls.lockNow()
    override fun startLockedReset(accountPassword: String) = lockedCalls.startReset(accountPassword)
    override fun finishLockedReset(code: String, newPassword: String) = lockedCalls.finishReset(code, newPassword)
    override fun clearLockedError() = lockedCalls.clearError()
    override fun setBiometricUnlock(on: Boolean) = lockedCalls.setBiometric(on)

    // Request access to a notebook

    private val accessCalls = AccessRequestCalls(this)
    override fun checkAccessRequests() = accessCalls.check()
    override fun openRequestAccess(pageId: String) = accessCalls.openAsk(pageId)
    override fun closeRequestAccess() = accessCalls.closeAsk()
    override fun setRequestAccessRole(index: Int) = accessCalls.setAskRole(index)
    override fun setRequestAccessMessage(text: String) = accessCalls.setAskMessage(text)
    override fun sendRequestAccess() = accessCalls.send()
    override fun withdrawAccessRequest(id: String) = accessCalls.withdraw(id)
    override fun openAccessRequest(id: String) = accessCalls.open(id)
    override fun closeAccessRequest() = accessCalls.close()
    override fun setAccessRequestRole(index: Int) = accessCalls.setRole(index)
    override fun decideAccessRequest(approve: Boolean) = accessCalls.decide(approve)

    // Inbox

    private val inboxCalls = InboxCalls(this, onSignedOut, store, onOpenLink, calls = { catchUpCalls })
    override fun refreshUnread() = inboxCalls.refreshUnread()
    override fun openInbox() = inboxCalls.open()
    override fun closeInbox() = inboxCalls.close()
    override fun markNotificationRead(id: String) = inboxCalls.markRead(id)
    override fun markAllNotificationsRead() = inboxCalls.markAllRead()
    override fun dismissNotification(id: String) = inboxCalls.dismiss(id)
    override fun clearReadNotifications() = inboxCalls.clearRead()
    override fun loadMoreNotifications() = inboxCalls.loadMore()
    override fun showReadNotifications(on: Boolean) = inboxCalls.showRead(on)
    override fun catchUpMentions() = inboxCalls.catchUp()
    override fun openMention() = inboxCalls.openMention()
    override fun dismissMention() = inboxCalls.dismissMention()
    override fun appLeft() = inboxCalls.appLeft()
    override fun catchUpToastOff() = inboxCalls.toastOff()

    private val catchUpCalls = CatchUpCalls(this, onSignedOut)
    override fun showInboxTab(tab: com.notivelo.app.ui.notifications.InboxTab) = catchUpCalls.showTab(tab)
    override fun openCatchUp(scope: String?) = inboxCalls.open(com.notivelo.app.ui.notifications.InboxTab.CatchUp, scope)
    override fun refreshCatchUpCount() = catchUpCalls.refreshCount()
    override fun loadMoreCatchUp() = catchUpCalls.loadMore()
    override fun markCatchUpRead(scope: String) = catchUpCalls.markRead(scope)
    override fun catchUpPageSeen(pageId: String) = catchUpCalls.pageSeen(pageId)
    override fun loadFollowLevels() = catchUpCalls.loadFollow()
    override fun openFollow(notebookId: String?) = catchUpCalls.openFollow(notebookId)
    override fun setFollowLevel(id: String, level: com.notivelo.core.FollowLevel) = catchUpCalls.setFollow(id, level)
    override fun loadCatchUpSettings() = catchUpCalls.loadSettings()
    override fun saveCatchUpSettings(change: com.notivelo.core.CatchUpSettingsChange) = catchUpCalls.saveSettings(change)

    // Workspaces

    private val workspaceCalls = com.notivelo.app.ui.workspace.WorkspaceCalls(this, onWorkspaces, onWorkspaceLooks)
    override fun openWorkspaceSettings(section: com.notivelo.app.data.SettingsSection) = workspaceCalls.openSettings(section)
    override fun newWorkspaceDialog(open: Boolean) = workspaceCalls.newDialog(open)

    private val trashCalls = com.notivelo.app.ui.workspace.TrashCalls(this, onTreeChanged, onTasksChanged)
    override fun loadTrash() = trashCalls.load()
    override fun restoreFromTrash(entry: com.notivelo.core.TrashEntry) = trashCalls.restore(entry)
    override fun deleteForever(entry: com.notivelo.core.TrashEntry) = trashCalls.deleteForever(entry)
    override fun emptyTrash() = trashCalls.empty()
    override fun restoreTaskFromTrash(task: com.notivelo.core.TrashedTask) = trashCalls.restoreTask(task)
    override fun deleteTaskForever(task: com.notivelo.core.TrashedTask) = trashCalls.deleteTaskForever(task)
    override fun openTrashedPage(id: String, title: String) = trashCalls.openPage(id, title)
    override fun closeTrashedPage() = trashCalls.closePage()
    override fun restoreTrashedPage() = trashCalls.restorePage()

    private val activityCalls = com.notivelo.app.ui.workspace.ActivityCalls(this)
    override fun loadActivity() = activityCalls.load()
    override fun loadOlderActivity() = activityCalls.loadOlder()

    private val teamsCalls = com.notivelo.app.ui.workspace.TeamsCalls(this, onTeamsChanged)
    override fun loadTeamsAndTags() = teamsCalls.load()
    override fun createTeam(name: String, parentId: String?) = teamsCalls.createTeam(name, parentId)
    override fun renameTeam(id: String, name: String) = teamsCalls.renameTeam(id, name)
    override fun recolorTeam(id: String, color: String) = teamsCalls.recolorTeam(id, color)
    override fun setTeamMembers(id: String, userIds: List<String>) = teamsCalls.setTeamMembers(id, userIds)
    override fun deleteTeam(id: String) = teamsCalls.deleteTeam(id)
    override fun createTag(name: String) = teamsCalls.createTag(name)
    override fun renameTag(id: String, name: String) = teamsCalls.renameTag(id, name)
    override fun recolorTag(id: String, color: String) = teamsCalls.recolorTag(id, color)
    override fun deleteTag(id: String) = teamsCalls.deleteTag(id)
    override fun createTagColored(name: String, color: String) = teamsCalls.createTagColored(name, color)
    override fun loadTagUsage(done: (Map<String, Int>?) -> Unit) = teamsCalls.tagUsage(done)

    // Admin stats

    private val adminStatsCalls = AdminStatsCalls(this)
    override fun checkServerAdmin() = adminStatsCalls.check()
    override fun loadAdminStats() = adminStatsCalls.load()

    // Feedback

    private fun feedback(f: (FeedbackState) -> FeedbackState) = update { it.copy(feedback = f(it.feedback)) }

    override fun openFeedback() = feedback { it.copy(open = true) }
    override fun closeFeedback() = feedback { if (it.busy) it else it.copy(open = false) }
    override fun setFeedbackDraft(text: String) = feedback { it.copy(draft = text) }

    override fun sendFeedback(appVersion: String) {
        val f = state.value.account.feedback
        if (f.busy || !FeedbackRules.canSend(f.draft)) return
        feedback { it.copy(busy = true) }
        run(
            "Could not send your feedback.",
            { backend.sendFeedback(f.draft.trim(), FeedbackRules.page(state.value.workspaceId), appVersion, "android") },
            onError = { e ->
                feedback { it.copy(busy = false) }
                fail(e, "Could not send your feedback.")
            },
        ) {
            feedback { FeedbackState() }
            state.update { it.copy(notice = "Thanks, your feedback was sent.") }
        }
    }
    override fun createWorkspace(name: String) = workspaceCalls.create(name)
    override fun renameWorkspace(workspaceId: String, name: String) = workspaceCalls.rename(workspaceId, name)
    override fun createWorkspaceWithLook(name: String, icon: String?, iconColor: String?) = workspaceCalls.create(name, icon, iconColor)
    override fun setWorkspaceLook(workspaceId: String, icon: String?, iconColor: String?) = workspaceCalls.setLook(workspaceId, icon, iconColor)
    override fun moveWorkspace(workspaceId: String, delta: Int) = workspaceCalls.move(workspaceId, delta)
    override fun refreshWorkspaceLooks() = workspaceCalls.refreshLooks()
    override fun workspaceEmojiIcon(text: String): String? = backend.workspaceEmojiIcon(text)
    override fun deleteWorkspace(workspaceId: String) = workspaceCalls.delete(workspaceId)
    override fun leaveWorkspace(workspaceId: String) = workspaceCalls.leave(workspaceId)
    override fun exportWorkspaceData(workspaceId: String) = workspaceCalls.exportData(workspaceId)
    override fun clearWorkspaceExport() = workspaceCalls.clearExport()
    override fun importWorkspaceData(zip: ByteArray) = workspaceCalls.importData(zip)
}
