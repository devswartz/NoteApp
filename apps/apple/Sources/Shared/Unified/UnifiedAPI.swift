import Foundation
import NotiveloCore

// Unified workspaces (phase 5): the app's one doorway to the account-wide calls of the core
// (docs/design/unified-workspaces-native-api.md on rewrite/unified-workspaces). Every screen calls these `uw*` methods and
// reads the `UW*` records below, never the core's new calls directly, so switching from the fallback to the core's own
// calls happens in this file only.
//
// Today the bodies are the fallback the core itself uses against a server without "unified": the per-workspace calls,
// looped over every workspace and merged. When the core's account-wide calls land (sync_all, account_tree, account_tasks,
// search_all, notebook_grants, share_candidates, create_task_with_audience, set_default_workspace, admin_notebooks,
// take_over_notebook), each body here becomes a one-line call plus a record mapping.

/// A notebook role: View (read only), Edit, Manage (share, rename, delete).
enum UWRole: String, CaseIterable, Equatable {
    case view, edit, manage

    var label: String {
        switch self {
        case .view: return "View"
        case .edit: return "Edit"
        case .manage: return "Manage"
        }
    }
}

/// Who a grant is to: a person, a Team, or everyone in the workspace (`id` = the workspace id).
enum UWPrincipal: String, Equatable {
    case user, team, workspace
}

/// Who sees a standalone task: creator + assignee (the default), a Team (and its subteams), or everyone in the workspace.
enum UWAudience: String, Equatable {
    case `private`, team, workspace
}

struct UWGrant: Equatable, Identifiable {
    var kind: UWPrincipal
    var principalId: String
    var role: UWRole
    var name: String?
    var id: String { "\(kind.rawValue):\(principalId)" }
}

struct UWGrants: Equatable {
    var notebookId: String
    var workspaceId: String
    var createdBy: String
    var grants: [UWGrant]
}

/// Who can be picked in a notebook's Share dialog.
struct UWCandidates {
    var workspaceId: String
    var workspaceName: String
    var people: [WorkspaceMember]
    var teams: [TaskTeam]
}

/// One workspace of the combined tree, as the notebook list groups it.
struct UWWorkspaceTree {
    var workspace: Workspace
    var tree: Tree
    /// Effective role per notebook id.
    var roles: [String: UWRole]
    /// Notebooks nobody else in the workspace can open (the small lock icon).
    var onlyMe: Set<String>
}

/// A page search hit with its workspace.
struct UWPageHit {
    var hit: PageSearchHit
    var workspaceId: String
    var workspaceName: String
}

struct UWSearchResults {
    var pages: [UWPageHit]
    var tasks: [TaskSearchHit]
}

/// What a sync of every workspace brought.
struct UWSyncResult {
    var trees: [UWWorkspaceTree]
    var tasks: [CoreTask]
    /// Per workspace, the core's summary (nil when that workspace's sync failed and the stored copy is shown).
    var summaries: [String: SyncSummary]
    var pending: PendingChanges
}

/// A notebook in Settings > Workspaces > Notebooks (owners/admins): name, owner, who has access; never content.
struct UWAdminNotebook: Identifiable {
    var id: String
    var name: String
    var color: String
    var createdBy: String
    var mine: Bool
    var grants: [UWGrant]
}

enum UnifiedAPI {
    /// The account's default workspace, kept on this device until the core's `set_default_workspace` lands.
    static func defaultWorkspaceKey(_ server: String) -> String { "defaultWorkspace \(server)" }

    static func refused(_ message: String, code: String) -> CoreError {
        CoreError.Server(status: 400, message: message, code: code)
    }

    /// Fallback roles: viewer → View; shared notebook: owner/admin → Manage, member → Edit; private notebook (the old server
    /// only shows it to its creator and the people it was shared with): Manage for owners/admins, else Edit.
    static func derivedRole(_ nb: Notebook, workspaceRole: String) -> UWRole {
        if workspaceRole == "viewer" { return .view }
        if ["owner", "admin"].contains(workspaceRole) { return .manage }
        return nb.visibility == "private" ? .manage : .edit
    }
}

extension Core {
    // MARK: Tree and sync

    /// One workspace's tree with its roles, from the store (or the server when nothing is stored).
    func uwWorkspaceTree(_ ws: Workspace, fetch: Bool) -> UWWorkspaceTree? {
        let tree = cachedTree(workspaceId: ws.id) ?? (fetch ? try? self.tree(workspaceId: ws.id) : nil)
        guard let tree else { return nil }
        var roles: [String: UWRole] = [:]
        var only: Set<String> = []
        for nb in tree.notebooks {
            roles[nb.id] = UnifiedAPI.derivedRole(nb, workspaceRole: ws.role)
            if nb.visibility == "private" { only.insert(nb.id) }
        }
        return UWWorkspaceTree(workspace: ws, tree: tree, roles: roles, onlyMe: only)
    }

    /// Every workspace's tree, from the store (local, instant).
    func uwCachedTrees(_ workspaces: [Workspace]) -> [UWWorkspaceTree] {
        workspaces.compactMap { uwWorkspaceTree($0, fetch: false) }
    }

    /// `sync_all`: send what is queued and bring every workspace's tree and tasks up to date, then read them back.
    /// `full`: refetch everything (`resync_all`). A workspace whose sync fails shows its stored copy.
    func uwSyncAll(_ workspaces: [Workspace], full: Bool = false, unlocked: Bool = false) throws -> UWSyncResult {
        var trees: [UWWorkspaceTree] = []
        var tasks: [CoreTask] = []
        var summaries: [String: SyncSummary] = [:]
        for ws in workspaces {
            var summary: SyncSummary?
            do {
                summary = full ? try resyncWorkspace(workspaceId: ws.id) : try syncWorkspace(workspaceId: ws.id)
            } catch let e as CoreError where e == .SignedOut {
                throw e
            } catch {}
            if let summary { summaries[ws.id] = summary }
            if let t = uwWorkspaceTree(ws, fetch: summary == nil) { trees.append(t) }
            let offline = summary?.offline == true
            // Unlocked locked pages: the store has their tasks redacted, so the list comes from the server then.
            let list = (offline || (!unlocked && summary != nil) ? cachedTasks(workspaceId: ws.id) : nil) ?? (try? self.tasks(workspaceId: ws.id))
                ?? cachedTasks(workspaceId: ws.id) ?? []
            tasks += list
        }
        return UWSyncResult(trees: trees, tasks: tasks, summaries: summaries, pending: pendingChanges())
    }

    // MARK: Tasks

    /// `account_tasks`: one task list over these workspaces (from the server; offline the stored copies).
    func uwAccountTasks(_ workspaceIds: [String]) -> [CoreTask] {
        var out: [CoreTask] = []
        for ws in workspaceIds {
            out += (try? tasks(workspaceId: ws)) ?? cachedTasks(workspaceId: ws) ?? []
        }
        return out
    }

    /// `cached_account_tasks`.
    func uwCachedAccountTasks(_ workspaceIds: [String]) -> [CoreTask]? {
        var any = false
        var out: [CoreTask] = []
        for ws in workspaceIds {
            if let list = cachedTasks(workspaceId: ws) {
                any = true
                out += list
            }
        }
        return any ? out : nil
    }

    /// Every task with all its fields, over these workspaces.
    func uwAccountTaskDetails(_ workspaceIds: [String]) throws -> [TaskDetail] {
        var out: [TaskDetail] = []
        var failure: Error?
        for ws in workspaceIds {
            do { out += try taskDetails(workspaceId: ws) } catch {
                if (error as? CoreError) == .SignedOut { throw error }
                failure = error
            }
        }
        if out.isEmpty, let failure { throw failure }
        return out
    }

    func uwCachedTaskDetails(_ workspaceIds: [String]) -> [TaskDetail] {
        workspaceIds.flatMap { cachedTaskDetails(workspaceId: $0) ?? [] }
    }

    /// `create_task_with_audience`. Fallback: the old servers have no audience, so the task is seen as today (the
    /// workspace; a Team task keeps its team).
    func uwCreateTask(_ workspaceId: String, _ input: NewTaskInput, audience: UWAudience) throws -> CoreTask {
        try createTaskWith(workspaceId: workspaceId, task: input)
    }

    // MARK: Search

    /// `search_all`: page and task matches over these workspaces, in workspace order.
    func uwSearchAll(_ query: String, _ workspaces: [Workspace], limit: UInt32? = nil) throws -> UWSearchResults {
        var pages: [UWPageHit] = []
        var tasks: [TaskSearchHit] = []
        var failure: Error?
        var answered = false
        for ws in workspaces {
            do {
                let r = try search(workspaceId: ws.id, query: query, limit: limit)
                answered = true
                pages += r.pages.map { UWPageHit(hit: $0, workspaceId: ws.id, workspaceName: ws.name) }
                tasks += r.tasks
            } catch {
                if (error as? CoreError) == .SignedOut { throw error }
                failure = error
            }
        }
        if !answered, let failure { throw failure }
        return UWSearchResults(pages: pages, tasks: tasks)
    }

    // MARK: Grants (the Share dialog)

    /// `notebook_grants`. Fallback: the creator Manage, each shared person Edit, and "Everyone" (Edit) when the notebook is
    /// shared with the workspace.
    func uwNotebookGrants(_ notebookId: String, workspaceId: String) throws -> UWGrants {
        let s = try notebookShares(notebookId: notebookId)
        let people = (try? members(workspaceId: workspaceId)) ?? []
        func name(_ id: String) -> String? { people.first { $0.id == id }?.name }
        var grants: [UWGrant] = []
        if !s.createdBy.isEmpty { grants.append(UWGrant(kind: .user, principalId: s.createdBy, role: .manage, name: name(s.createdBy))) }
        for id in s.userIds where id != s.createdBy {
            grants.append(UWGrant(kind: .user, principalId: id, role: .edit, name: name(id)))
        }
        if s.visibility != "private" {
            grants.append(UWGrant(kind: .workspace, principalId: workspaceId, role: .edit, name: nil))
        }
        return UWGrants(notebookId: notebookId, workspaceId: workspaceId, createdBy: s.createdBy, grants: grants)
    }

    /// `set_notebook_grants`: replace the whole list. Fallback: "Everyone" ⇔ shared, people ⇔ the share list (everyone Edit);
    /// Team grants need a newer server.
    func uwSetNotebookGrants(_ notebookId: String, workspaceId: String, _ grants: [UWGrant]) throws -> UWGrants {
        if grants.contains(where: { $0.kind == .team }) {
            throw UnifiedAPI.refused("Sharing with a Team needs the newer Notivelo server.", code: "unified_required")
        }
        let current = try notebookShares(notebookId: notebookId)
        let everyone = grants.contains { $0.kind == .workspace }
        let wanted = everyone ? "shared" : "private"
        if wanted != current.visibility {
            try setNotebookVisibility(notebookId: notebookId, visibility: wanted)
        }
        let ids = grants.filter { $0.kind == .user && $0.principalId != current.createdBy }.map(\.principalId)
        if Set(ids) != Set(current.userIds) {
            _ = try setNotebookShares(notebookId: notebookId, userIds: ids)
        }
        return try uwNotebookGrants(notebookId, workspaceId: workspaceId)
    }

    /// `add_notebook_grant`: add one, or change its role.
    func uwAddGrant(_ notebookId: String, workspaceId: String, _ grant: UWGrant) throws -> UWGrants {
        var list = try uwNotebookGrants(notebookId, workspaceId: workspaceId).grants
        if let i = list.firstIndex(where: { $0.id == grant.id }) { list[i].role = grant.role } else { list.append(grant) }
        return try uwSetNotebookGrants(notebookId, workspaceId: workspaceId, list)
    }

    /// `remove_notebook_grant`.
    func uwRemoveGrant(_ notebookId: String, workspaceId: String, kind: UWPrincipal, principalId: String) throws -> UWGrants {
        let current = try uwNotebookGrants(notebookId, workspaceId: workspaceId)
        let list = current.grants.filter { !($0.kind == kind && $0.principalId == principalId) }
        if !list.contains(where: { $0.role == .manage }) {
            throw UnifiedAPI.refused("Someone must keep Manage on this notebook.", code: "last_manager")
        }
        return try uwSetNotebookGrants(notebookId, workspaceId: workspaceId, list)
    }

    /// `share_candidates`: the workspace's people and Teams.
    func uwShareCandidates(_ ws: Workspace) throws -> UWCandidates {
        UWCandidates(workspaceId: ws.id, workspaceName: ws.name, people: try members(workspaceId: ws.id),
                     teams: (try? teams(workspaceId: ws.id)) ?? [])
    }

    /// `admin_notebooks`. Fallback: the notebooks this account can see (the old server has no admin list).
    func uwAdminNotebooks(_ ws: Workspace, me: String?) throws -> [UWAdminNotebook] {
        let tree = try self.tree(workspaceId: ws.id)
        return try tree.notebooks.map { nb in
            let g = try uwNotebookGrants(nb.id, workspaceId: ws.id)
            return UWAdminNotebook(id: nb.id, name: nb.name, color: nb.color, createdBy: g.createdBy, mine: g.createdBy == me,
                                   grants: g.grants)
        }
    }

    /// `take_over_notebook` (unified servers only).
    func uwTakeOver(_ notebookId: String) throws {
        throw UnifiedAPI.refused("Taking over a notebook needs the newer Notivelo server.", code: "unified_required")
    }
}
