package com.notivelo.app.data

import androidx.compose.runtime.Immutable
import com.notivelo.core.GrantRole
import com.notivelo.core.Notebook
import com.notivelo.core.OtherNotebook
import com.notivelo.core.SearchResults
import com.notivelo.core.Task
import com.notivelo.core.TaskAudience
import com.notivelo.core.TaskDetail
import com.notivelo.core.Tree
import com.notivelo.core.Workspace

// Unified workspaces (phase 5, docs/design/unified-workspaces-native-api.md): no workspace switching. Every workspace's notebooks show
// together, grouped by workspace; one task list across workspaces with workspace chips. The app keeps one "focused" workspace (the one
// of the notebook, page or Settings workspace in hand) only to know where per-workspace things (members, tags, teams, templates, trash,
// activity) come from; it follows what is opened and is never picked by hand.

/** One workspace of the combined tree, as the notebook list groups it. */
@Immutable
data class WsTree(
    val workspace: Workspace,
    val tree: Tree,
    /** Effective role per notebook id. */
    val roles: Map<String, GrantRole> = emptyMap(),
    /** Notebooks nobody else in the workspace can open (the small lock icon). */
    val onlyMe: Set<String> = emptySet(),
    /** Owners/admins: notebooks of the workspace they can't open (names only, never openable). */
    val others: List<OtherNotebook> = emptyList(),
)

/** The combined tree split back into workspaces, in workspace order. */
@Immutable
data class AccountView(val defaultWorkspaceId: String?, val trees: List<WsTree>)

/** What a sync of every workspace did: the merged summary, and the workspaces whose stored data is gone. */
data class AccountSync(val result: SyncResult, val forgotten: List<String> = emptyList())

/** A task of the cross-workspace list with its workspace's name and who sees it. */
data class AccountTaskRow(val task: Task, val detail: TaskDetail?, val workspaceName: String, val audience: TaskAudience)

/** Search across workspaces: the hits (as the old record) and each page hit's workspace (page id → workspace id). */
data class AccountSearch(val results: SearchResults, val pageWorkspace: Map<String, String>)

/** A task's workspace name and audience (the workspace chip on rows, "Who sees it"). */
@Immutable
data class TaskInfo(val workspaceName: String, val audience: TaskAudience)

object Unified {
    /** Roles for a tree not yet seen by a unified sync: viewer → View; owner/admin → Manage; private (made by you) → Manage; else Edit. */
    fun derivedRole(nb: Notebook, workspaceRole: String): GrantRole = when {
        workspaceRole == "viewer" -> GrantRole.VIEW
        workspaceRole == "owner" || workspaceRole == "admin" -> GrantRole.MANAGE
        nb.visibility == "private" -> GrantRole.MANAGE
        else -> GrantRole.EDIT
    }

    fun wsTree(w: Workspace, tree: Tree, old: WsTree? = null): WsTree {
        val roles = tree.notebooks.associate { nb -> nb.id to (old?.roles?.get(nb.id) ?: derivedRole(nb, w.role)) }
        val only = tree.notebooks.filter { nb -> if (old != null && nb.id in old.roles) nb.id in old.onlyMe else nb.visibility == "private" }.map { it.id }.toSet()
        return WsTree(w, tree, roles, only, old?.others.orEmpty())
    }

    /** Every workspace's notebooks, sections and pages in one tree (lists concatenated in workspace order). */
    fun combine(trees: List<WsTree>): Tree? =
        if (trees.isEmpty()) null
        else if (trees.size == 1) trees[0].tree
        else Tree(trees.flatMap { it.tree.notebooks }, trees.flatMap { it.tree.sections }, trees.flatMap { it.tree.pages })

    /** The core's combined tree as the app's records. */
    fun fromAccount(a: com.notivelo.core.AccountTree): AccountView {
        val sectionsByNb = a.sections.groupBy { it.notebookId }
        val pagesBySection = a.pages.groupBy { it.sectionId }
        val trees = a.workspaces.map { w ->
            val notebooks = w.notebooks.map { Notebook(id = it.id, name = it.name, color = it.color, visibility = it.visibility, position = it.position) }
            val sections = w.notebooks.flatMap { sectionsByNb[it.id].orEmpty() }
            val pages = sections.flatMap { pagesBySection[it.id].orEmpty() }
            WsTree(
                workspace = Workspace(id = w.id, name = w.name, role = w.role, createdAt = w.createdAt),
                tree = Tree(notebooks, sections, pages),
                roles = w.notebooks.associate { it.id to it.myRole },
                onlyMe = w.notebooks.filter { it.onlyMe }.map { it.id }.toSet(),
                others = w.otherNotebooks,
            )
        }
        return AccountView(a.defaultWorkspaceId, trees)
    }

    fun row(t: com.notivelo.core.AccountTask) = AccountTaskRow(t.task.toTask(), t.task, t.workspaceName, t.audience)

    fun roleLabel(r: GrantRole): String = when (r) {
        GrantRole.VIEW -> "View"
        GrantRole.EDIT -> "Edit"
        GrantRole.MANAGE -> "Manage"
    }

    fun audienceLabel(a: TaskAudience): String = when (a) {
        TaskAudience.PRIVATE -> "Only me and the assignee"
        TaskAudience.TEAM -> "A Team"
        TaskAudience.WORKSPACE -> "Everyone in the workspace"
    }
}
