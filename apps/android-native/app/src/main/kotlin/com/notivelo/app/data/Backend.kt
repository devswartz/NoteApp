package com.notivelo.app.data

import com.notivelo.app.ink.InkFrame
import com.notivelo.app.ink.InkOp
import com.notivelo.app.ink.InkPick
import com.notivelo.app.ink.InkSelect
import com.notivelo.app.edit.CoreTextEngine
import com.notivelo.app.edit.TextEngine
import com.notivelo.core.Core
import com.notivelo.core.CoreException
import com.notivelo.core.EditorSession
import com.notivelo.core.ImageTarget
import com.notivelo.core.LiveEnd
import com.notivelo.core.LivePage
import com.notivelo.core.LivePageListener
import com.notivelo.core.LiveStatus
import com.notivelo.core.PageInfo
import com.notivelo.core.readPage
import com.notivelo.core.SearchResults
import com.notivelo.core.SignedIn
import com.notivelo.core.NewTaskInput
import com.notivelo.core.Task
import com.notivelo.core.TaskChanges
import com.notivelo.core.TaskDetail
import com.notivelo.core.TaskRecurrence
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
import com.notivelo.core.NotesTarget
import com.notivelo.core.WsExistence
import com.notivelo.core.WsMemory
import com.notivelo.core.parseQuickAdd
import com.notivelo.core.wsMemoryKey
import com.notivelo.core.wsMemoryLoad
import com.notivelo.core.wsMemoryPatch
import com.notivelo.core.wsMemoryResolveNotes
import com.notivelo.core.wsNotesPath
import com.notivelo.core.wsPagePath
import com.notivelo.core.wsPathPage
import com.notivelo.core.resolveMember
import com.notivelo.core.resolveTeam
import com.notivelo.core.Tree
import com.notivelo.core.User
import com.notivelo.core.Workspace
import com.notivelo.core.WorkspaceMember
import com.notivelo.core.InviteResult
import com.notivelo.core.WorkspacePeople

const val DEFAULT_SERVER = "https://app.notiveloapp.com"

/** What the app needs from the server, in the core's own record types. Blocking: call from `Dispatchers.IO`. */
/** What "Create account" does on the first sign-in screen when accounts are made at the core (core `CoreSignup`). */
enum class CoreSignUp { OFF, DIRECT, EXPLAIN, INVITE }

/** What the sign-in screen offers for the Universal Core (core `SignInOptions`). */
data class CoreSignInInfo(
    /** "Sign in with <name>": null when the server doesn't advertise the core. */
    val name: String? = null,
    /** The email + password form (false once the server has switched to the core only). */
    val passwords: Boolean = true,
    val signUp: CoreSignUp = CoreSignUp.OFF,
)

interface Backend {
    /** A window's Back / Forward history (NavBack.kt): the core's where the core is loaded. */
    fun placeHistory(): PlaceHistory = NoPlaceHistory

    /** The place kept per workspace (the core's ws_memory, pure: no server call): [json] with [place] kept for [workspaceId], or null when nothing changed. */
    fun rememberPlace(json: String, user: String?, workspaceId: String, place: WsPlace, notebookId: String?, sectionId: String?): String? = null

    /** Where Notes opens in [workspaceId]: the place kept in [json] while it is still in [tree], else that page's section, else its notebook; null: nothing kept. */
    fun keptPlace(json: String, user: String?, workspaceId: String, tree: Tree): WsPlace? = null

    fun signIn(server: String, email: String, password: String): SignedIn

    /** Create an account and sign in to it (the server may refuse: sign-ups closed, address taken). The address is confirmed by email: see [resendVerification]. */
    fun register(server: String, name: String, email: String, password: String): SignedIn = throw BackendError.Other("Creating an account is not available.")

    /** Send the confirmation email again; true when the address was confirmed already (nothing sent). */
    fun resendVerification(): Boolean = throw BackendError.Other("Email confirmation is not available.")
    /** [register] from an invite link: with its [proof] the invited address starts confirmed and has joined the workspace. */
    fun registerInvited(server: String, name: String, email: String, password: String, token: String, proof: String?): SignedIn = register(server, name, email, password)
    /** The 6-digit code from the confirmation email (core `verify_email_code`). */
    fun verifyEmailCode(code: String): Unit = throw BackendError.Other("Email confirmation is not available.")
    /** Confirm the address with an emailed invite link's proof and join (core `verify_invite`): the joined workspace's id. */
    fun verifyInvite(token: String, proof: String): String? = throw BackendError.Other("Email confirmation is not available.")

    /** "Sign in with <core>" (docs/design/core-auth-migration.md §6): the button's name when [server] advertises the Universal Core, else null. */
    fun coreSignInName(server: String): String? = null
    /** The same with what the screen needs for "Create account" (web `coreSignupEntry`). */
    fun coreSignInInfo(server: String): CoreSignInInfo = CoreSignInInfo(name = coreSignInName(server))
    /** Start a core sign-in: the URL to open in the browser (Custom Tabs). */
    fun beginCoreSignIn(server: String, redirectUri: String): String = throw BackendError.Other("Organisation sign-in is not available.")
    /** Finish it with the callback URL the browser sent back to the app. */
    /** Start a core sign-up: the same, opening the core's sign-up page when the core offers one. */
    fun beginCoreSignUp(server: String, redirectUri: String): String = beginCoreSignIn(server, redirectUri)
    fun finishCoreSignIn(server: String, callbackUrl: String): SignedIn = throw BackendError.Other("Organisation sign-in is not available.")

    /** The signed-in user as the server has them now ("I've verified, continue" re-reads emailVerified). */
    fun profile(): User = throw BackendError.Other("The profile is not available.")

    /** Tell the server about a crash the app kept (`POST /client-errors`, only logged there). */
    fun reportClientError(message: String, stack: String?, source: String?, version: String?, userAgent: String?) {}

    /** Resume a session from its refresh token. [BackendError.SignedOut] when it no longer works. */
    fun restore(server: String, refreshToken: String): SignedIn

    /** The current refresh token (it rotates: store it again after calls). */
    fun refreshToken(): String?
    fun cachedWorkspaces(): List<Workspace>?
    fun workspaces(): List<Workspace>
    fun cachedTree(workspaceId: String): Tree?
    fun tree(workspaceId: String): Tree
    fun tasks(workspaceId: String): List<Task>

    /** The workspace's tasks as last stored on this device (local, instant), or null: what a cold start offline shows. */
    fun cachedTasks(workspaceId: String): List<Task>? = null

    /** The workspace's people, for the `@` menu. Empty when unknown. */
    fun members(workspaceId: String): List<WorkspaceMember> = emptyList()

    /** Names for task assignees (the workspace's members, then the page's people); those with no name here are left out. */
    fun taskPeople(workspaceId: String, pageId: String?, userIds: List<String>): List<com.notivelo.core.TaskPerson> = emptyList()

    /** [taskPeople] from what this device already holds. */
    fun cachedTaskPeople(workspaceId: String, pageId: String?, userIds: List<String>): List<com.notivelo.core.TaskPerson> = emptyList()

    /** The workspace's members and (owners and admins only) pending invites: the Members screen. */
    fun people(workspaceId: String): WorkspacePeople = throw BackendError.Other("Members are not available.")

    /** Invite by email with a role (member when null). The result says if they were added or invited, and carries the invite link. */
    fun inviteMember(workspaceId: String, email: String, role: String?): InviteResult = throw BackendError.Other("Invites are not available.")

    /** What an invite can carry besides the role (core `invite_extras`): the workspace's Teams and the notebooks you manage. Both empty: no pickers. */
    fun inviteExtras(workspaceId: String): com.notivelo.core.InviteExtras = com.notivelo.core.InviteExtras(emptyList(), emptyList())

    /** [inviteMember], also naming Teams to add the person to and notebooks to give them on joining (core `invite_member_with`). */
    fun inviteMemberWith(workspaceId: String, email: String, role: String?, teamIds: List<String>, notebooks: List<com.notivelo.core.InviteNotebook>): InviteResult =
        throw BackendError.Other("Invites are not available.")

    /** Send a pending invite again with a fresh link. */
    fun resendInvite(workspaceId: String, email: String): InviteResult = throw BackendError.Other("Invites are not available.")

    /** Change a member's role (owner, admin, member, viewer) and take a member out of the workspace. */
    fun setMemberRole(workspaceId: String, userId: String, role: String): Unit = throw BackendError.Other("Changing a role is not available.")
    fun removeMember(workspaceId: String, userId: String): Unit = throw BackendError.Other("Removing a member is not available.")

    /** What the member screens may offer here (who manages members, the roles you may give, Leave, a blocked sentence). Online; null: not available. */
    fun membershipPolicy(workspaceId: String): MemberPolicy? = null

    /** Workspaces dropped from this device because the server no longer lists them, each once (local). */
    fun takeRemovedWorkspaces(): List<RemovedWorkspace> = emptyList()

    /** Invite links: what a link or token is for, and accepting it as the signed-in user. */
    fun inviteInfo(token: String): com.notivelo.core.InviteInfo = throw BackendError.Other("Invite links are not available.")
    /** [inviteInfo] before signing in, on [server]. */
    fun inviteInfoAt(server: String, token: String): com.notivelo.core.InviteInfo = inviteInfo(token)
    fun acceptInvite(token: String): com.notivelo.core.AcceptedInvite = throw BackendError.Other("Invite links are not available.")

    /** Pages shared with you one by one, across workspaces (online only). */
    fun sharedPages(): List<com.notivelo.core.SharedPageEntry> = emptyList()
    fun revokeInvite(workspaceId: String, email: String) {}

    /** Tick or untick a task; returns it as the server has it. */
    fun setTaskDone(taskId: String, done: Boolean): Task

    /** The workspace's tasks with every field (team, repeat rule, ...). Empty when unknown. */
    fun taskDetails(workspaceId: String): List<TaskDetail> = emptyList()
    fun teams(workspaceId: String): List<TaskTeam> = emptyList()
    fun tags(workspaceId: String): List<TaskTag> = emptyList()

    /** Change fields of a task; returns it as the server has it. */
    fun updateTask(taskId: String, changes: TaskChanges): TaskDetail = throw BackendError.Other("Editing tasks is not available.")
    fun deleteTask(taskId: String) {}

    /** New tasks like these for copies of boxes pasted onto [pageId] (the web's cloneTask): old id to new id (`Core.cloneTasksForPage`). */
    fun cloneTasksForPage(pageId: String, taskIds: List<String>): Map<String, String> = emptyMap()

    /** A deleted box brought back: its tasks out of the Trash without placing their lines again (`Core.restoreTasksKeepLines`); how many came back. */
    fun restoreTasksKeepLines(taskIds: List<String>): Int = 0

    /** Quick add: parses [text] (the web's words), resolves @people, #tags and +team, creates the task. [dueDate] is the default date. */
    fun quickAdd(workspaceId: String, text: String, today: String, meId: String, dueDate: String?, pageId: String?): Task =
        throw BackendError.Other("Adding tasks is not available.")

    /**
     * A subtask from the task sheet (the web's `Subtasks`): [text] is a quick-add line (date, time, priority, @person); the
     * subtask is assigned to the @person, else to the parent's assignee [parentAssigneeId].
     */
    fun createSubtask(workspaceId: String, parentId: String, pageId: String?, text: String, today: String, meId: String, parentAssigneeId: String?): Task =
        throw BackendError.Other("Adding tasks is not available.")

    /** Search page titles and text and task titles, best match first in each list. Online only. */
    fun search(workspaceId: String, query: String, limit: Int): SearchResults = SearchResults(emptyList(), emptyList())

    /** The first date of a repeat rule on or after [from] (YYYY-MM-DD), for a rule set on a task with no date. */
    fun firstOccurrence(rule: TaskRecurrence, from: String): String = from

    /** Upload a file into the workspace (onto the page when given). Blocking, up to 25 MB; the server's refusals come as [BackendError.Other] with its message. */
    fun uploadFile(workspaceId: String, pageId: String?, filename: String, data: ByteArray): Uploaded =
        throw BackendError.Other("Uploads are not available.")

    /** A stored file's bytes (`/uploads/...`), fetched with the session. Blocking. */
    fun downloadFile(url: String): Downloaded = throw BackendError.Other("Files are not available.")

    /** The page as last stored on the device, if any (instant). */
    fun cachedPage(pageId: String): PageInfo?

    /** Rename a page; set or clear (null) its icon (an emoji, cut to 16 characters by the server). The tree refreshes after. */
    fun renamePage(pageId: String, title: String): Unit = throw BackendError.Other("Renaming pages is not available.")
    fun setPageIcon(pageId: String, icon: String?): Unit = throw BackendError.Other("Page icons are not available.")

    /** The pages that link to [pageId] with [[...]], newest edit first. Online only. */
    fun backlinks(pageId: String): List<com.notivelo.core.BacklinkInfo> = emptyList()

    /** The workspace's saved page templates; use one on a page (the server copies its tasks and files and answers its content). */
    fun templates(workspaceId: String): List<com.notivelo.core.TemplateInfo> = emptyList()
    fun useTemplate(templateId: String, pageId: String): com.notivelo.core.TemplateContent = throw BackendError.Other("Templates are not available.")

    /** Rename a saved template, or delete it (its creator or an admin; the pages made from it are untouched). */
    fun renameTemplate(templateId: String, name: String): Unit = throw BackendError.Other("Templates are not available.")
    fun deleteTemplate(templateId: String): Unit = throw BackendError.Other("Templates are not available.")

    /** Comment threads on a page (ui/page/Comments.kt): list, start, reply, resolve or reopen, edit, delete. */
    fun pageComments(pageId: String): List<com.notivelo.core.CommentThread> = throw BackendError.Other("Comments are not available.")
    fun addCommentThread(pageId: String, threadId: String, quote: String, body: String): com.notivelo.core.CommentThread = throw BackendError.Other("Comments are not available.")
    fun replyToCommentThread(threadId: String, body: String): com.notivelo.core.CommentThread = throw BackendError.Other("Comments are not available.")
    fun setCommentThreadResolved(threadId: String, resolved: Boolean): com.notivelo.core.CommentThread = throw BackendError.Other("Comments are not available.")
    fun editComment(commentId: String, body: String): com.notivelo.core.CommentThread = throw BackendError.Other("Comments are not available.")
    fun deleteComment(commentId: String): Boolean = throw BackendError.Other("Comments are not available.")
    fun deleteCommentThread(threadId: String): Unit = throw BackendError.Other("Comments are not available.")

    /** A page made from a `[[` link's "Create" row (edit/Suggestions.kt): a blank page titled [title] in [sectionId]; its id. */
    fun createLinkedPage(sectionId: String, title: String): String = throw BackendError.Other("Creating a page is not available.")

    /** Version history (ui/page/VersionHistory.kt): the page's saved versions, newest first; one version's boxes for the preview. */
    fun pageVersions(pageId: String): List<com.notivelo.core.PageVersion> = throw BackendError.Other("Version history is not available.")
    fun pageVersionContent(pageId: String, versionId: String): List<com.notivelo.core.BoxContent> = throw BackendError.Other("Version history is not available.")

    /** Open a page live: [events] are called on a core thread. [PageHandle.close] ends it. */
    fun openPage(pageId: String, events: PageEvents): PageHandle
    fun signOut()

    /** Change the name and/or avatar colour (null leaves it); returns the user as the server has them. */
    fun updateProfile(name: String?, color: String?): User = throw BackendError.Other("Editing the profile is not available.")

    /** Saved views of All tasks: yours and the shared ones, in order; save one (the web's query JSON), overwrite its query, delete. Online only. */
    fun taskViews(workspaceId: String): List<com.notivelo.core.TaskViewInfo> = emptyList()
    fun createTaskView(workspaceId: String, name: String, queryJson: String, shared: Boolean): com.notivelo.core.TaskViewInfo =
        throw BackendError.Other("Saved views are not available.")
    fun updateTaskViewQuery(id: String, queryJson: String): com.notivelo.core.TaskViewInfo = throw BackendError.Other("Saved views are not available.")
    fun deleteTaskView(id: String) {}

    // Tasks across workspaces (core rewrite/tasks-ws-core; docs/rewrite/tasks-workspaces-calendar.md). Saved views belong to the user
    // and span workspaces; empty workspace ids = all. The defaults read the per-workspace views above (no list or calendar kept).

    /** Every personal view and the shared views of [workspaceIds] (stored; offline the stored list). */
    fun savedViews(workspaceIds: List<String>): List<com.notivelo.core.SavedViewInfo> =
        workspaceIds.ifEmpty { cachedWorkspaces().orEmpty().map { it.id } }.flatMap { ws -> taskViews(ws).map { LegacyViews.saved(it) } }.distinctBy { it.id }
    fun cachedSavedViews(workspaceIds: List<String>): List<com.notivelo.core.SavedViewInfo>? = null
    fun createSavedView(
        name: String, queryJson: String, workspaceIds: List<String>,
        presentation: com.notivelo.core.SavedViewPresentation, calendarMode: com.notivelo.core.SavedViewCalendarMode?,
    ): com.notivelo.core.SavedViewInfo {
        val ws = workspaceIds.firstOrNull() ?: cachedWorkspaces()?.firstOrNull()?.id ?: throw BackendError.Other("Saved views are not available.")
        return LegacyViews.saved(createTaskView(ws, name, queryJson, false))
    }
    fun updateSavedView(id: String, changes: com.notivelo.core.SavedViewChanges): com.notivelo.core.SavedViewInfo =
        LegacyViews.saved(updateTaskViewQuery(id, changes.queryJson ?: throw BackendError.Other("Saved views are not available.")))
    fun deleteSavedView(id: String) = deleteTaskView(id)

    /** Bulk changes per task across workspaces, with what was skipped; null: not available here (the app then writes task by task). */
    fun bulkSetTasksAcross(ids: List<String>, changes: TaskChanges): com.notivelo.core.TaskBulkOutcome? = null
    fun bulkTasksAcross(ids: List<String>, action: com.notivelo.core.TaskBulkAction): com.notivelo.core.TaskBulkOutcome? = null

    /** Live saved-view updates: [onChange] (off the main thread) after a `saved-views` event; the events socket, after sign-in. */
    fun listenSavedViews(onChange: (() -> Unit)?) {}
    fun startServerEvents() {}
    fun stopServerEvents() {}

    /** Your reminders on a task (per person), add one, remove one. Online only. */
    fun taskReminders(taskId: String): List<com.notivelo.core.TaskReminder> = emptyList()
    fun addReminder(taskId: String, spec: com.notivelo.core.ReminderSpec): com.notivelo.core.TaskReminder = throw BackendError.Other("Reminders are not available.")
    fun deleteReminder(reminderId: String) {}

    /** A new tag in the workspace (the task detail's "Create tag"). */
    fun createTag(workspaceId: String, name: String, color: String): TaskTag = throw BackendError.Other("Tags are not available.")

    /** Settings > Tags: the workspace's tags with how many tasks carry each, fresh from the server. */
    fun tagUsage(workspaceId: String): List<com.notivelo.core.TagUsage> = emptyList()

    // Account (Settings > Profile: password, your data, delete account)

    /** The password changed: the other sessions are gone and this one has a fresh refresh token. */
    fun changePassword(currentPassword: String, newPassword: String): SignedIn = throw BackendError.Other("Changing the password is not available.")

    /** A zip of everything the user owns. */
    fun exportMyData(): com.notivelo.core.DataExportFile = throw BackendError.Other("Exporting is not available.")

    /** What deleting the account would do to the user's workspaces. */
    fun accountDeletionPreview(): com.notivelo.core.AccountDeletionPreview = throw BackendError.Other("Deleting the account is not available.")

    /** Deletes the account for good; the core signs out. */
    fun deleteAccount(password: String): Unit = throw BackendError.Other("Deleting the account is not available.")

    // Notification settings (Settings > Notifications)
    fun notificationSettings(): com.notivelo.core.NotificationSettings = throw BackendError.Other("Notification settings are not available.")
    fun updateNotificationSettings(change: com.notivelo.core.NotificationSettingsChange): com.notivelo.core.NotificationSettings = throw BackendError.Other("Notification settings are not available.")
    fun quietHours(): List<com.notivelo.core.QuietHours> = emptyList()
    fun setQuietHours(workspaceId: String, start: String, end: String): com.notivelo.core.QuietHours = throw BackendError.Other("Quiet hours are not available.")
    fun clearQuietHours(workspaceId: String) {}
    fun calendarFeedEnabled(): Boolean = false

    /** Makes a new feed link (the old one stops); the full URL is only known now. */
    fun resetCalendarFeed(): String = throw BackendError.Other("The calendar feed is not available.")
    fun disableCalendarFeed() {}
    fun sendTestNotification(): com.notivelo.core.TestNotificationResult = throw BackendError.Other("Test notifications are not available.")

    // Connected apps (Settings > Connected apps)
    fun connectedApps(): List<com.notivelo.core.ConnectedApp> = emptyList()
    fun disconnectApp(clientId: String) {}

    // Locked notes (Settings > Security)
    fun lockedNotesStatus(): com.notivelo.core.LockedNotesStatus = throw BackendError.Other("Locked notes are not available.")
    fun setLockedNotesPassword(password: String, currentPassword: String?): String? = throw BackendError.Other("Locked notes are not available.")
    fun lockLockedNotes() {}

    /** Activity on a locked page pushes the lapse back (about every minute); `unlocked` false: it lapsed. */
    fun keepLockedNotesUnlocked(): com.notivelo.core.LockKeepalive = throw BackendError.Other("Locked pages are not available.")
    fun startLockedNotesReset(accountPassword: String) {}
    fun finishLockedNotesReset(code: String, newPassword: String) {}

    // Inbox (the bell)
    fun notifications(limit: UInt?, before: String?): com.notivelo.core.NotificationPage = throw BackendError.Other("The inbox is not available.")
    fun unreadNotificationCount(): Int = 0
    fun markNotificationRead(id: String) {}
    fun markAllNotificationsRead() {}
    /** Removes one notification for good (the row's Dismiss), read or not. */
    fun dismissNotification(id: String) {}
    /** Removes every read notification for good ("Clear read"); unread ones stay. */
    fun clearReadNotifications() {}

    /** Unread @mentions newer than [seenAfter] (this device's marker), for the catch-up notice; null when nothing is new. Online only. */
    fun mentionCatchUp(seenAfter: String?): com.notivelo.core.MentionCatchUp? = null

    // Catch up (the bell's second tab, the Follow levels, the merged return toast; crates/nv-core/src/catch_up_feed.rs).
    // Defaults: a server without Catch up (supported false everywhere), so nothing new shows.

    /** The Catch up list (20 pages a call); [scope] a notebook id for "Catch up on this notebook". Offline: the kept list, `offline` true. */
    fun catchUpFeed(cursor: String?, scope: String?): com.notivelo.core.CatchUpFeed =
        com.notivelo.core.CatchUpFeed(supported = false, enabled = false, offline = false, generatedAt = "", groups = emptyList(), totalPages = 0u, nextCursor = null)

    /** The quiet grey count of the Catch up tab; never part of the bell or launcher badge. */
    fun catchUpCount(): com.notivelo.core.CatchUpTabCount =
        com.notivelo.core.CatchUpTabCount(supported = false, enabled = false, toast = false, pages = 0u, changes = 0u, notebooks = 0u)

    /** Mark read: [scope] "all", a notebook id or a page id, [upTo] the list's `generatedAt`. Queued offline. */
    fun catchUpMarkRead(scope: String, upTo: String) {}

    /** The page has been open in the foreground for 3 s. Never fails. */
    fun catchUpPageSeen(pageId: String) {}

    fun followLevels(): com.notivelo.core.FollowLevels = com.notivelo.core.FollowLevels(supported = false, items = emptyList())
    fun followLevel(id: String): com.notivelo.core.FollowLevel? = null
    fun setFollowLevel(id: String, level: com.notivelo.core.FollowLevel): com.notivelo.core.FollowEntry =
        throw BackendError.Other("Following is not available.")

    fun catchUpSettings(): com.notivelo.core.CatchUpSettings =
        com.notivelo.core.CatchUpSettings(supported = false, catchUp = false, toast = false, pushMentions = true, pushFollowed = true)
    fun updateCatchUpSettings(change: com.notivelo.core.CatchUpSettingsChange): com.notivelo.core.CatchUpSettings =
        throw BackendError.Other("Catch up is not available.")

    /**
     * The one return toast (mentions and Catch up merged) after [awaySecs] away. The default is today's mention notice alone
     * ([mentionCatchUp]), so a backend without Catch up behaves as before.
     */
    fun catchUpReturnSummary(awaySecs: ULong, mentionsSeenAfter: String?): com.notivelo.core.ReturnSummary? =
        mentionCatchUp(mentionsSeenAfter)?.let { m ->
            com.notivelo.core.ReturnSummary(
                text = com.notivelo.app.ui.notifications.MentionRules.text(m.count.toInt(), m.pageTitle, m.title),
                mention = m, changes = 0u, notebooks = 0u, pages = 0u, openTab = com.notivelo.core.BellTab.FOR_YOU,
            )
        }

    // Workspaces (create, rename, delete, leave)
    fun createWorkspace(name: String): String = throw BackendError.Other("Creating a workspace is not available.")
    fun exportWorkspace(workspaceId: String): com.notivelo.core.DataExportFile = throw BackendError.Other("Exporting is not available.")
    fun importWorkspace(zip: ByteArray): com.notivelo.core.ImportedWorkspaceInfo = throw BackendError.Other("Importing is not available.")
    fun renameWorkspace(workspaceId: String, name: String) {}

    // Workspace icon, colour and order (data/WorkspaceLooks.kt)
    /** Icons, colours and the user's workspace order as last stored on this device. */
    fun cachedWorkspaceLooks(): WsLooks = WsLooks()
    /** The same from the server (and stored); offline it throws and the stored values stay. */
    fun refreshWorkspaceLooks(): WsLooks = cachedWorkspaceLooks()
    /** Sets a workspace's icon and colour as given (none: the folder / no colour). Owners and admins. */
    fun setWorkspaceLook(workspaceId: String, icon: String?, iconColor: String?) {}
    fun createWorkspaceWithLook(name: String, icon: String?, iconColor: String?): String = createWorkspace(name)
    /** Saves the user's order of their workspaces (all the ids); answers the order as saved. */
    fun setWorkspaceOrder(ids: List<String>): List<String> = ids
    /** `emoji:<emoji>` for one typed emoji, else none (the core's rule). */
    fun workspaceEmojiIcon(text: String): String? = WsLooks.emojiIcon(text)
    /** [ids] with [id] moved one place up or down, or none at that end (the core's rule). */
    fun movedWorkspaceOrder(ids: List<String>, id: String, delta: Int): List<String>? = WsLooks.moved(ids, id, delta)
    fun deleteWorkspace(workspaceId: String) {}
    fun leaveWorkspace(workspaceId: String) {}

    // Trash
    fun trash(workspaceId: String): List<com.notivelo.core.TrashEntry> = throw BackendError.Other("The Trash is not available.")
    fun restoreFromTrash(workspaceId: String, kind: com.notivelo.core.TrashKind, id: String): String? = throw BackendError.Other("The Trash is not available.")
    fun deleteForever(workspaceId: String, kind: com.notivelo.core.TrashKind, id: String) {}
    fun emptyTrash(workspaceId: String): Int = 0

    /** The tasks in the workspace's Trash (each deleted on its own, with its subtasks), newest first (`Core.trashedTasks`). */
    fun trashedTasks(workspaceId: String): List<com.notivelo.core.TrashedTask> = emptyList()

    /** A task back from the Trash with its subtasks and its line (`Core.restoreTask`); false when it can't come back. */
    fun restoreTask(taskId: String): Boolean = throw BackendError.Other("The Trash is not available.")

    /** A task in the Trash deleted for good, with its subtasks (`Core.deleteTaskForever`). */
    fun deleteTaskForever(taskId: String) {}

    /** A page in the Trash read without opening it live (the core's `pageDocument`, then `readPage`). */
    fun trashedPage(pageId: String): PageInfo = throw BackendError.Other("The Trash is not available.")

    // Teams and tags
    fun createTeam(workspaceId: String, name: String, color: String?, parentId: String?, memberIds: List<String>): com.notivelo.core.TaskTeam = throw BackendError.Other("Teams are not available.")
    fun renameTeam(teamId: String, name: String): com.notivelo.core.TaskTeam = throw BackendError.Other("Teams are not available.")
    fun recolorTeam(teamId: String, color: String): com.notivelo.core.TaskTeam = throw BackendError.Other("Teams are not available.")
    fun setTeamMembers(teamId: String, userIds: List<String>): com.notivelo.core.TaskTeam = throw BackendError.Other("Teams are not available.")
    fun deleteTeam(teamId: String) {}
    fun renameTag(tagId: String, name: String): com.notivelo.core.TaskTag = throw BackendError.Other("Tags are not available.")
    fun recolorTag(tagId: String, color: String): com.notivelo.core.TaskTag = throw BackendError.Other("Tags are not available.")
    fun deleteTag(tagId: String) {}

    // Activity
    fun activity(workspaceId: String, limit: UInt?, before: Long?): List<com.notivelo.core.ActivityEntry> = throw BackendError.Other("Activity is not available.")

    // Feedback
    fun sendFeedback(message: String, page: String?, clientVersion: String, platform: String): Boolean = throw BackendError.Other("Feedback is not available.")

    // Server admin (Settings > Admin stats): whether the signed-in user runs this server, and its health and usage numbers.
    fun isServerAdmin(): Boolean = false
    fun serverAdminStats(): com.notivelo.core.AdminStats = throw BackendError.Other("Admin stats are not available.")

    // Tree edits (ui/pages): create, rename, delete to Trash, move, copy. Writes refresh the core's tree; the app reads it again with [tree].
    fun createNotebook(workspaceId: String, name: String, color: String?, visibility: String?): com.notivelo.core.NewNotebook = throw BackendError.Other("Creating a notebook is not available.")
    fun renameNotebook(notebookId: String, name: String): Unit = throw BackendError.Other("Renaming is not available.")
    fun deleteNotebook(notebookId: String): Unit = throw BackendError.Other("Deleting is not available.")
    fun createSection(notebookId: String, name: String, parentId: String?, color: String?): String = throw BackendError.Other("Creating a section is not available.")
    fun renameSection(sectionId: String, name: String): Unit = throw BackendError.Other("Renaming is not available.")
    fun deleteSection(sectionId: String): Unit = throw BackendError.Other("Deleting is not available.")
    fun moveSection(sectionId: String, notebookId: String, parentId: String?, index: Int?): Unit = throw BackendError.Other("Moving is not available.")
    /** Reorder a notebook among the others of its workspace ([index] 0 first; null: last). */
    fun moveNotebook(notebookId: String, index: Int?): Unit = throw BackendError.Other("Moving is not available.")
    fun copySection(sectionId: String, notebookId: String?): String = throw BackendError.Other("Copying is not available.")
    fun createPage(sectionId: String, title: String?): String = throw BackendError.Other("Creating a page is not available.")
    /** [keepOpenTasks]: the page's open tasks stay in the task list without a page instead of going to the Trash with it. */
    fun deletePage(pageId: String, keepOpenTasks: Boolean = false): Unit = throw BackendError.Other("Deleting is not available.")
    /**
     * The delete sent at once, when the server is reachable and no tree change waits (`Core.deletePage` …): true when the item is in the
     * Trash now, so the toast's Undo can restore it. False: nothing was sent, and the caller queues the delete (no Undo until it is sent).
     */
    fun deleteNow(kind: com.notivelo.core.TrashKind, id: String, keepOpenTasks: Boolean = false): Boolean = false
    fun movePage(pageId: String, sectionId: String?, index: Int?): Unit = throw BackendError.Other("Moving is not available.")
    fun copyPage(pageId: String, sectionId: String?): String = throw BackendError.Other("Copying is not available.")

    /**
     * Move a notebook to another workspace with all it holds ([dryRun]: nothing changes; the answer says what the move would do, for
     * the confirm step). A server from before the call answers [BackendError.Other] with status 404 and no code.
     */
    fun moveNotebookToWorkspace(notebookId: String, workspaceId: String, dryRun: Boolean): com.notivelo.core.NotebookWorkspaceMove =
        throw BackendError.Other("Moving a notebook to another workspace is not available.")

    // Page sharing and version history (ui/share, ui/pages)
    fun pageShares(pageId: String): com.notivelo.core.PageShares = throw BackendError.Other("Sharing is not available.")
    fun sharePageWithMember(pageId: String, userId: String, canEdit: Boolean): com.notivelo.core.PageShareResult = throw BackendError.Other("Sharing is not available.")
    fun sharePageByEmail(pageId: String, email: String, canEdit: Boolean): com.notivelo.core.PageShareResult = throw BackendError.Other("Sharing is not available.")
    fun setPageShareEdit(pageId: String, userId: String, canEdit: Boolean): com.notivelo.core.PageShares = throw BackendError.Other("Sharing is not available.")
    fun removePageShare(pageId: String, userId: String): com.notivelo.core.PageShares = throw BackendError.Other("Sharing is not available.")
    fun revokePageInvite(pageId: String, email: String): com.notivelo.core.PageShares = throw BackendError.Other("Sharing is not available.")

    /** The page's public link, null when sharing by link is off. */
    fun pageShareLink(pageId: String): String? = throw BackendError.Other("Sharing is not available.")
    fun createPageShareLink(pageId: String): String = throw BackendError.Other("Sharing is not available.")
    fun deletePageShareLink(pageId: String): Unit = throw BackendError.Other("Sharing is not available.")

    fun setNotebookColor(notebookId: String, color: String): Unit = throw BackendError.Other("Changing the colour is not available.")
    fun setSectionColor(sectionId: String, color: String): Unit = throw BackendError.Other("Changing the colour is not available.")

    /** "shared" or "private"; answers how many single-page shares ended. */
    fun setNotebookVisibility(notebookId: String, visibility: String): Int = throw BackendError.Other("Changing who can see a notebook is not available.")

    // Export and templates (ui/pages)
    /** The page as Markdown; [tasks] says how to show each task embedded in it. */
    fun pageMarkdown(pageId: String, title: String, tasks: Map<String, com.notivelo.core.TaskLineInput>): String = throw BackendError.Other("Exporting is not available.")
    /** The page's PDF printouts (docs/design/pdf-printout.md): each printed PDF page's image, top to bottom. For Print. */
    fun pagePrintouts(pageId: String): List<com.notivelo.core.PagePrintout> = emptyList()
    fun saveTemplate(pageId: String, name: String, contentJson: String): com.notivelo.core.TemplateInfo = throw BackendError.Other("Templates are not available.")
    fun sectionDefaultTemplates(workspaceId: String): List<com.notivelo.core.SectionDefaultTemplate> = emptyList()
    fun setSectionDefaultTemplate(sectionId: String, choice: com.notivelo.core.DefaultTemplateChoice): Unit = throw BackendError.Other("Templates are not available.")

    // Locked pages
    fun lockPage(pageId: String): Unit = throw BackendError.Other("Locked pages are not available.")
    fun removePageLock(pageId: String, password: String): Unit = throw BackendError.Other("Locked pages are not available.")
    fun unlockLockedNotes(password: String): String = throw BackendError.Other("Locked pages are not available.")

    /** Fingerprint unlock (core: register once after a password unlock, then unlock with the kept secret; a refused secret is `device_revoked`). */
    fun registerUnlockDevice(installId: String, label: String?): com.notivelo.core.NewUnlockDevice = throw BackendError.Other("Fingerprint unlock is not available.")
    fun removeUnlockDevice(deviceId: String) {}
    fun unlockLockedNotesWithDevice(deviceId: String, secret: String, installId: String): String = throw BackendError.Other("Fingerprint unlock is not available.")

    // Local-first sync (M7, docs/rewrite/status/notes/m7-uniffi.md). Tree writes above go through the core's queue: they change the
    // stored tree at once, work offline and are sent when the server can be reached.

    /** Send what is queued, then bring the workspace up to date from the change feed. Offline is not an error: [SyncResult.offline]. */
    fun syncWorkspace(workspaceId: String): SyncResult = SyncResult()

    /** Send what is queued, then refetch the workspace in full (after unlocking or relocking locked pages). */
    fun resyncWorkspace(workspaceId: String): SyncResult = syncWorkspace(workspaceId)

    /** Whether the last sync found the server unreachable, and how many changes (tree and task) wait to be sent. */
    fun isOffline(): Boolean = false
    fun pendingChanges(): Int = 0

    /**
     * Before [signOut], with the open page still open: try to send what is waiting, for a few seconds at most, and answer what
     * is still unsent. It is kept for this account, except edits on an unlocked locked page ([Unsent.locked]): those are lost.
     */
    fun prepareSignOut(): Unsent = Unsent(pendingChanges())

    /** The node was made offline and the server does not know it yet: don't open it live, share or lock it. */
    fun isLocalNode(nodeId: String): Boolean = false

    /** Send the queued edits of a page that is not open (made offline); false when they could not be sent yet. */
    fun flushPageEdits(pageId: String): Boolean = true

    /** The tree as stored on the device after a write (it holds the queued changes); the server's tree when nothing is stored. */
    fun treeAfterWrite(workspaceId: String): Tree = tree(workspaceId)

    /** Ids of nodes made offline switch to the server's ([onRemapped], local → server); the connection drops or comes back. Called on a core thread. */
    fun setSyncListener(onRemapped: (Map<String, String>) -> Unit, onOffline: (Boolean) -> Unit) {}

    // Unified workspaces (phase 5, data/Unified.kt). The defaults loop the per-workspace calls (what the core itself does against a server
    // without "unified"); [CoreBackend] uses the core's account-wide calls.

    // The account-wide calls. null: not available here; the view model then loops the per-workspace calls ([UnifiedFallback]), as the
    // core itself does against a server without "unified". [known] is the app's workspace list.

    /** The combined tree as stored on this device (local, instant). */
    fun cachedAccount(known: List<Workspace>): AccountView? = null

    /** The combined tree from the server (stored). */
    fun account(known: List<Workspace>): AccountView? = null

    /** Send what is queued, then bring every workspace up to date ([full]: refetch everything). Offline is not an error. */
    fun syncAll(full: Boolean, known: List<Workspace>): AccountSync? = null

    /** One task list over [workspaceIds] (empty: all): the stored copy (local) or the server's. */
    fun cachedAccountTasks(workspaceIds: List<String>, known: List<Workspace>): List<AccountTaskRow>? = null
    fun accountTasks(workspaceIds: List<String>, known: List<Workspace>): List<AccountTaskRow>? = null

    /** Search over [workspaceIds] (empty: all). Online only. */
    fun searchAll(query: String, workspaceIds: List<String>, limit: Int, known: List<Workspace>): AccountSearch? = null

    /** Notebook grants (the Share dialog). */
    fun notebookGrants(notebookId: String): com.notivelo.core.NotebookGrants = throw BackendError.Other("Sharing notebooks is not available.")
    fun addNotebookGrant(notebookId: String, kind: com.notivelo.core.GrantPrincipalKind, principalId: String, role: com.notivelo.core.GrantRole): com.notivelo.core.NotebookGrants =
        throw BackendError.Other("Sharing notebooks is not available.")
    fun removeNotebookGrant(notebookId: String, kind: com.notivelo.core.GrantPrincipalKind, principalId: String): com.notivelo.core.NotebookGrants =
        throw BackendError.Other("Sharing notebooks is not available.")
    fun shareCandidates(workspaceId: String): com.notivelo.core.ShareCandidates = throw BackendError.Other("Sharing notebooks is not available.")

    /** Owners/admins: every notebook of the workspace (names, owners, grants; never content), and taking over one nobody manages. */
    fun adminNotebooks(workspaceId: String): List<com.notivelo.core.AdminNotebook> = throw BackendError.Other("The notebook list is not available.")
    fun takeOverNotebook(notebookId: String): com.notivelo.core.NotebookGrants = throw BackendError.Other("Taking over is not available.")

    /** Request access to a notebook (by its id, or by a page of it): ask, list, read one, approve / decline (people who manage it), withdraw (who asked). */
    fun accessRequests(): com.notivelo.core.AccessRequestList = com.notivelo.core.AccessRequestList(false, emptyList(), emptyList())
    fun accessRequest(id: String): com.notivelo.core.AccessRequest = throw BackendError.Other("Access requests are not available.")
    fun requestAccess(notebookId: String?, pageId: String?, role: com.notivelo.core.GrantRole?, message: String): com.notivelo.core.AccessRequest = throw BackendError.Other("Access requests are not available.")
    fun approveAccessRequest(id: String, role: com.notivelo.core.GrantRole): com.notivelo.core.AccessRequest = throw BackendError.Other("Access requests are not available.")
    fun declineAccessRequest(id: String): com.notivelo.core.AccessRequest = throw BackendError.Other("Access requests are not available.")
    fun withdrawAccessRequest(id: String) {}

    /** Where new standalone tasks and notebooks land when nothing else decides (Settings > Workspaces, "Default"). */
    fun setDefaultWorkspace(workspaceId: String) {}

    /** Quick add with who sees a standalone task ([teamId] with Team). Tasks on a page follow the page. */
    fun quickAddFor(workspaceId: String, text: String, today: String, meId: String, dueDate: String?, pageId: String?, audience: com.notivelo.core.TaskAudience, teamId: String?): Task =
        quickAdd(workspaceId, text, today, meId, dueDate, pageId)

    /** Change a standalone task's audience. */
    fun setTaskAudience(taskId: String, audience: com.notivelo.core.TaskAudience, teamId: String?): TaskDetail = throw BackendError.Other("Changing who sees a task is not available.")

    // The task model (docs/design/task-model.md; the core's task_model.rs): where tasks are, the task clipboard, one Trash with Undo.
    // Everything is gated on [taskModelSupported]; the defaults keep today's behaviour (no task model).

    /** The server has the task model's calls (`tasks2` in `/api/health`); false until known (and offline before it was known). */
    fun taskModelSupported(): Boolean = false
    fun moveTasks(ids: List<String>, to: com.notivelo.core.TaskPlace): com.notivelo.core.TaskChangeResult = throw BackendError.Other(NO_TASK_MODEL)
    /** The select bar's "Move to workspace": the tasks go to another workspace, off any page (tasks already there stay). */
    fun moveTasksToWorkspace(ids: List<String>, workspaceId: String): com.notivelo.core.TaskChangeResult = throw BackendError.Other(NO_TASK_MODEL)
    fun detachTasks(ids: List<String>): com.notivelo.core.TaskChangeResult = throw BackendError.Other(NO_TASK_MODEL)
    /** Subtasks become tasks of their own, each after its parent's line (off any page when the parent has none); one Undo for all. */
    fun promoteTasks(ids: List<String>): com.notivelo.core.TaskChangeResult = throw BackendError.Other(NO_TASK_MODEL)
    fun bulkTasks(ids: List<String>, action: com.notivelo.core.TaskBulkAction): com.notivelo.core.TaskChangeResult = throw BackendError.Other(NO_TASK_MODEL)
    fun trashTasks(ids: List<String>): com.notivelo.core.TaskChangeResult = throw BackendError.Other(NO_TASK_MODEL)
    fun undoTasks(undo: com.notivelo.core.TaskUndo): Unit = throw BackendError.Other(NO_TASK_MODEL)

    /** Put tasks on the task clipboard (a cut stays where it is, faded, until a paste moves it). Write all three forms to the system clipboard. */
    fun taskClipboard(op: com.notivelo.core.TaskClipOp, ids: List<String>, fromPageId: String?, fragmentJson: String?): com.notivelo.core.TaskClipData? = null
    fun pendingCutTaskIds(): List<String> = emptyList()
    fun cancelTaskCut() {}

    /** A task clipboard read back from the system clipboard's JSON (our mime) or HTML (`data-nv-clip`); null: not ours. */
    fun readTaskClip(json: String, html: String): com.notivelo.core.TaskClip? = null
    /** [workspaceId]: the workspace in hand, where tasks copied in another account are made anew when there is no page (the Tasks view). */
    fun pasteTaskClip(clip: com.notivelo.core.TaskClip, to: com.notivelo.core.TaskPlace?, workspaceId: String?): com.notivelo.core.TaskPasteResult =
        throw BackendError.Other(NO_TASK_MODEL)
}

const val NO_TASK_MODEL = "This server can't move or copy tasks yet."

/** What a sync did (the core's `SyncSummary`, in the app's terms). */
/** What signing out would leave unsent: [count] changes; [locked] when some are edits on a locked page, which can't be kept. */
data class Unsent(val count: Int, val locked: Boolean = false)

data class SyncResult(
    val treeChanged: Boolean = false,
    val tasksChanged: Boolean = false,
    val offline: Boolean = false,
    /** Changes still waiting to be sent. */
    val waiting: Int = 0,
    /** Changes the server refused ("kind id: reason"); the core keeps them on this device and reads the workspace again. */
    val refused: List<String> = emptyList(),
    /** Nodes made offline that got the server's id: local → server. */
    val remapped: Map<String, String> = emptyMap(),
    /** Pages that became locked (their stored document was dropped) or were removed: close them if open. */
    val lockedPages: List<String> = emptyList(),
    val removedPages: List<String> = emptyList(),
    /** The workspace is gone or this account was removed from it; everything stored for it was deleted. */
    val forgotten: Boolean = false,
    /** Pages with page edits queued on this device. */
    val queuedPages: List<String> = emptyList(),
)

interface PageEvents {
    fun onStatus(status: PageStatus)
    fun onChange(info: PageInfo)
}

interface PageHandle {
    fun info(): PageInfo

    /** The strokes in drawing order, with their outlines. */
    fun ink(): List<InkShape>

    /** Local edits the server has not confirmed yet (0: everything is saved). */
    fun unsentUpdates(): Int = 0

    /** Live collaboration: show this person on the page, the presence states (JSON) of everyone, the others' carets, and this person's caret. */
    fun announcePresence(canEdit: Boolean) {}
    fun presence(): List<String> = emptyList()
    fun remoteCursors(): List<com.notivelo.core.BoxCursor> = emptyList()
    fun setLocalCursor(boxId: String, anchor: Int, head: Int) {}
    fun clearLocalCursor() {}

    /** A text engine on one box of this page (`box:<id>`, or `default`): its edits go into the live page. */
    fun openEditor(boxId: String, workspaceId: String): TextEngine = throw UnsupportedOperationException("not editable")

    /** Box calls (written with the core's geometry origin, so they join the page's undo). Page pixels from the page origin. */
    fun createBox(x: Double, y: Double, w: Double, z: Double): String = throw UnsupportedOperationException("not editable")
    fun moveBox(id: String, x: Double, y: Double) {}
    fun resizeBox(id: String, w: Double) {}
    fun bringToFront(id: String) {}

    /** Remove a box that holds nothing (the core refuses one with content). */
    fun deleteEmptyBox(id: String) {}

    /**
     * Whole boxes (the web's box clipboard, `LivePage.boxesJson` / `pasteBoxes` / `duplicateBoxes` / `deleteBoxWithContent`): the
     * clip of [ids], paste a clip (its top-left at page px [x], [y], or nudged from where it was when null), duplicate, delete a box
     * whatever it holds. One undo step each. Pasted and duplicated boxes keep the same tasks.
     */
    fun boxesJson(ids: List<String>): String = throw BackendError.Other("This page cannot be changed here.")
    fun pasteBoxes(json: String, x: Double?, y: Double?): List<String> = throw BackendError.Other("This page cannot be changed here.")
    /** Paste with the clip's tasks renamed ([taskMap]: old id to new id, from `Backend.cloneTasksForPage`). */
    fun pasteBoxes(json: String, x: Double?, y: Double?, taskMap: Map<String, String>): List<String> = pasteBoxes(json, x, y)

    /** A Markdown file as one new box (one undo step; [y] page px, null: first box or under the others). The file's `# Title` when it named the page ([namePage]), else null. */
    fun importMarkdown(markdown: String, namePage: Boolean, y: Double?): String? = throw BackendError.Other("This page cannot be changed here.")
    fun duplicateBoxes(ids: List<String>): List<String> = throw BackendError.Other("This page cannot be changed here.")
    fun deleteBoxWithContent(id: String): Unit = throw BackendError.Other("This page cannot be changed here.")

    /** The open page's boxes as a template body (JSON), for "Save as template". */
    fun canvasTemplateJson(): String = throw BackendError.Other("This page cannot be changed here.")

    /**
     * A PDF's rendered pages as one printout set (core `LivePage.insertPrintout`, docs/design/pdf-printout.md): [file] the uploaded
     * original, [name] its file name, [sheets] the uploaded page images in order; [below] page px the set goes under. One undo step.
     */
    fun insertPrintout(file: String, name: String, sheets: List<com.notivelo.core.PrintoutSheet>, below: Double): Unit = throw BackendError.Other("This page cannot be changed here.")

    /** The page colour (none, yellow, green, blue, purple, pink, grey) and/or rule lines (none, lines, grid); null leaves one alone. Not undoable (as the web). */
    fun setPageSettings(color: String?, rules: String?): Unit = throw BackendError.Other("This page cannot be changed here.")

    /** Restore a saved version into this open page (the current state is saved as "before restore" first). */
    fun restoreVersion(versionId: String): Unit = throw BackendError.Other("This page cannot be changed here.")

    /** The whole page as a Yjs update (Export as Markdown reads it with the core's `pageMarkdown`). */
    fun document(): ByteArray = throw BackendError.Other("This page cannot be read here.")

    /** A template's content into this page (`kind` canvas: its boxes; else one wide box), `{date}` / `{time}` filled. One undo step. */
    fun insertTemplateContent(json: String, kind: String, date: String, time: String): List<String> = throw BackendError.Other("This page cannot be changed here.")

    /** Ink: one stroke from its samples (six numbers each: x, y, pressure, altitude, azimuth, t ms; page points), one undo step. [color] is 0xRRGGBBAA. */
    fun addInkStroke(tool: Int, color: Long, width: Float, pressure: Boolean, samples: DoubleArray) {}

    /** Ink: erase along a track (x, y pairs, page points) with a disc of [radius]; [partial] cuts strokes instead of deleting them. One undo step. */
    fun eraseInk(track: FloatArray, radius: Float, partial: Boolean) {}

    /** Select tool: strokes inside a lasso (x y pairs, page points), the topmost stroke at a point, and one menu edit (a core edit, one undo step); each returns the selection now (edits: the new ids). */
    fun inkLasso(polygon: FloatArray): InkPick = InkPick.None
    fun inkTap(x: Float, y: Float, radius: Float): InkPick = InkPick.None
    fun inkApply(ids: List<String>, op: InkOp): InkPick = InkPick.None

    /** The page's one undo stack (text, ink, boxes). */
    fun undo(): Boolean = false
    fun redo(): Boolean = false
    fun canUndo(): Boolean = false
    fun canRedo(): Boolean = false

    /**
     * A number from the page's undo counter for a step the app keeps outside the page (a batch task change, data/TaskHistory.kt), so it is
     * ordered with the page's own steps. [newChange]: a new change (earlier redo steps are stale); false: that step was undone or redone.
     */
    fun markUndoStep(newChange: Boolean): Long = 0

    /** The number of the step undo (or, [redo], redo) of the page would take; null: the page has none. */
    fun undoStamp(redo: Boolean): Long? = null

    /** Whether the app's redo step numbered [stamp] still stands (no new change on the page since). */
    fun redoStands(stamp: Long): Boolean = true

    /** The newest edits of [engines] (in the order made) undo and redo as one page step: a block taken from one box and put in another. */
    fun linkUndoSteps(engines: List<TextEngine>): Boolean = false

    /** Picture boxes (docs/design/images.md, phase B): the boxes that hold just one picture (drawn without a frame, as wide as it). */
    fun pictureBoxIds(): List<String> = emptyList()

    /**
     * Move the picture that is top-level block [index] of box [fromBox] into a box's text or onto the canvas (the core's
     * `move_image`): one page undo step; a picture box left empty goes. Returns the box the picture is in afterwards.
     */
    fun moveImage(fromBox: String, index: Int, to: ImageTarget): String = throw BackendError.Other("This page cannot be changed here.")
    fun close()
}

/** The failures the screens tell apart. */
sealed class BackendError(message: String) : Exception(message) {
    /** The session is gone or the credentials were refused. */
    object SignedOut : BackendError("Signed out")

    /** The server could not be reached. */
    class Offline(message: String) : BackendError(message)

    /** [status] and [code] are the server's (a 404, `code_wrong`) when it answered. */
    class Other(message: String, val status: Int? = null, val code: String? = null) : BackendError(message)
}

/** The Rust core (crates/nv-core) behind [Backend]: one store file in the app's private files. */
class CoreBackend(private val storePath: String) : Backend {
    override fun placeHistory(): PlaceHistory = CorePlaceHistory()

    override fun rememberPlace(json: String, user: String?, workspaceId: String, place: WsPlace, notebookId: String?, sectionId: String?): String? {
        val path = when (place) {
            is WsPlace.Page -> wsPagePath(workspaceId, place.id)
            is WsPlace.Section -> wsNotesPath(workspaceId, place.id, null)
            is WsPlace.Notebook -> wsNotesPath(workspaceId, null, place.id)
        }
        return wsMemoryPatch(json, wsMemoryKey(user, workspaceId), WsMemory("notes", path, null, notebookId, sectionId))
    }

    override fun keptPlace(json: String, user: String?, workspaceId: String, tree: Tree): WsPlace? {
        val mem = wsMemoryLoad(json, wsMemoryKey(user, workspaceId)) ?: return null
        val has = WsExistence(tree.pages.map { it.id }, tree.sections.map { it.id }, tree.notebooks.map { it.id })
        return when (val to = wsMemoryResolveNotes(mem, workspaceId, has)) {
            is NotesTarget.Section -> WsPlace.Section(to.id)
            is NotesTarget.Notebook -> WsPlace.Notebook(to.id)
            is NotesTarget.Path -> wsPathPage(to.path)?.let { WsPlace.Page(it) }
                ?: mem.sec?.takeIf { to.path == wsNotesPath(workspaceId, it, null) }?.let { WsPlace.Section(it) }
                ?: mem.nb?.takeIf { to.path == wsNotesPath(workspaceId, null, it) }?.let { WsPlace.Notebook(it) }
            null -> null
        }
    }

    private var core: Core? = null
    private var coreServer: String? = null

    @Synchronized
    private fun core(server: String): Core {
        val url = server.trim().trimEnd('/')
        val existing = core
        if (existing != null && coreServer == url) return existing
        existing?.close()
        return Core.withStore(url, storePath).also {
            core = it
            coreServer = url
        }
    }

    @Synchronized
    private fun current(): Core = core ?: throw BackendError.SignedOut

    private fun <T> call(block: () -> T): T = try {
        block()
    } catch (e: CoreException) {
        throw map(e)
    }

    private fun map(e: CoreException): BackendError = when (e) {
        is CoreException.SignedOut -> BackendError.SignedOut
        is CoreException.Network -> BackendError.Offline(e.message ?: "Network error")
        is CoreException.Server -> BackendError.Other(
            when (e.code) {
                "last_manager" -> "Someone must keep Manage on this notebook."
                "not_manager" -> "Only people who can manage this notebook can change who has access."
                "has_locked_page" -> "This notebook has a locked page, so it can't be shared."
                "unified_required" -> "This server can't share notebooks with Teams yet."
                "has_manager" -> "Someone can still manage this notebook."
                "tasks2_unsupported" -> NO_TASK_MODEL
                else -> e.details
            },
            e.status.toInt(),
            e.code,
        )
        else -> BackendError.Other(e.message ?: "Something went wrong")
    }

    override fun signIn(server: String, email: String, password: String): SignedIn =
        call { core(server).signIn(email, password) }

    override fun register(server: String, name: String, email: String, password: String): SignedIn =
        call { core(server).register(name, email, password) }

    override fun resendVerification(): Boolean = call { current().resendVerification() }
    override fun registerInvited(server: String, name: String, email: String, password: String, token: String, proof: String?): SignedIn =
        call { core(server).registerInvited(name, email, password, com.notivelo.core.InviteLink(token, proof)) }
    override fun verifyEmailCode(code: String) = call { current().verifyEmailCode(code) }
    override fun verifyInvite(token: String, proof: String): String? = call { current().verifyInvite(token, proof) }

    override fun coreSignInName(server: String): String? =
        try { core(server).signInOptions().coreName } catch (e: CoreException) { null }

    override fun beginCoreSignIn(server: String, redirectUri: String): String =
        call { core(server).beginCoreSignIn(redirectUri).authorizeUrl }

    override fun coreSignInInfo(server: String): CoreSignInInfo =
        try {
            val o = core(server).signInOptions()
            CoreSignInInfo(
                name = o.coreName,
                passwords = o.passwords,
                signUp = when (o.coreSignup) {
                    com.notivelo.core.CoreSignup.DIRECT -> CoreSignUp.DIRECT
                    com.notivelo.core.CoreSignup.EXPLAIN -> CoreSignUp.EXPLAIN
                    com.notivelo.core.CoreSignup.INVITE -> CoreSignUp.INVITE
                    com.notivelo.core.CoreSignup.OFF -> CoreSignUp.OFF
                },
            )
        } catch (e: CoreException) { CoreSignInInfo() }

    override fun beginCoreSignUp(server: String, redirectUri: String): String =
        call { core(server).beginCoreSignUp(redirectUri).authorizeUrl }

    override fun finishCoreSignIn(server: String, callbackUrl: String): SignedIn =
        call { core(server).finishCoreSignIn(callbackUrl) }
    override fun profile(): User = call { current().profile() }
    override fun reportClientError(message: String, stack: String?, source: String?, version: String?, userAgent: String?) =
        call { current().reportClientError("error", message, stack, source, version, userAgent) }

    override fun restore(server: String, refreshToken: String): SignedIn =
        call { core(server).restoreSession(refreshToken) }

    override fun refreshToken(): String? = current().refreshToken()
    override fun cachedWorkspaces(): List<Workspace>? = core?.cachedWorkspaces()
    override fun workspaces(): List<Workspace> = call { current().workspaces() }
    override fun cachedTree(workspaceId: String): Tree? = core?.cachedTree(workspaceId)
    override fun tree(workspaceId: String): Tree = call { current().tree(workspaceId) }
    override fun tasks(workspaceId: String): List<Task> = call { current().tasks(workspaceId) }
    override fun cachedTasks(workspaceId: String): List<Task>? = core?.cachedTasks(workspaceId)

    override fun setTaskDone(taskId: String, done: Boolean): Task = call { current().setTaskDone(taskId, done) }

    override fun taskModelSupported(): Boolean = try { core?.taskModelSupported() == true } catch (e: Exception) { false }
    override fun moveTasks(ids: List<String>, to: com.notivelo.core.TaskPlace) = call { current().moveTasks(ids, to) }
    override fun moveTasksToWorkspace(ids: List<String>, workspaceId: String) = call { current().moveTasksToWorkspace(ids, workspaceId) }
    override fun detachTasks(ids: List<String>) = call { current().detachTasks(ids) }
    override fun promoteTasks(ids: List<String>) = call { current().promoteTasks(ids) }
    override fun bulkTasks(ids: List<String>, action: com.notivelo.core.TaskBulkAction) = call { current().bulkTasks(ids, action) }
    override fun trashTasks(ids: List<String>) = call { current().trashTasks(ids) }
    override fun undoTasks(undo: com.notivelo.core.TaskUndo) = call { current().undoTasks(undo) }
    override fun taskClipboard(op: com.notivelo.core.TaskClipOp, ids: List<String>, fromPageId: String?, fragmentJson: String?) =
        core?.taskClipboard(op, ids, fromPageId, fragmentJson)
    override fun pendingCutTaskIds(): List<String> = core?.pendingCutTaskIds().orEmpty()
    override fun cancelTaskCut() { core?.cancelTaskCut() }
    override fun readTaskClip(json: String, html: String): com.notivelo.core.TaskClip? = try { com.notivelo.core.readTaskClip(json, html) } catch (e: Exception) { null }
    override fun pasteTaskClip(clip: com.notivelo.core.TaskClip, to: com.notivelo.core.TaskPlace?, workspaceId: String?) =
        call { current().pasteTaskClipIn(clip, to, workspaceId) }

    override fun members(workspaceId: String): List<WorkspaceMember> = call { current().members(workspaceId) }
    override fun taskPeople(workspaceId: String, pageId: String?, userIds: List<String>): List<com.notivelo.core.TaskPerson> =
        call { current().taskPeople(workspaceId, pageId, userIds) }
    override fun cachedTaskPeople(workspaceId: String, pageId: String?, userIds: List<String>): List<com.notivelo.core.TaskPerson> =
        core?.cachedTaskPeople(workspaceId, pageId, userIds).orEmpty()
    override fun people(workspaceId: String): WorkspacePeople = call { current().workspacePeople(workspaceId) }
    override fun inviteMember(workspaceId: String, email: String, role: String?): InviteResult = call { current().inviteMember(workspaceId, email, role) }
    override fun inviteExtras(workspaceId: String) = call { current().inviteExtras(workspaceId) }
    override fun inviteMemberWith(workspaceId: String, email: String, role: String?, teamIds: List<String>, notebooks: List<com.notivelo.core.InviteNotebook>): InviteResult =
        call { current().inviteMemberWith(workspaceId, email, role, teamIds, notebooks) }
    override fun resendInvite(workspaceId: String, email: String): InviteResult = call { current().resendInvite(workspaceId, email) }
    override fun setMemberRole(workspaceId: String, userId: String, role: String) = call { current().setMemberRole(workspaceId, userId, role) }
    override fun removeMember(workspaceId: String, userId: String) = call { current().removeMember(workspaceId, userId) }
    override fun membershipPolicy(workspaceId: String): MemberPolicy = call {
        val r = current().membershipPolicy(workspaceId)
        MemberPolicy(r.authority, r.myRole, r.personal, r.canInvite, r.assignableRoles, r.canLeave, r.canRename, r.blockedReason, r.blockedCode)
    }
    override fun takeRemovedWorkspaces(): List<RemovedWorkspace> =
        core?.takeRemovedWorkspaces().orEmpty().map { RemovedWorkspace(it.workspaceId, it.name, it.droppedChanges.toInt()) }
    override fun inviteInfo(token: String) = call { current().inviteInfo(token) }
    override fun inviteInfoAt(server: String, token: String) = call { core(server).inviteInfo(token) }
    override fun acceptInvite(token: String) = call { current().acceptInvite(token) }
    override fun sharedPages() = call { current().sharedPages() }
    override fun revokeInvite(workspaceId: String, email: String) = call { current().revokeInvite(workspaceId, email) }
    override fun taskDetails(workspaceId: String): List<TaskDetail> = call { current().taskDetails(workspaceId) }
    override fun teams(workspaceId: String): List<TaskTeam> = call { current().teams(workspaceId) }
    override fun tags(workspaceId: String): List<TaskTag> = call { current().tags(workspaceId) }
    override fun search(workspaceId: String, query: String, limit: Int): SearchResults = call { current().search(workspaceId, query, limit.toUInt()) }
    override fun updateTask(taskId: String, changes: TaskChanges): TaskDetail = call { current().updateTask(taskId, changes) }
    override fun deleteTask(taskId: String) = call { current().deleteTask(taskId) }
    override fun cloneTasksForPage(pageId: String, taskIds: List<String>): Map<String, String> = call { current().cloneTasksForPage(pageId, taskIds) }
    override fun restoreTasksKeepLines(taskIds: List<String>): Int = call { current().restoreTasksKeepLines(taskIds).toInt() }
    override fun firstOccurrence(rule: TaskRecurrence, from: String): String = try { com.notivelo.core.firstOccurrence(rule, from) } catch (e: Exception) { from }

    override fun createSubtask(workspaceId: String, parentId: String, pageId: String?, text: String, today: String, meId: String, parentAssigneeId: String?): Task = call {
        val core = current()
        val r = parseQuickAdd(text, today)
        val people: List<WorkspaceMember> = if (r.assignee == null) emptyList() else try { core.members(workspaceId) } catch (e: CoreException) { emptyList() }
        val mentioned = r.assignee?.let { resolveMember(it, people, meId) }
        val input = NewTaskInput(
            title = r.title.trim().ifEmpty { text }, pageId = pageId, parentId = parentId, dueDate = r.dueDate, dueTime = r.dueTime,
            priority = (r.priority ?: 4.toUByte()), assigneeId = mentioned ?: parentAssigneeId,
        )
        core.createTaskWith(workspaceId, input)
    }

    override fun quickAdd(workspaceId: String, text: String, today: String, meId: String, dueDate: String?, pageId: String?): Task =
        quickAddWith(workspaceId, text, today, meId, dueDate, pageId, null, null)

    override fun quickAddFor(workspaceId: String, text: String, today: String, meId: String, dueDate: String?, pageId: String?, audience: com.notivelo.core.TaskAudience, teamId: String?): Task =
        quickAddWith(workspaceId, text, today, meId, dueDate, pageId, audience, teamId)

    /** [audience] null: today's create (no audience sent, the server takes Workspace). */
    private fun quickAddWith(workspaceId: String, text: String, today: String, meId: String, dueDate: String?, pageId: String?, audience: com.notivelo.core.TaskAudience?, pickedTeam: String?): Task = call {
        val core = current()
        val r = parseQuickAdd(text, today)
        val people = try { core.members(workspaceId) } catch (e: CoreException) { emptyList() }
        val teams = try { core.teams(workspaceId) } catch (e: CoreException) { emptyList() }
        val known = try { core.tags(workspaceId) } catch (e: CoreException) { emptyList() }
        var title = r.title
        val mentioned = r.assignee?.let { resolveMember(it, people, meId) }
        // As the web: an @name nobody matches stays in the title, and the task is yours.
        if (r.assignee != null && mentioned == null) title += " @" + r.assignee
        val teamId = r.team?.let { resolveTeam(it, teams) }
        if (r.team != null && teamId == null) title += " +" + r.team
        val tagIds = r.tags.map { name -> known.firstOrNull { it.name.equals(name, ignoreCase = true) }?.id ?: core.createTag(workspaceId, name, "#6b7280").id }
        val input = NewTaskInput(
            title = title.trim(), pageId = pageId, dueDate = r.dueDate ?: dueDate, dueTime = r.dueTime,
            priority = (r.priority ?: 4.toUByte()), recurrence = r.recurrence,
            assigneeId = mentioned ?: meId, teamId = teamId ?: pickedTeam, tagIds = tagIds.ifEmpty { null },
        )
        if (audience == null) core.createTaskWith(workspaceId, input) else core.createTaskWithAudience(workspaceId, input, audience)
    }

    override fun renamePage(pageId: String, title: String) = call { current().queueRenamePage(pageId, title) }
    override fun setPageIcon(pageId: String, icon: String?) = call { current().setPageIcon(pageId, icon) }
    override fun backlinks(pageId: String): List<com.notivelo.core.BacklinkInfo> = call { current().backlinks(pageId) }
    override fun templates(workspaceId: String): List<com.notivelo.core.TemplateInfo> = call { current().templates(workspaceId) }
    override fun useTemplate(templateId: String, pageId: String): com.notivelo.core.TemplateContent = call { current().useTemplate(templateId, pageId) }
    override fun renameTemplate(templateId: String, name: String) { call { current().updateTemplate(templateId, name, null, null) } }
    override fun deleteTemplate(templateId: String) = call { current().deleteTemplate(templateId) }
    override fun pageComments(pageId: String): List<com.notivelo.core.CommentThread> = call { current().pageComments(pageId) }
    override fun addCommentThread(pageId: String, threadId: String, quote: String, body: String): com.notivelo.core.CommentThread =
        call { current().addCommentThread(pageId, threadId, quote, body) }
    override fun replyToCommentThread(threadId: String, body: String): com.notivelo.core.CommentThread = call { current().replyToCommentThread(threadId, body) }
    override fun setCommentThreadResolved(threadId: String, resolved: Boolean): com.notivelo.core.CommentThread =
        call { if (resolved) current().resolveCommentThread(threadId) else current().reopenCommentThread(threadId) }
    override fun editComment(commentId: String, body: String): com.notivelo.core.CommentThread = call { current().editComment(commentId, body) }
    override fun deleteComment(commentId: String): Boolean = call { current().deleteComment(commentId) }
    override fun deleteCommentThread(threadId: String): Unit = call { current().deleteCommentThread(threadId) }
    override fun createLinkedPage(sectionId: String, title: String): String = call { current().queueCreatePage(sectionId, title) }
    override fun pageVersions(pageId: String): List<com.notivelo.core.PageVersion> = call { current().pageVersions(pageId) }
    override fun pageVersionContent(pageId: String, versionId: String): List<com.notivelo.core.BoxContent> =
        call { com.notivelo.core.pageContent(current().pageVersion(pageId, versionId).document) }

    override fun uploadFile(workspaceId: String, pageId: String?, filename: String, data: ByteArray): Uploaded = call {
        val f = current().uploadFile(workspaceId, pageId, filename, data)
        Uploaded(f.url, f.name, f.mime, f.size.toLong())
    }

    override fun downloadFile(url: String): Downloaded = call {
        val f = current().downloadFile(url)
        Downloaded(f.bytes, f.mime)
    }

    override fun cachedPage(pageId: String): PageInfo? = try {
        core?.cachedPageDocument(pageId)?.let { readPage(it) }
    } catch (e: Exception) {
        null
    }

    override fun openPage(pageId: String, events: PageEvents): PageHandle {
        val page = call {
            current().openLivePage(pageId, object : LivePageListener {
                override fun onStatus(status: LiveStatus) {
                    events.onStatus(
                        when (status) {
                            is LiveStatus.Synced -> PageStatus.Synced
                            is LiveStatus.Reconnecting -> PageStatus.Offline
                            is LiveStatus.Ended -> if (status.reason == LiveEnd.NO_ACCESS) PageStatus.NoAccess else PageStatus.Ended
                            else -> PageStatus.Connecting
                        },
                    )
                }

                override fun onChange(page: PageInfo) = events.onChange(page)
            })
        }
        return CorePageHandle(page, current(), pageId)
    }

    override fun signOut() {
        core?.signOut()
    }

    override fun updateProfile(name: String?, color: String?): User = call { current().updateProfile(name, color) }

    override fun taskViews(workspaceId: String): List<com.notivelo.core.TaskViewInfo> = call { current().taskViews(workspaceId) }
    override fun createTaskView(workspaceId: String, name: String, queryJson: String, shared: Boolean): com.notivelo.core.TaskViewInfo =
        call { current().createTaskView(workspaceId, name, queryJson, shared) }
    override fun updateTaskViewQuery(id: String, queryJson: String): com.notivelo.core.TaskViewInfo = call { current().updateTaskView(id = id, queryJson = queryJson) }
    override fun deleteTaskView(id: String) = call { current().deleteTaskView(id) }
    override fun savedViews(workspaceIds: List<String>): List<com.notivelo.core.SavedViewInfo> = call { current().savedViews(workspaceIds) }
    override fun cachedSavedViews(workspaceIds: List<String>): List<com.notivelo.core.SavedViewInfo>? = core?.cachedSavedViews(workspaceIds)
    override fun createSavedView(
        name: String, queryJson: String, workspaceIds: List<String>,
        presentation: com.notivelo.core.SavedViewPresentation, calendarMode: com.notivelo.core.SavedViewCalendarMode?,
    ): com.notivelo.core.SavedViewInfo = call { current().createSavedView(name, queryJson, workspaceIds, presentation, calendarMode, null) }
    override fun updateSavedView(id: String, changes: com.notivelo.core.SavedViewChanges): com.notivelo.core.SavedViewInfo = call { current().updateSavedView(id, changes) }
    override fun deleteSavedView(id: String) = call { current().deleteSavedView(id) }
    override fun bulkSetTasksAcross(ids: List<String>, changes: TaskChanges): com.notivelo.core.TaskBulkOutcome = call { current().bulkSetTasksAcross(ids, changes) }
    override fun bulkTasksAcross(ids: List<String>, action: com.notivelo.core.TaskBulkAction): com.notivelo.core.TaskBulkOutcome = call { current().bulkTasksAcross(ids, action) }
    override fun listenSavedViews(onChange: (() -> Unit)?) {
        val c = core ?: return
        c.setSavedViewsListener(onChange?.let { f -> object : com.notivelo.core.SavedViewsListener { override fun onSavedViewsChanged() = f() } })
    }
    override fun startServerEvents() { core?.startServerEvents() }
    override fun stopServerEvents() { core?.stopServerEvents() }
    override fun taskReminders(taskId: String): List<com.notivelo.core.TaskReminder> = call { current().taskReminders(taskId) }
    override fun addReminder(taskId: String, spec: com.notivelo.core.ReminderSpec): com.notivelo.core.TaskReminder = call { current().addReminder(taskId, spec) }
    override fun deleteReminder(reminderId: String) = call { current().deleteReminder(reminderId) }
    override fun createTag(workspaceId: String, name: String, color: String): TaskTag = call { current().createTag(workspaceId, name, color) }
    override fun tagUsage(workspaceId: String): List<com.notivelo.core.TagUsage> = call { current().tagUsage(workspaceId) }

    override fun changePassword(currentPassword: String, newPassword: String): SignedIn = call { current().changePassword(currentPassword, newPassword) }
    override fun exportMyData(): com.notivelo.core.DataExportFile = call { current().exportMyData() }
    override fun accountDeletionPreview(): com.notivelo.core.AccountDeletionPreview = call { current().accountDeletionPreview() }
    override fun deleteAccount(password: String): Unit = call { current().deleteAccount(password) }

    override fun notificationSettings(): com.notivelo.core.NotificationSettings = call { current().notificationSettings() }
    override fun updateNotificationSettings(change: com.notivelo.core.NotificationSettingsChange): com.notivelo.core.NotificationSettings = call { current().updateNotificationSettings(change) }
    override fun quietHours(): List<com.notivelo.core.QuietHours> = call { current().quietHours() }
    override fun setQuietHours(workspaceId: String, start: String, end: String): com.notivelo.core.QuietHours = call { current().setQuietHours(workspaceId, start, end) }
    override fun clearQuietHours(workspaceId: String) = call { current().clearQuietHours(workspaceId) }
    override fun calendarFeedEnabled(): Boolean = call { current().calendarFeedEnabled() }
    override fun resetCalendarFeed(): String = call { current().resetCalendarFeed() }
    override fun disableCalendarFeed() = call { current().disableCalendarFeed() }
    override fun sendTestNotification(): com.notivelo.core.TestNotificationResult = call { current().sendTestNotification() }

    override fun connectedApps(): List<com.notivelo.core.ConnectedApp> = call { current().connectedApps() }
    override fun disconnectApp(clientId: String) = call { current().disconnectApp(clientId) }

    override fun lockedNotesStatus(): com.notivelo.core.LockedNotesStatus = call { current().lockedNotesStatus() }
    override fun setLockedNotesPassword(password: String, currentPassword: String?): String? = call { current().setLockedNotesPassword(password, currentPassword) }
    override fun lockLockedNotes() = call { current().lockLockedNotes() }
    override fun keepLockedNotesUnlocked() = call { current().keepLockedNotesUnlocked() }
    override fun startLockedNotesReset(accountPassword: String) = call { current().startLockedNotesReset(accountPassword) }
    override fun finishLockedNotesReset(code: String, newPassword: String) = call { current().finishLockedNotesReset(code, newPassword) }

    override fun notifications(limit: UInt?, before: String?): com.notivelo.core.NotificationPage = call { current().notifications(limit, before) }
    override fun unreadNotificationCount(): Int = call { current().unreadNotificationCount().toInt() }
    override fun markNotificationRead(id: String) = call { current().markNotificationRead(id) }
    override fun markAllNotificationsRead() = call { current().markAllNotificationsRead() }
    override fun dismissNotification(id: String) = call { current().dismissNotification(id) }
    override fun clearReadNotifications() = call { current().clearReadNotifications() }
    override fun mentionCatchUp(seenAfter: String?): com.notivelo.core.MentionCatchUp? = call { current().mentionCatchUp(seenAfter) }
    override fun catchUpFeed(cursor: String?, scope: String?): com.notivelo.core.CatchUpFeed = call { current().catchUpFeed(cursor, scope) }
    override fun catchUpCount(): com.notivelo.core.CatchUpTabCount = call { current().catchUpCount() }
    override fun catchUpMarkRead(scope: String, upTo: String) = call { current().catchUpMarkRead(scope, upTo) }
    override fun catchUpPageSeen(pageId: String) = call { current().catchUpPageSeen(pageId) }
    override fun followLevels(): com.notivelo.core.FollowLevels = call { current().followLevels() }
    override fun followLevel(id: String): com.notivelo.core.FollowLevel? = call { current().followLevel(id) }
    override fun setFollowLevel(id: String, level: com.notivelo.core.FollowLevel): com.notivelo.core.FollowEntry = call { current().setFollowLevel(id, level) }
    override fun catchUpSettings(): com.notivelo.core.CatchUpSettings = call { current().catchUpSettings() }
    override fun updateCatchUpSettings(change: com.notivelo.core.CatchUpSettingsChange): com.notivelo.core.CatchUpSettings = call { current().updateCatchUpSettings(change) }
    override fun catchUpReturnSummary(awaySecs: ULong, mentionsSeenAfter: String?): com.notivelo.core.ReturnSummary? = call { current().catchUpReturnSummary(awaySecs, mentionsSeenAfter) }

    override fun createWorkspace(name: String): String = call { current().createWorkspace(name) }
    override fun exportWorkspace(workspaceId: String): com.notivelo.core.DataExportFile = call { current().exportWorkspace(workspaceId) }
    override fun importWorkspace(zip: ByteArray): com.notivelo.core.ImportedWorkspaceInfo = call { current().importWorkspace(zip) }
    override fun renameWorkspace(workspaceId: String, name: String) = call { current().renameWorkspace(workspaceId, name) }

    private fun looksOf(l: com.notivelo.core.WorkspaceLooks) = WsLooks(l.looks.associate { it.workspaceId to WsLook(it.icon, it.iconColor) }, l.order)
    override fun cachedWorkspaceLooks(): WsLooks = core?.let { looksOf(it.cachedWorkspaceLooks()) } ?: WsLooks()
    override fun refreshWorkspaceLooks(): WsLooks = call { looksOf(current().refreshWorkspaceLooks()) }
    override fun setWorkspaceLook(workspaceId: String, icon: String?, iconColor: String?) {
        call { current().setWorkspaceLook(workspaceId, icon, iconColor) }
    }
    override fun createWorkspaceWithLook(name: String, icon: String?, iconColor: String?): String = call { current().createWorkspaceWithLook(name, icon, iconColor) }
    override fun setWorkspaceOrder(ids: List<String>): List<String> = call { current().setWorkspaceOrder(ids).order }
    override fun workspaceEmojiIcon(text: String): String? = com.notivelo.core.workspaceEmojiIcon(text)
    override fun movedWorkspaceOrder(ids: List<String>, id: String, delta: Int): List<String>? = com.notivelo.core.workspaceOrderMoved(ids, id, delta)
    override fun deleteWorkspace(workspaceId: String) = call { current().deleteWorkspace(workspaceId) }
    override fun leaveWorkspace(workspaceId: String) = call { current().leaveWorkspace(workspaceId) }

    override fun trash(workspaceId: String): List<com.notivelo.core.TrashEntry> = call { current().trash(workspaceId) }
    override fun restoreFromTrash(workspaceId: String, kind: com.notivelo.core.TrashKind, id: String): String? = call { current().restoreFromTrash(workspaceId, kind, id) }
    override fun trashedPage(pageId: String): PageInfo = call { readPage(current().pageDocument(pageId)) }
    override fun deleteForever(workspaceId: String, kind: com.notivelo.core.TrashKind, id: String) = call { current().deleteForever(workspaceId, kind, id) }
    override fun emptyTrash(workspaceId: String): Int = call { current().emptyTrash(workspaceId).toInt() }
    override fun trashedTasks(workspaceId: String): List<com.notivelo.core.TrashedTask> = call { current().trashedTasks(workspaceId) }
    override fun restoreTask(taskId: String): Boolean = call { current().restoreTask(taskId) }
    override fun deleteTaskForever(taskId: String) = call { current().deleteTaskForever(taskId) }

    override fun createTeam(workspaceId: String, name: String, color: String?, parentId: String?, memberIds: List<String>): com.notivelo.core.TaskTeam = call { current().createTeam(workspaceId, name, color, parentId, memberIds) }
    override fun renameTeam(teamId: String, name: String): com.notivelo.core.TaskTeam = call { current().renameTeam(teamId, name) }
    override fun recolorTeam(teamId: String, color: String): com.notivelo.core.TaskTeam = call { current().recolorTeam(teamId, color) }
    override fun setTeamMembers(teamId: String, userIds: List<String>): com.notivelo.core.TaskTeam = call { current().setTeamMembers(teamId, userIds) }
    override fun deleteTeam(teamId: String) = call { current().deleteTeam(teamId) }
    override fun renameTag(tagId: String, name: String): com.notivelo.core.TaskTag = call { current().renameTag(tagId, name) }
    override fun recolorTag(tagId: String, color: String): com.notivelo.core.TaskTag = call { current().recolorTag(tagId, color) }
    override fun deleteTag(tagId: String) = call { current().deleteTag(tagId) }

    override fun activity(workspaceId: String, limit: UInt?, before: Long?): List<com.notivelo.core.ActivityEntry> = call { current().activity(workspaceId, limit, before) }

    override fun sendFeedback(message: String, page: String?, clientVersion: String, platform: String): Boolean = call { current().sendFeedback(message, page, clientVersion, platform).delivered }

    override fun isServerAdmin(): Boolean = call { current().isServerAdmin() }
    override fun serverAdminStats(): com.notivelo.core.AdminStats = call { current().serverAdminStats() }

    // Tree writes through the core's queue (M7): the stored tree changes at once, the change is sent now when online, later when not.
    // A new notebook is made online first (the answer carries its "General" section); offline it is queued and has no section yet.
    override fun createNotebook(workspaceId: String, name: String, color: String?, visibility: String?): com.notivelo.core.NewNotebook = try {
        current().createNotebook(workspaceId, name, color, visibility)
    } catch (e: CoreException.Network) {
        com.notivelo.core.NewNotebook(id = call { current().queueCreateNotebook(workspaceId, name, color.orEmpty(), visibility.orEmpty()) }, sectionId = "")
    } catch (e: CoreException) {
        throw map(e)
    }
    override fun renameNotebook(notebookId: String, name: String) = call { current().queueRenameNotebook(notebookId, name) }
    override fun deleteNotebook(notebookId: String) = call { current().queueDeleteNotebook(notebookId) }
    override fun createSection(notebookId: String, name: String, parentId: String?, color: String?): String = call { current().queueCreateSection(notebookId, parentId, name, color.orEmpty()) }
    override fun renameSection(sectionId: String, name: String) = call { current().queueRenameSection(sectionId, name) }
    override fun deleteSection(sectionId: String) = call { current().queueDeleteSection(sectionId) }
    override fun moveSection(sectionId: String, notebookId: String, parentId: String?, index: Int?) = call { current().queueMoveSection(sectionId, notebookId, parentId, index?.toUInt()) }
    override fun copySection(sectionId: String, notebookId: String?): String = call { current().copySection(sectionId, notebookId, null) }
    override fun createPage(sectionId: String, title: String?): String = call { current().queueCreatePage(sectionId, title.orEmpty()) }
    override fun deletePage(pageId: String, keepOpenTasks: Boolean) = call { current().queueDeletePage(pageId, keepOpenTasks) }
    override fun deleteNow(kind: com.notivelo.core.TrashKind, id: String, keepOpenTasks: Boolean): Boolean {
        val c = current()
        try {
            if (c.isOffline() || c.pendingChanges().treeChanges != 0u) return false
            when (kind) {
                com.notivelo.core.TrashKind.PAGE -> c.deletePage(id, keepOpenTasks)
                com.notivelo.core.TrashKind.SECTION -> c.deleteSection(id)
                com.notivelo.core.TrashKind.NOTEBOOK -> c.deleteNotebook(id)
            }
            return true
        } catch (e: CoreException.Network) {
            // Not reachable after all: the caller queues it.
            return false
        } catch (e: CoreException) {
            throw map(e)
        }
    }
    override fun movePage(pageId: String, sectionId: String?, index: Int?) = call { current().queueMovePage(pageId, sectionId, index?.toUInt()) }
    override fun copyPage(pageId: String, sectionId: String?): String = call { current().copyPage(pageId, sectionId, null) }
    override fun moveNotebook(notebookId: String, index: Int?) = call { current().queueMoveNotebook(notebookId, index?.toUInt()) }
    override fun moveNotebookToWorkspace(notebookId: String, workspaceId: String, dryRun: Boolean) =
        call { current().moveNotebookToWorkspace(notebookId, workspaceId, dryRun) }

    override fun pageShares(pageId: String): com.notivelo.core.PageShares = call { current().pageShares(pageId) }
    override fun sharePageWithMember(pageId: String, userId: String, canEdit: Boolean): com.notivelo.core.PageShareResult = call { current().sharePageWithMember(pageId, userId, canEdit) }
    override fun sharePageByEmail(pageId: String, email: String, canEdit: Boolean): com.notivelo.core.PageShareResult = call { current().sharePageByEmail(pageId, email, canEdit) }
    override fun setPageShareEdit(pageId: String, userId: String, canEdit: Boolean): com.notivelo.core.PageShares = call { current().setPageShareEdit(pageId, userId, canEdit) }
    override fun removePageShare(pageId: String, userId: String): com.notivelo.core.PageShares = call { current().removePageShare(pageId, userId) }
    override fun revokePageInvite(pageId: String, email: String): com.notivelo.core.PageShares = call { current().revokePageInvite(pageId, email) }
    override fun pageShareLink(pageId: String): String? = call { current().pageShareLink(pageId)?.url }
    override fun createPageShareLink(pageId: String): String = call { current().createPageShareLink(pageId).url }
    override fun deletePageShareLink(pageId: String) = call { current().deletePageShareLink(pageId) }
    override fun setNotebookColor(notebookId: String, color: String) = call { current().setNotebookColor(notebookId, color) }
    override fun setSectionColor(sectionId: String, color: String) = call { current().setSectionColor(sectionId, color) }
    override fun setNotebookVisibility(notebookId: String, visibility: String): Int = call { current().setNotebookVisibility(notebookId, visibility).toInt() }
    override fun pageMarkdown(pageId: String, title: String, tasks: Map<String, com.notivelo.core.TaskLineInput>): String =
        call { com.notivelo.core.pageMarkdown(current().pageDocument(pageId), title, tasks) }
    override fun pagePrintouts(pageId: String): List<com.notivelo.core.PagePrintout> =
        call { com.notivelo.core.readPrintouts(current().pageDocument(pageId)) }
    override fun saveTemplate(pageId: String, name: String, contentJson: String): com.notivelo.core.TemplateInfo =
        call { current().savePageAsTemplate(pageId, name, null, contentJson, "canvas", null) }
    override fun sectionDefaultTemplates(workspaceId: String): List<com.notivelo.core.SectionDefaultTemplate> = call { current().sectionDefaultTemplates(workspaceId) }
    override fun setSectionDefaultTemplate(sectionId: String, choice: com.notivelo.core.DefaultTemplateChoice) = call { current().setSectionDefaultTemplate(sectionId, choice) }
    override fun lockPage(pageId: String) = call { current().lockPage(pageId) }
    override fun removePageLock(pageId: String, password: String) = call { current().removePageLock(pageId, password) }
    override fun unlockLockedNotes(password: String): String = call { current().unlockLockedNotes(password) }
    override fun registerUnlockDevice(installId: String, label: String?) = call { current().registerUnlockDevice(installId, label) }
    override fun removeUnlockDevice(deviceId: String) = call { current().removeUnlockDevice(deviceId) }
    override fun unlockLockedNotesWithDevice(deviceId: String, secret: String, installId: String): String = call { current().unlockLockedNotesWithDevice(deviceId, secret, installId) }

    override fun syncWorkspace(workspaceId: String): SyncResult = call { current().syncWorkspace(workspaceId).toResult() }
    override fun resyncWorkspace(workspaceId: String): SyncResult = call { current().resyncWorkspace(workspaceId).toResult() }
    override fun isOffline(): Boolean = core?.isOffline() ?: false
    override fun pendingChanges(): Int = core?.pendingChanges()?.total?.toInt() ?: 0
    override fun prepareSignOut(): Unsent =
        core?.prepareSignOut(8_000u)?.let { Unsent(it.total.toInt(), it.unkeptPages.isNotEmpty()) } ?: Unsent(0)
    override fun isLocalNode(nodeId: String): Boolean = core?.isLocalNode(nodeId) ?: false
    override fun flushPageEdits(pageId: String): Boolean = call { current().flushPageEdits(pageId, 15_000u) }
    override fun treeAfterWrite(workspaceId: String): Tree = core?.cachedTree(workspaceId) ?: tree(workspaceId)

    // Unified workspaces: the core's account-wide calls (it falls back to the per-workspace endpoints itself on older servers).
    override fun cachedAccount(known: List<Workspace>): AccountView? = core?.cachedAccountTree()?.let(Unified::fromAccount)
    override fun account(known: List<Workspace>): AccountView? = call { Unified.fromAccount(current().accountTree()) }
    override fun syncAll(full: Boolean, known: List<Workspace>): AccountSync? = call {
        val a = if (full) current().resyncAll() else current().syncAll()
        AccountSync(a.summary.toResult(), a.forgottenWorkspaceIds)
    }
    override fun cachedAccountTasks(workspaceIds: List<String>, known: List<Workspace>): List<AccountTaskRow>? = core?.cachedAccountTasks(workspaceIds)?.map(Unified::row)
    override fun accountTasks(workspaceIds: List<String>, known: List<Workspace>): List<AccountTaskRow>? = call { current().accountTasks(workspaceIds).map(Unified::row) }
    override fun searchAll(query: String, workspaceIds: List<String>, limit: Int, known: List<Workspace>): AccountSearch? = call {
        val r = current().searchAll(query, workspaceIds, limit.toUInt())
        AccountSearch(SearchResults(r.pages.map { it.hit }, r.tasks), r.pages.associate { it.hit.pageId to it.workspaceId })
    }
    override fun notebookGrants(notebookId: String) = call { current().notebookGrants(notebookId) }
    override fun addNotebookGrant(notebookId: String, kind: com.notivelo.core.GrantPrincipalKind, principalId: String, role: com.notivelo.core.GrantRole) =
        call { current().addNotebookGrant(notebookId, kind, principalId, role) }
    override fun removeNotebookGrant(notebookId: String, kind: com.notivelo.core.GrantPrincipalKind, principalId: String) =
        call { current().removeNotebookGrant(notebookId, kind, principalId) }
    override fun shareCandidates(workspaceId: String) = call { current().shareCandidates(workspaceId) }
    override fun adminNotebooks(workspaceId: String) = call { current().adminNotebooks(workspaceId) }
    override fun takeOverNotebook(notebookId: String) = call { current().takeOverNotebook(notebookId) }
    override fun accessRequests() = call { current().accessRequests() }
    override fun accessRequest(id: String) = call { current().accessRequest(id) }
    override fun requestAccess(notebookId: String?, pageId: String?, role: com.notivelo.core.GrantRole?, message: String) = call { current().requestNotebookAccess(notebookId, pageId, role, message) }
    override fun approveAccessRequest(id: String, role: com.notivelo.core.GrantRole) = call { current().approveAccessRequest(id, role) }
    override fun declineAccessRequest(id: String) = call { current().declineAccessRequest(id) }
    override fun withdrawAccessRequest(id: String) = call { current().withdrawAccessRequest(id) }
    override fun setDefaultWorkspace(workspaceId: String) = call { current().setDefaultWorkspace(workspaceId) }
    override fun setTaskAudience(taskId: String, audience: com.notivelo.core.TaskAudience, teamId: String?) = call { current().setTaskAudience(taskId, audience, teamId) }

    override fun setSyncListener(onRemapped: (Map<String, String>) -> Unit, onOffline: (Boolean) -> Unit) {
        current().setSyncListener(object : com.notivelo.core.SyncListener {
            override fun onIdsRemapped(remaps: List<com.notivelo.core.IdRemap>) = onRemapped(remaps.associate { it.localId to it.serverId })
            override fun onOfflineChanged(offline: Boolean) = onOffline(offline)
        })
    }
}

private fun com.notivelo.core.SyncSummary.toResult() = SyncResult(
    treeChanged = treeChanged,
    tasksChanged = tasksChanged,
    offline = offline,
    waiting = waiting.toInt(),
    refused = refused,
    remapped = remapped.associate { it.localId to it.serverId },
    lockedPages = lockedPages,
    removedPages = removedPages,
    forgotten = forgotten,
    queuedPages = queuedPages,
)

private class CorePageHandle(private val page: LivePage, private val core: Core, private val pageId: String) : PageHandle {
    override fun info(): PageInfo = page.info()

    override fun openEditor(boxId: String, workspaceId: String): TextEngine {
        val field = if (boxId == "default") "default" else "box:$boxId"
        val tasks = core.pageTasks(workspaceId, pageId)
        return CoreTextEngine(EditorSession.openLive(page, field, tasks))
    }

    override fun createBox(x: Double, y: Double, w: Double, z: Double): String = boxCall { page.createBox(x, y, w, z) }
    override fun moveBox(id: String, x: Double, y: Double) = boxCall { page.moveBox(id, x, y) }
    override fun resizeBox(id: String, w: Double) = boxCall { page.resizeBox(id, w) }
    override fun bringToFront(id: String) { boxCall { page.bringToFront(id) } }
    override fun deleteEmptyBox(id: String) = boxCall { page.deleteBox(id) }
    override fun boxesJson(ids: List<String>): String = boxCall { page.boxesJson(ids) }
    override fun pasteBoxes(json: String, x: Double?, y: Double?): List<String> = boxCall { page.pasteBoxes(json, x, y, emptyMap()) }
    override fun pasteBoxes(json: String, x: Double?, y: Double?, taskMap: Map<String, String>): List<String> = boxCall { page.pasteBoxes(json, x, y, taskMap) }
    override fun importMarkdown(markdown: String, namePage: Boolean, y: Double?): String? = boxCall { page.importMarkdownFile(markdown, namePage, y).title }
    override fun duplicateBoxes(ids: List<String>): List<String> = boxCall { page.duplicateBoxes(ids) }
    override fun deleteBoxWithContent(id: String) = boxCall { page.deleteBoxWithContent(id) }
    override fun canvasTemplateJson(): String = boxCall { page.canvasTemplateJson() }
    override fun setPageSettings(color: String?, rules: String?) {
        boxCall { page.setPageSettings(color, rules) }
    }
    override fun insertPrintout(file: String, name: String, sheets: List<com.notivelo.core.PrintoutSheet>, below: Double) {
        boxCall { page.insertPrintout(file, name, sheets, below) }
    }
    override fun restoreVersion(versionId: String) {
        boxCall { core.restoreVersion(page, versionId) }
    }
    override fun document(): ByteArray = boxCall { page.document() }
    override fun insertTemplateContent(json: String, kind: String, date: String, time: String): List<String> =
        boxCall { page.insertTemplateContent(json, kind, date, time) }
    override fun addInkStroke(tool: Int, color: Long, width: Float, pressure: Boolean, samples: DoubleArray) {
        boxCall { page.addInkStrokeFromSamples(tool.toUByte(), color.toUInt(), width, pressure, false, samples.toList()) }
    }

    override fun eraseInk(track: FloatArray, radius: Float, partial: Boolean) {
        boxCall { page.eraseInk(track.toList(), radius, partial) }
    }

    override fun unsentUpdates(): Int = page.unsentUpdates().toInt()
    override fun announcePresence(canEdit: Boolean) = page.announcePresence(canEdit)
    override fun presence(): List<String> = page.presence()
    override fun remoteCursors(): List<com.notivelo.core.BoxCursor> = page.remoteCursors()
    override fun setLocalCursor(boxId: String, anchor: Int, head: Int) = page.setLocalCursor(boxId, anchor.toUInt(), head.toUInt())
    override fun clearLocalCursor() = page.clearLocalCursor()

    override fun undo(): Boolean = boxCall { page.undo() }
    override fun redo(): Boolean = boxCall { page.redo() }
    override fun canUndo(): Boolean = page.canUndo()
    override fun canRedo(): Boolean = page.canRedo()
    override fun markUndoStep(newChange: Boolean): Long = page.markUndoStep(newChange).toLong()
    override fun undoStamp(redo: Boolean): Long? = page.undoStamp(redo)?.toLong()
    override fun redoStands(stamp: Long): Boolean = page.redoStands(stamp.toULong())
    override fun linkUndoSteps(engines: List<TextEngine>): Boolean = try {
        page.linkUndoSteps(engines.mapNotNull { (it as? CoreTextEngine)?.session })
    } catch (e: Exception) {
        false
    }

    override fun pictureBoxIds(): List<String> = try {
        page.pictureBoxIds()
    } catch (e: Exception) {
        emptyList()
    }

    override fun moveImage(fromBox: String, index: Int, to: ImageTarget): String = boxCall { page.moveImage(fromBox, index.toUInt(), to) }

    private fun <T> boxCall(block: () -> T): T = try {
        block()
    } catch (e: Exception) {
        throw BackendError.Other(e.message ?: "The page could not be changed.")
    }

    /** The ink model's draw lists, both layers (0 under the boxes: highlighters; 1 over: the rest), in drawing order. */
    override fun ink(): List<InkShape> {
        val model = page.inkModel()
        val out = ArrayList<InkShape>()
        for (layer in 0..1) {
            for (item in model.drawList(layer.toUByte(), null, false)) {
                if (item.ops.isEmpty()) continue
                val c = item.color.toLong()
                // 0xRRGGBBAA as stored to ARGB.
                val argb = (((c and 0xFF) shl 24) or ((c shr 8) and 0xFFFFFF)).toInt()
                out.add(InkShape(item.id, layer == 0, argb, item.ops.toFloatArray()))
            }
        }
        return out
    }

    private fun pickOf(ids: List<String>): InkPick {
        if (ids.isEmpty()) return InkPick.None
        val r = page.inkModel().selectionBounds(ids) ?: return InkPick.None
        return InkPick(ids, InkFrame(r.minX, r.minY, r.maxX, r.maxY))
    }

    override fun inkLasso(polygon: FloatArray): InkPick = boxCall { pickOf(page.inkModel().hitLasso(polygon.toList(), 0.5f)) }

    override fun inkTap(x: Float, y: Float, radius: Float): InkPick = boxCall { pickOf(page.inkModel().hitPoint(x, y, radius).take(1)) }

    override fun inkApply(ids: List<String>, op: InkOp): InkPick = boxCall {
        val model = page.inkModel()
        val added = ArrayList<String>()
        fun commit(edit: com.notivelo.core.InkEdit) {
            page.commitInkEdit(edit)
            for (b in edit.added) added.add(b.id)
        }
        when (op) {
            is InkOp.Transform -> commit(model.transform(ids, op.matrix.toList(), true))
            is InkOp.Recolor -> {
                val mine = ids.toSet()
                val have = model.strokes().filter { it.id in mine }.map { it.id to it.color.toLong() }
                for ((alpha, group) in InkSelect.alphaGroups(have)) {
                    commit(model.restyle(group, (((op.rgb.toLong() and 0xFFFFFF) shl 8) or alpha).toUInt(), null))
                }
            }
            InkOp.Delete -> commit(model.delete(ids))
            InkOp.Duplicate -> commit(model.duplicate(ids, 16f, 16f))
            InkOp.ToFront -> commit(model.bringToFront(ids))
            InkOp.ToBack -> commit(model.sendToBack(ids))
        }
        pickOf(added)
    }

    override fun close() {
        try {
            page.shutdown()
        } finally {
            page.close()
        }
    }
}
