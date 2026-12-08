import Foundation
import NotiveloCore

// Unified workspaces (phase 5): the app's one doorway to the account-wide calls of the core
// (docs/design/unified-workspaces-native-api.md). Screens call these `uw*` methods and read the `UW*` records below; the
// core's own records (AccountTree, NotebookGrants, TaskAudience, …) are mapped here only. Against a server without
// "unified" the core itself falls back to the per-workspace endpoints.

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
    /// The workspace list the sync stored (nil: unchanged / not known).
    var workspaces: [Workspace]?
    var defaultWorkspaceId: String?
    var trees: [UWWorkspaceTree]
    var tasks: [CoreTask]
    /// The same tasks with every field (team, recurrence, …).
    var details: [TaskDetail]
    /// The core's summary merged over every workspace (nil: the sync itself failed and the stored copy is shown).
    var summary: SyncSummary?
    /// Workspaces the account left or that were deleted: their stored data is gone.
    var forgotten: [String]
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

/// The combined tree split back into workspaces.
struct UWAccount {
    var workspaces: [Workspace]
    var defaultWorkspaceId: String?
    var trees: [UWWorkspaceTree]
}

enum UnifiedAPI {
    /// The default workspace as last chosen on this device (used until the server's answer is known).
    static func defaultWorkspaceKey(_ server: String) -> String { "defaultWorkspace \(server)" }

    /// Roles for a tree not yet seen by a unified sync: viewer → View; shared: owner/admin → Manage, member → Edit;
    /// private (only its creator and the people it was shared with see it): Manage.
    static func derivedRole(_ nb: Notebook, workspaceRole: String) -> UWRole {
        if workspaceRole == "viewer" { return .view }
        if ["owner", "admin"].contains(workspaceRole) { return .manage }
        return nb.visibility == "private" ? .manage : .edit
    }

    static func role(_ r: GrantRole) -> UWRole {
        switch r {
        case .view: return .view
        case .edit: return .edit
        case .manage: return .manage
        }
    }

    static func grantRole(_ r: UWRole) -> GrantRole {
        switch r {
        case .view: return .view
        case .edit: return .edit
        case .manage: return .manage
        }
    }

    static func kind(_ k: GrantPrincipalKind) -> UWPrincipal {
        switch k {
        case .user: return .user
        case .team: return .team
        case .workspace: return .workspace
        }
    }

    static func principalKind(_ k: UWPrincipal) -> GrantPrincipalKind {
        switch k {
        case .user: return .user
        case .team: return .team
        case .workspace: return .workspace
        }
    }

    static func audience(_ a: UWAudience) -> TaskAudience {
        switch a {
        case .private: return .private
        case .team: return .team
        case .workspace: return .workspace
        }
    }

    static func audience(_ a: TaskAudience) -> UWAudience {
        switch a {
        case .private: return .private
        case .team: return .team
        case .workspace: return .workspace
        }
    }

    static func grant(_ g: NotebookGrant) -> UWGrant {
        UWGrant(kind: kind(g.principalKind), principalId: g.principalId, role: role(g.role), name: g.name)
    }

    static func grants(_ g: NotebookGrants) -> UWGrants {
        UWGrants(notebookId: g.notebookId, workspaceId: g.workspaceId, createdBy: g.createdBy, grants: g.grants.map(grant))
    }

    /// A task with every field as the lists' record.
    static func listTask(_ d: TaskDetail) -> CoreTask {
        CoreTask(id: d.id, workspaceId: d.workspaceId, title: d.title, description: d.description, done: d.done,
                 priority: d.priority, dueDate: d.dueDate, dueTime: d.dueTime, assigneeId: d.assigneeId, pageId: d.pageId,
                 parentId: d.parentId, tagIds: d.tagIds, checklistDone: d.checklistDone, checklistTotal: d.checklistTotal,
                 completedAt: d.completedAt, createdAt: d.createdAt, updatedAt: d.updatedAt, locked: d.locked,
                 assignedBy: d.assignedBy)
    }

    /// The combined tree split per workspace, with roles and "only me".
    static func account(_ t: AccountTree) -> UWAccount {
        var sectionsBy: [String: [CoreSection]] = [:]
        for s in t.sections { sectionsBy[s.notebookId, default: []].append(s) }
        var pagesBy: [String: [PageMeta]] = [:]
        for p in t.pages { pagesBy[p.sectionId, default: []].append(p) }
        var workspaces: [Workspace] = []
        var trees: [UWWorkspaceTree] = []
        for w in t.workspaces {
            let ws = Workspace(id: w.id, name: w.name, role: w.role, createdAt: w.createdAt)
            workspaces.append(ws)
            var roles: [String: UWRole] = [:]
            var only: Set<String> = []
            var notebooks: [Notebook] = []
            var sections: [CoreSection] = []
            var pages: [PageMeta] = []
            for nb in w.notebooks {
                notebooks.append(Notebook(id: nb.id, name: nb.name, color: nb.color, visibility: nb.visibility, position: nb.position))
                roles[nb.id] = role(nb.myRole)
                if nb.onlyMe { only.insert(nb.id) }
                let secs = sectionsBy[nb.id] ?? []
                sections += secs
                for s in secs { pages += pagesBy[s.id] ?? [] }
            }
            trees.append(UWWorkspaceTree(workspace: ws, tree: Tree(notebooks: notebooks, sections: sections, pages: pages),
                                         roles: roles, onlyMe: only))
        }
        let def = t.defaultWorkspaceId ?? t.workspaces.first(where: { $0.isDefault })?.id
        return UWAccount(workspaces: workspaces, defaultWorkspaceId: def, trees: trees)
    }
}

extension Core {
    // MARK: Tree and sync

    /// One workspace's tree from its own stored copy (or the server), roles derived: only when no combined tree is stored.
    func uwWorkspaceTree(_ ws: Workspace, fetch: Bool) -> UWWorkspaceTree? {
        let tree = cachedTree(workspaceId: ws.id) ?? (fetch ? (try? self.tree(workspaceId: ws.id)) : nil)
        guard let tree else { return nil }
        var roles: [String: UWRole] = [:]
        var only: Set<String> = []
        for nb in tree.notebooks {
            roles[nb.id] = UnifiedAPI.derivedRole(nb, workspaceRole: ws.role)
            if nb.visibility == "private" { only.insert(nb.id) }
        }
        return UWWorkspaceTree(workspace: ws, tree: tree, roles: roles, onlyMe: only)
    }

    /// The combined tree as stored on this device (local, instant).
    func uwCachedAccount() -> UWAccount? {
        cachedAccountTree().map(UnifiedAPI.account)
    }

    /// Every workspace's tree, from the store (local, instant).
    func uwCachedTrees(_ workspaces: [Workspace]) -> [UWWorkspaceTree] {
        if let a = uwCachedAccount(), !a.trees.isEmpty { return a.trees }
        return workspaces.compactMap { uwWorkspaceTree($0, fetch: false) }
    }

    /// After a write: the stored combined tree, or (no store) the server's.
    func uwCurrentAccount(_ workspaces: [Workspace]) -> UWAccount? {
        if let a = uwCachedAccount(), !a.trees.isEmpty { return a }
        if let t = try? accountTree() { return UnifiedAPI.account(t) }
        return nil
    }

    /// `sync_all` / `resync_all`: send what is queued and bring every workspace's tree and tasks up to date, then read them
    /// back from the store. `unlocked`: the locked pages are open, so the tasks come from the server (the store has them
    /// redacted).
    func uwSyncAll(_ workspaces: [Workspace], full: Bool = false, unlocked: Bool = false) throws -> UWSyncResult {
        var summary: AccountSyncSummary?
        do {
            summary = full ? try resyncAll() : try syncAll()
        } catch let e as CoreError where e == .SignedOut {
            throw e
        } catch {}
        let account = uwCurrentAccount(workspaces)
        let ids = account?.workspaces.map(\.id) ?? workspaces.map(\.id)
        let offline = summary?.summary.offline == true
        var list: [AccountTask]?
        if unlocked && !offline { list = try? accountTasks(workspaceIds: ids) }
        if list == nil { list = cachedAccountTasks(workspaceIds: ids) }
        if list == nil && !offline { list = try? accountTasks(workspaceIds: ids) }
        let details = (list ?? []).map(\.task)
        return UWSyncResult(workspaces: account?.workspaces, defaultWorkspaceId: account?.defaultWorkspaceId,
                            trees: account?.trees ?? workspaces.compactMap { uwWorkspaceTree($0, fetch: false) },
                            tasks: details.map(UnifiedAPI.listTask), details: details,
                            summary: summary?.summary, forgotten: summary?.forgottenWorkspaceIds ?? [], pending: pendingChanges())
    }

    // MARK: Tasks

    /// `account_tasks`: one task list over these workspaces (offline: the stored copies).
    func uwAccountTasks(_ workspaceIds: [String]) -> [CoreTask] {
        let list = (try? accountTasks(workspaceIds: workspaceIds)) ?? cachedAccountTasks(workspaceIds: workspaceIds) ?? []
        return list.map { UnifiedAPI.listTask($0.task) }
    }

    /// `cached_account_tasks`.
    func uwCachedAccountTasks(_ workspaceIds: [String]) -> [CoreTask]? {
        cachedAccountTasks(workspaceIds: workspaceIds)?.map { UnifiedAPI.listTask($0.task) }
    }

    /// Every task with all its fields, over these workspaces.
    func uwAccountTaskDetails(_ workspaceIds: [String]) throws -> [TaskDetail] {
        try accountTasks(workspaceIds: workspaceIds).map(\.task)
    }

    func uwCachedTaskDetails(_ workspaceIds: [String]) -> [TaskDetail] {
        cachedAccountTasks(workspaceIds: workspaceIds)?.map(\.task) ?? []
    }

    /// `create_task_with_audience` (the audience matters for standalone tasks only).
    func uwCreateTask(_ workspaceId: String, _ input: NewTaskInput, audience: UWAudience) throws -> CoreTask {
        try createTaskWithAudience(workspaceId: workspaceId, task: input, audience: UnifiedAPI.audience(audience))
    }

    /// `set_task_audience`.
    func uwSetTaskAudience(_ taskId: String, _ audience: UWAudience, teamId: String?) throws -> TaskDetail {
        try setTaskAudience(taskId: taskId, audience: UnifiedAPI.audience(audience), teamId: teamId)
    }

    /// `cached_task_audience`.
    func uwTaskAudience(_ taskId: String) -> UWAudience? {
        cachedTaskAudience(taskId: taskId).map { UnifiedAPI.audience($0) }
    }

    // MARK: Search

    /// `search_all`: page and task matches over these workspaces, in workspace order.
    func uwSearchAll(_ query: String, _ workspaces: [Workspace], limit: UInt32? = nil) throws -> UWSearchResults {
        let r = try searchAll(query: query, workspaceIds: workspaces.map(\.id), limit: limit)
        return UWSearchResults(pages: r.pages.map { UWPageHit(hit: $0.hit, workspaceId: $0.workspaceId, workspaceName: $0.workspaceName) },
                               tasks: r.tasks)
    }

    // MARK: Grants (the Share dialog)

    func uwNotebookGrants(_ notebookId: String, workspaceId: String) throws -> UWGrants {
        UnifiedAPI.grants(try notebookGrants(notebookId: notebookId))
    }

    func uwSetNotebookGrants(_ notebookId: String, workspaceId: String, _ grants: [UWGrant]) throws -> UWGrants {
        let list = grants.map {
            NotebookGrant(principalKind: UnifiedAPI.principalKind($0.kind), principalId: $0.principalId,
                          role: UnifiedAPI.grantRole($0.role), name: $0.name)
        }
        return UnifiedAPI.grants(try setNotebookGrants(notebookId: notebookId, grants: list))
    }

    func uwAddGrant(_ notebookId: String, workspaceId: String, _ grant: UWGrant) throws -> UWGrants {
        UnifiedAPI.grants(try addNotebookGrant(notebookId: notebookId, principalKind: UnifiedAPI.principalKind(grant.kind),
                                               principalId: grant.principalId, role: UnifiedAPI.grantRole(grant.role)))
    }

    func uwRemoveGrant(_ notebookId: String, workspaceId: String, kind: UWPrincipal, principalId: String) throws -> UWGrants {
        UnifiedAPI.grants(try removeNotebookGrant(notebookId: notebookId, principalKind: UnifiedAPI.principalKind(kind),
                                                  principalId: principalId))
    }

    /// `share_candidates`: the workspace's people and Teams.
    func uwShareCandidates(_ ws: Workspace) throws -> UWCandidates {
        let c = try shareCandidates(workspaceId: ws.id)
        return UWCandidates(workspaceId: c.workspaceId, workspaceName: c.workspaceName, people: c.people, teams: c.teams)
    }

    /// `admin_notebooks` (owners/admins).
    func uwAdminNotebooks(_ ws: Workspace, me: String?) throws -> [UWAdminNotebook] {
        try adminNotebooks(workspaceId: ws.id).filter { !$0.inTrash }.map {
            UWAdminNotebook(id: $0.id, name: $0.name, color: $0.color, createdBy: $0.createdBy, mine: $0.mine,
                            grants: $0.grants.map(UnifiedAPI.grant))
        }
    }

    /// `take_over_notebook`.
    func uwTakeOver(_ notebookId: String) throws {
        _ = try takeOverNotebook(notebookId: notebookId)
    }

    /// `set_default_workspace`.
    func uwSetDefaultWorkspace(_ workspaceId: String) throws {
        try setDefaultWorkspace(workspaceId: workspaceId)
    }
}
