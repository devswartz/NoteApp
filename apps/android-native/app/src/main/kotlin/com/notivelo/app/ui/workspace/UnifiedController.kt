package com.notivelo.app.ui.workspace

import androidx.compose.runtime.Immutable
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Backend
import com.notivelo.app.ui.share.Calls
import com.notivelo.core.AdminNotebook
import com.notivelo.core.GrantPrincipalKind
import com.notivelo.core.GrantRole
import com.notivelo.core.NotebookGrant
import com.notivelo.core.NotebookGrants
import com.notivelo.core.ShareCandidates
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update

// Unified workspaces (phase 5): the notebook Share dialog (grants to a person, a Team or everyone in the workspace, View / Edit / Manage)
// and Settings > Workspaces (every workspace, the default one, and per workspace People, Teams, Tags, Notebooks, General, Activity, Trash).

/** The notebook Share dialog: who has access (as the server has it) and who can be added. */
@Immutable
data class NotebookShareState(
    val notebookId: String,
    val workspaceId: String,
    val notebookName: String,
    val workspaceName: String,
    /** Opened right after the notebook was made (the dialog says so). */
    val justCreated: Boolean = false,
    val grants: List<NotebookGrant> = emptyList(),
    val createdBy: String? = null,
    val candidates: ShareCandidates? = null,
    val loaded: Boolean = false,
    /** The grants could not be read (not a manager, offline): the dialog says [error] and offers nothing to change. */
    val failed: Boolean = false,
    /** A write in flight (the principal key "kind:id", or "load"). */
    val busy: String? = null,
    val error: String? = null,
)

/** The tabs of a workspace in Settings > Workspaces (the old workspace button's items). */
enum class WsTab(val title: String) { People("People"), Teams("Teams"), Tags("Tags"), Notebooks("Notebooks"), General("General") }

@Immutable
data class UnifiedState(
    val share: NotebookShareState? = null,
    /** Settings > Workspaces: the workspace open in it (none: the list) and its tab. */
    val settingsWs: String? = null,
    val tab: WsTab = WsTab.People,
    /** Owners/admins: the open workspace's notebooks with owners and access (Notebooks tab). */
    val adminNotebooks: List<AdminNotebook>? = null,
    val adminLoading: Boolean = false,
    val adminError: String? = null,
    val adminBusy: String? = null,
)

interface UnifiedActions {
    /** Open the Share dialog of a notebook ([justCreated]: right after New notebook). */
    fun openShare(notebookId: String, justCreated: Boolean = false) {}
    fun closeShare() {}

    /** Add a grant, or change the role of an existing one (same principal). */
    fun grant(kind: GrantPrincipalKind, principalId: String, role: GrantRole) {}
    fun removeGrant(kind: GrantPrincipalKind, principalId: String) {}

    /** Settings > Workspaces: open a workspace (it becomes the focused one) on a tab, back to the list, change tab. */
    fun openWorkspace(id: String, tab: WsTab = WsTab.People) {}
    fun closeWorkspace() {}
    fun setTab(tab: WsTab) {}

    /** Notebooks tab (owners/admins): read the list again; take over a notebook nobody can manage. */
    fun loadAdminNotebooks() {}
    fun takeOver(notebookId: String) {}
}

object NoUnifiedActions : UnifiedActions

/** The key of a grant row ("kind:id"), for busy markers. */
fun grantKey(kind: GrantPrincipalKind, id: String) = "${kind.name}:$id"

class UnifiedController(
    private val backend: Backend,
    private val calls: Calls,
    private val state: MutableStateFlow<AppState>,
    /** Focus a workspace (Settings > Workspaces opens one; its per-workspace screens read the focused workspace). */
    private val focus: (String) -> Unit,
    /** A grant changed: the tree (roles, "only me") is read again. */
    private val reloadTree: () -> Unit,
) : UnifiedActions {
    private fun unified(f: (UnifiedState) -> UnifiedState) = state.update { it.copy(unified = f(it.unified)) }
    private fun share(f: (NotebookShareState) -> NotebookShareState) = unified { u -> u.copy(share = u.share?.let(f)) }

    override fun openShare(notebookId: String, justCreated: Boolean) {
        val s = state.value
        val ws = s.workspaceOfNotebook(notebookId) ?: s.workspaceId ?: return
        val name = s.tree?.notebooks?.firstOrNull { it.id == notebookId }?.name.orEmpty()
        if (backend.isLocalNode(notebookId)) {
            state.update { it.copy(notice = "This notebook can be shared once it has been sent to the server.") }
            return
        }
        unified { it.copy(share = NotebookShareState(notebookId, ws, name, s.workspaceNamed(ws)?.name.orEmpty(), justCreated, busy = "load")) }
        calls.run(
            { backend.notebookGrants(notebookId) },
            onError = { m -> share { if (it.notebookId != notebookId) it else it.copy(failed = true, busy = null, error = m) } },
        ) { g -> apply(notebookId, g, loaded = true) }
        calls.run({ backend.shareCandidates(ws) }, onError = { }) { c ->
            share { if (it.notebookId != notebookId) it else it.copy(candidates = c) }
        }
    }

    private fun apply(notebookId: String, g: NotebookGrants, loaded: Boolean = false) {
        share { if (it.notebookId != notebookId) it else it.copy(grants = g.grants, createdBy = g.createdBy, loaded = loaded || it.loaded, busy = null, error = null, failed = false) }
    }

    override fun closeShare() = unified { it.copy(share = null) }

    override fun grant(kind: GrantPrincipalKind, principalId: String, role: GrantRole) {
        val open = state.value.unified.share ?: return
        if (open.busy != null) return
        val nb = open.notebookId
        share { it.copy(busy = grantKey(kind, principalId), error = null) }
        calls.run(
            { backend.addNotebookGrant(nb, kind, principalId, role) },
            onError = { m -> share { if (it.notebookId != nb) it else it.copy(busy = null, error = m) } },
        ) { g ->
            apply(nb, g)
            reloadTree()
        }
    }

    override fun removeGrant(kind: GrantPrincipalKind, principalId: String) {
        val open = state.value.unified.share ?: return
        if (open.busy != null) return
        val nb = open.notebookId
        share { it.copy(busy = grantKey(kind, principalId), error = null) }
        calls.run(
            { backend.removeNotebookGrant(nb, kind, principalId) },
            onError = { m -> share { if (it.notebookId != nb) it else it.copy(busy = null, error = m) } },
        ) { g ->
            apply(nb, g)
            reloadTree()
        }
    }

    override fun openWorkspace(id: String, tab: WsTab) {
        focus(id)
        unified { it.copy(settingsWs = id, tab = tab, adminNotebooks = null, adminError = null) }
        if (tab == WsTab.Notebooks) loadAdminNotebooks()
    }

    override fun closeWorkspace() = unified { it.copy(settingsWs = null, adminNotebooks = null, adminError = null) }

    override fun setTab(tab: WsTab) {
        unified { it.copy(tab = tab) }
        if (tab == WsTab.Notebooks && state.value.unified.adminNotebooks == null) loadAdminNotebooks()
    }

    override fun loadAdminNotebooks() {
        val ws = state.value.unified.settingsWs ?: return
        unified { it.copy(adminLoading = true, adminError = null) }
        calls.run(
            { backend.adminNotebooks(ws) },
            onError = { m -> unified { if (it.settingsWs != ws) it else it.copy(adminLoading = false, adminError = m) } },
        ) { list -> unified { if (it.settingsWs != ws) it else it.copy(adminLoading = false, adminNotebooks = list) } }
    }

    override fun takeOver(notebookId: String) {
        unified { it.copy(adminBusy = notebookId, adminError = null) }
        calls.run(
            { backend.takeOverNotebook(notebookId) },
            onError = { m -> unified { it.copy(adminBusy = null, adminError = m) } },
        ) {
            unified { it.copy(adminBusy = null) }
            state.update { it.copy(notice = "You can manage this notebook now.") }
            loadAdminNotebooks()
            reloadTree()
        }
    }
}
