import Foundation

/// The rules of tasks across workspaces that need no app state (docs/rewrite/tasks-workspaces-calendar.md §2.4, §4): names
/// tags and teams merge by, which ids a stored tag or team id stands for, which saved views are listed for the Tasks filter,
/// and where quick add starts. Plain Foundation so the unit tests compile it (UnitTests/TaskScopeRulesTests.swift);
/// `TaskNames` and `SessionModel` (TasksAcross.swift) use them on the app's types.
enum TaskScopeRules {
    /// The name a tag or team is merged by: trimmed, any case.
    static func key(_ name: String) -> String { name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    /// `ids`, and every id of `pool` whose name is the name of one of them (names looked up in `all`, the ids of every
    /// workspace): a tag picked in one workspace matches the tag of that name in every selected workspace.
    static func sameNamed(_ ids: Set<String>, pool: [(id: String, name: String)], all: [(id: String, name: String)]) -> Set<String> {
        guard !ids.isEmpty else { return [] }
        let names = Set(all.filter { ids.contains($0.id) }.map { key($0.name) })
        var out = ids
        for t in pool where names.contains(key(t.name)) { out.insert(t.id) }
        return out
    }

    /// The indexes of `names` to keep, one per merged name (the first one).
    static func firstOfEachName(_ names: [String]) -> [Int] {
        var seen: Set<String> = []
        return names.indices.filter { seen.insert(key(names[$0])).inserted }
    }

    /// A saved view is listed for the filter `selected` (empty: every workspace): a personal one always, a shared one only
    /// while its workspace is selected.
    static func listed(sharedWorkspaceId: String?, selected: Set<String>) -> Bool {
        guard let ws = sharedWorkspaceId else { return true }
        return selected.isEmpty || selected.contains(ws)
    }

    /// The workspaces quick add offers: the selected ones the person may add to, else every one they may add to (never a
    /// workspace where they are a viewer). `workspaces` in the account's order, with their roles.
    static func quickAddOffered(_ workspaces: [(id: String, role: String)], selected: Set<String>) -> [String] {
        let editable = workspaces.filter { $0.role != "viewer" }.map(\.id)
        let picked = editable.filter { selected.contains($0) }
        return picked.isEmpty ? editable : picked
    }

    /// Where quick add starts: the only one offered, else the last used, else the default workspace, else the first.
    static func quickAddStart(_ offered: [String], last: String?, defaultId: String?) -> String? {
        if offered.count == 1 { return offered[0] }
        if let last, offered.contains(last) { return last }
        if let defaultId, offered.contains(defaultId) { return defaultId }
        return offered.first
    }

    /// The chips a saved view opens with: its shared workspace, [] for every workspace, its picks; nil when the picks are all
    /// gone (the view is kept and asks for new ones).
    static func scope(sharedWorkspaceId: String?, allWorkspaces: Bool, workspaceIds: [String], scopeGone: Bool) -> Set<String>? {
        if let ws = sharedWorkspaceId { return [ws] }
        if allWorkspaces { return [] }
        return scopeGone ? nil : Set(workspaceIds)
    }

    /// A saved view's workspaces on screen (`chips`) are not the ones it remembers (`saved`; nil: it remembers none), or the
    /// ones it picked are all gone (the web's scopeChanged, savedViewsCore.ts).
    static func scopeChanged(saved: Set<String>?, chips: Set<String>, scopeGone: Bool) -> Bool {
        scopeGone || (saved.map { $0 != chips } ?? false)
    }

    /// Reset is offered: the filters, sort, group or Completed differ from how the view opened; on a saved view also its
    /// list or calendar, or its workspaces. A built-in view's workspace chips are the person's own and never count.
    static func canReset(savedViewOpen: Bool, setupChanged: Bool, presentationChanged: Bool, scopeChanged: Bool) -> Bool {
        setupChanged || (savedViewOpen && (presentationChanged || scopeChanged))
    }

    /// The bulk bar's "Move to workspace" list (the web's BulkActions.tsx): the workspaces the user may change tasks in, and
    /// only when there is more than one.
    static func moveWorkspaces(_ all: [(id: String, name: String, role: String)]) -> [(id: String, name: String)] {
        let mine = all.filter { $0.role != "viewer" }.map { (id: $0.id, name: $0.name) }
        return mine.count > 1 ? mine : []
    }

    /// The picked tasks a move to `workspaceId` takes (the web's moveToWorkspace): not a subtask picked with its parent (it
    /// goes with it), not a task already there.
    static func toWorkspace(_ picked: [(id: String, workspace: String, parent: String?)], _ workspaceId: String) -> [String] {
        let ids = Set(picked.map(\.id))
        return picked.filter { t in t.workspace != workspaceId && !(t.parent.map { ids.contains($0) } ?? false) }.map(\.id)
    }

    static func movedSaid(_ n: Int, to workspace: String) -> String { "Moved \(n) \(n == 1 ? "task" : "tasks") to \(workspace)" }

    /// How many tasks a bulk change left alone, by why (view only, no such team, no such tag, anything else).
    static func skipCounts(_ reasons: [String]) -> (viewOnly: Int, team: Int, tag: Int, other: Int) {
        let viewOnly = reasons.filter { $0 == "viewOnly" }.count
        let team = reasons.filter { $0 == "noSuchTeam" }.count
        let tag = reasons.filter { $0 == "noSuchTag" }.count
        return (viewOnly, team, tag, reasons.count - viewOnly - team - tag)
    }
}
