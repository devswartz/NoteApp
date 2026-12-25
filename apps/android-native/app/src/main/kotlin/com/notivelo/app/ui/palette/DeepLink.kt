package com.notivelo.app.ui.palette

import com.notivelo.app.data.AppState
import com.notivelo.app.data.Phase
import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import java.net.URI
import java.net.URLDecoder

/** Where a link into the app points (src/platform/deepLinks.ts, Apple's `DeepLink`): `notivelo://page/<id>`, `notivelo://w/<ws>/p/<page>`, the same paths on the web address. */
data class DeepLink(val workspaceId: String?, val target: Target) {
    sealed interface Target {
        data class Page(val id: String) : Target
        data object Notes : Target
        data class Tasks(val view: String) : Target
        data class Task(val id: String) : Target
        data object Settings : Target
        data object Trash : Target
        /** An invite link (`/invite/<token>`, `notivelo://invite/<token>`) from inside the app: opens the Join dialog with the token. Links from
         *  outside are kept and finished by ui/auth/InviteController.kt (MainActivity), through sign-up and confirmation. */
        data class Invite(val token: String) : Target
        /** A page shared with you (`/shared/<pageId>`): opens that page, wherever it lives. */
        data class Shared(val pageId: String) : Target
    }

    companion object {
        /** The link a string holds, or null when it is not one of ours. The scheme is not checked (renaming the app keeps old links working). */
        fun parse(link: String): DeepLink? {
            val uri = try { URI(link.trim()) } catch (e: Exception) { return null }
            val web = uri.scheme == "http" || uri.scheme == "https"
            // For a custom scheme the first segment parses as the host: notivelo://page/x is host "page", path "/x".
            val raw = (if (web) uri.rawPath.orEmpty() else "/" + uri.rawAuthority.orEmpty() + uri.rawPath.orEmpty())
            val parts = raw.split('/').filter { it.isNotEmpty() }.map(::decode)
            val task = uri.rawQuery.orEmpty().split('&').map { it.split('=', limit = 2) }.firstOrNull { it[0] == "task" && it.size == 2 }?.let { decode(it[1]) }
            if (parts.isEmpty()) return null
            if (parts[0] == "page" && parts.size > 1) return DeepLink(null, Target.Page(parts[1]))
            if ((parts[0] == "invite" || parts[0] == "invites") && parts.size > 1) return DeepLink(null, Target.Invite(parts[1]))
            if (parts[0] == "shared" && parts.size > 1) return DeepLink(null, Target.Shared(parts[1]))
            if (parts[0] != "w" || parts.size < 2) return null
            val ws = parts[1]
            val rest = parts.drop(2)
            return when (rest.firstOrNull()) {
                "p" -> if (rest.size > 1) DeepLink(ws, Target.Page(rest[1])) else DeepLink(ws, Target.Notes)
                "tasks" -> if (!task.isNullOrEmpty()) DeepLink(ws, Target.Task(task)) else DeepLink(ws, Target.Tasks(rest.getOrNull(1) ?: "today"))
                "settings" -> DeepLink(ws, Target.Settings)
                "trash" -> DeepLink(ws, Target.Trash)
                else -> DeepLink(ws, Target.Notes)
            }
        }

        private fun decode(s: String) = try { URLDecoder.decode(s.replace("+", "%2B"), "UTF-8") } catch (e: Exception) { s }
    }
}

/**
 * Follows one link at a time (Apple's `Shell.follow`): to its workspace first (the tree is read before a page opens), then the page, task or list.
 * [onState] is called with every state until it returns true (the link was followed, or cannot be: not signed in yet keeps waiting).
 */
class DeepLinkFollower(private val actions: ShellActions, private val onNoAccess: () -> Unit) {
    private var link: DeepLink? = null
    private var asked = false

    /** A link came in (a new intent). */
    fun set(l: DeepLink?) { link = l; asked = false }

    val pending: Boolean get() = link != null

    /** Returns true when the link was followed (or dropped for a workspace the user is not in). */
    fun onState(s: AppState): Boolean {
        val l = link ?: return true
        if (s.phase == Phase.SignedOut) { link = null; return true }
        if (s.phase != Phase.SignedIn) return false
        val ws = l.workspaceId
        if (ws != null && ws != s.workspaceId) {
            if (s.workspaces.none { it.id == ws }) { link = null; onNoAccess(); return true }
            if (!asked) {
                // A link to a workspace alone opens the place kept for it, before the switch: the notebook a switch shows would be kept in its stead.
                if (l.target == DeepLink.Target.Notes) {
                    if (s.tree == null) return false
                    if (actions.openWorkspacePlace(ws)) { link = null; actions.closeSearch(); return true }
                }
                asked = true
                actions.selectWorkspace(ws)
            }
            return false
        }
        if (s.tree == null) return false
        link = null
        follow(l.target, ws)
        return true
    }

    private fun follow(t: DeepLink.Target, ws: String?) {
        actions.closeSearch()
        when (t) {
            is DeepLink.Target.Page -> actions.openPage(t.id)
            // A link to a workspace alone: the place kept for it, else its overview.
            DeepLink.Target.Notes -> if (ws == null || !actions.openWorkspacePlace(ws)) actions.goNotes()
            is DeepLink.Target.Tasks -> {
                // The old Calendar link: My Tasks shown as a calendar (the web's fromOldCalendar).
                if (t.view == "calendar") {
                    actions.goTasks()
                    actions.selectTaskList(TaskList.My)
                    actions.showTasksAs(true)
                } else {
                    actions.goTasks()
                    actions.selectTaskList(TaskList.entries.firstOrNull { it.name.equals(t.view, true) || it.title.equals(t.view, true) } ?: TaskList.Today)
                }
            }
            is DeepLink.Target.Task -> { actions.goTasks(); actions.selectTaskList(TaskList.Today); actions.openTask(t.id) }
            DeepLink.Target.Settings -> actions.openSettings()
            DeepLink.Target.Trash -> actions.account.openWorkspaceSettings(SettingsSection.Trash)
            is DeepLink.Target.Invite -> actions.extras.openJoin(t.token)
            is DeepLink.Target.Shared -> actions.openPage(t.pageId)
        }
    }
}
