import Foundation
import NotiveloCore
import SwiftUI

// Tasks across workspaces (docs/rewrite/tasks-workspaces-calendar.md §4, the web's src/pages/tasks/scope.ts,
// scopeFacets.ts and rights.ts): "selected" is the workspaces of the Tasks filter (none picked = every workspace). Pickers
// list the people, tags and teams of the selected workspaces; tags and teams are merged by name (trimmed, any case, the
// first workspace's colour), and a stored tag or team id stands for its name, so it matches the tag or team of that name in
// every selected workspace. Edit rights come from each task's own workspace (and notebook), never the open one.

/// Tag and team names across workspaces.
enum TaskNames {
    /// The name a tag or team is merged by.
    static func key(_ name: String) -> String { name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }

    /// The names once each (the first spelling kept).
    static func unique(_ names: [String]) -> [String] {
        var seen: Set<String> = []
        return names.filter { seen.insert(key($0)).inserted }
    }

    /// `ids`, and every tag of `pool` named as one of them (their names looked up in `all`).
    static func sameNamed(_ ids: Set<String>, in pool: [TaskTag], all: [TaskTag]) -> Set<String> {
        guard !ids.isEmpty else { return [] }
        let names = Set(all.filter { ids.contains($0.id) }.map { key($0.name) })
        var out = ids
        for t in pool where names.contains(key(t.name)) { out.insert(t.id) }
        return out
    }

    /// `ids`, and every team of `pool` named as one of them.
    static func sameNamedTeams(_ ids: Set<String>, in pool: [TaskTeam], all: [TaskTeam]) -> Set<String> {
        guard !ids.isEmpty else { return [] }
        let names = Set(all.filter { ids.contains($0.id) }.map { key($0.name) })
        var out = ids
        for t in pool where names.contains(key(t.name)) { out.insert(t.id) }
        return out
    }

    /// One tag per name, in the order given (the first one's id and colour).
    static func mergedTags(_ list: [TaskTag]) -> [TaskTag] {
        var seen: Set<String> = []
        return list.filter { seen.insert(key($0.name)).inserted }
    }

    /// One team per name, in the order given (the first one's id and colour, everyone of every team of that name); a subteam
    /// hangs under the merged team of its parent's name.
    static func mergedTeams(_ list: [TaskTeam]) -> [TaskTeam] {
        let byId = Dictionary(list.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var out: [TaskTeam] = []
        var index: [String: Int] = [:]
        var parentName: [String: String] = [:]
        for t in list {
            let k = key(t.name)
            if let i = index[k] {
                let more = t.memberIds.filter { !out[i].memberIds.contains($0) }
                out[i].memberIds += more
            } else {
                index[k] = out.count
                out.append(t)
                if let p = t.parentId.flatMap({ byId[$0] }) { parentName[k] = key(p.name) }
            }
        }
        for i in out.indices {
            let k = key(out[i].name)
            out[i].parentId = parentName[k].flatMap { index[$0] }.map { out[$0].id }
        }
        return out
    }

    /// The picked ids of one merged entry: on when any id of that name is picked; toggling takes every id of that name
    /// off, or puts the entry's id on.
    static func isPicked(_ name: String, _ picked: Set<String>, all: [TaskTag]) -> Bool {
        all.contains { picked.contains($0.id) && key($0.name) == key(name) }
    }

    static func toggle(_ tag: TaskTag, _ picked: inout Set<String>, all: [TaskTag]) {
        if isPicked(tag.name, picked, all: all) {
            let ids = Set(all.filter { key($0.name) == key(tag.name) }.map(\.id))
            picked.subtract(ids)
        } else {
            picked.insert(tag.id)
        }
    }

    static func isPickedTeam(_ name: String, _ picked: Set<String>, all: [TaskTeam]) -> Bool {
        all.contains { picked.contains($0.id) && key($0.name) == key(name) }
    }

    static func toggleTeam(_ team: TaskTeam, _ picked: inout Set<String>, all: [TaskTeam]) {
        if isPickedTeam(team.name, picked, all: all) {
            picked.subtract(Set(all.filter { key($0.name) == key(team.name) }.map(\.id)))
        } else {
            picked.insert(team.id)
        }
    }
}

extension SessionModel {
    /// Every workspace's tags.
    var allTags: [TaskTag] { tags }

    /// The selected workspaces' ids in the account's order (none picked: all of them).
    func scopeWorkspaceIds(_ selected: Set<String>) -> [String] {
        let all = shownWorkspaces.map(\.id)
        let picked = all.filter { selected.contains($0) }
        return selected.isEmpty || picked.isEmpty ? all : picked
    }

    /// The tags of the selected workspaces (every tag; one per name: `TaskNames.mergedTags`).
    func scopeTags(_ selected: Set<String>) -> [TaskTag] {
        if preview { return tags }
        return scopeWorkspaceIds(selected).flatMap { tagsBy[$0] ?? [] }
    }

    func scopeTeams(_ selected: Set<String>) -> [TaskTeam] {
        if preview { return teams }
        return scopeWorkspaceIds(selected).flatMap { teamsBy[$0] ?? [] }
    }

    /// The members of the selected workspaces, once each (user ids are global).
    func scopeMembers(_ selected: Set<String>) -> [WorkspaceMember] {
        if preview { return members }
        var seen: Set<String> = []
        return scopeWorkspaceIds(selected).flatMap { membersBy[$0] ?? [] }.filter { seen.insert($0.id).inserted }
    }

    /// The tasks of the selected workspaces (counts and badges follow the filter; the app icon counts every workspace).
    func scopedTasks(_ selected: Set<String>) -> [CoreTask] {
        guard !selected.isEmpty, !preview else { return shownTasks }
        return shownTasks.filter { selected.contains($0.workspaceId) }
    }

    /// Each task's rights in its own workspace and notebook (`Core.taskPermissions`, from the store), read after the task
    /// list changes; `canEdit(task:)` uses them.
    func loadTaskPermissions() {
        guard !preview, !tasks.isEmpty else { return }
        let ids = tasks.map(\.id)
        call({ $0.taskPermissions(taskIds: ids) }) { result in
            guard case let .success(list) = result else { return }
            self.taskPerms = Dictionary(list.map { ($0.taskId, $0) }, uniquingKeysWith: { a, _ in a })
        }
    }

    /// The task list changed: its rights are read again a moment later (once for a burst of changes).
    func schedulePermissions() {
        guard !preview else { return }
        permsWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.loadTaskPermissions() }
        permsWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3, execute: work)
    }

    /// A bulk change across workspaces (`Core.bulk*Across`): what changed gets one Undo; what was left alone is said ("3 not
    /// changed: view only").
    func bulkAcross(_ ids: [String], _ text: String, shell: Shell, name: String = "", _ work: @escaping (Core) throws -> TaskBulkOutcome) {
        call(work) { result in
            switch result {
            case let .success(o):
                let changed = max(0, ids.count - o.skipped.count)
                var parts: [String] = []
                if changed > 0 { parts.append("\(text) \u{00B7} \(changed) task\(changed == 1 ? "" : "s")") }
                parts += TaskBulkSkips.words(o.skipped, name: name)
                let undo = o.result.undo
                let message = parts.joined(separator: " \u{00B7} ")
                if changed > 0 {
                    shell.say(message) { [weak self] in self?.undoTasks(undo) }
                } else if !message.isEmpty {
                    shell.say(message)
                }
            case let .failure(e):
                if !(e is CancellationError) { shell.say(CoreBridge.message(e)) }
            }
            self.refreshTasks()
        }
    }

    // MARK: Quick add's workspace

    static let lastQuickAddKey = "noteapp.quickAddWorkspace"

    /// Where a new task may go, given the Tasks filter (the web's `newTaskWorkspace`, `Core.quickAddTargets`): the selected
    /// workspaces the person may add to (else every one they may add to; never a viewer's), and the one to start with (the
    /// only one, else the last used, else the default workspace, else the first).
    func quickAddTargets(_ selected: Set<String>) -> (workspaces: [Workspace], start: String?) {
        let editable = workspaces.filter { $0.role != "viewer" }
        let picked = editable.filter { selected.contains($0.id) }
        let offered = picked.isEmpty ? editable : picked
        let last = UserDefaults.standard.string(forKey: Self.lastQuickAddKey)
        let start: String?
        if offered.count == 1 {
            start = offered[0].id
        } else if let last, offered.contains(where: { $0.id == last }) {
            start = last
        } else if let d = defaultWorkspaceId, offered.contains(where: { $0.id == d }) {
            start = d
        } else {
            start = offered.first?.id
        }
        return (offered, start)
    }

    func rememberQuickAddWorkspace(_ id: String?) {
        guard !preview, let id else { return }
        UserDefaults.standard.set(id, forKey: Self.lastQuickAddKey)
    }

    // MARK: Live saved views

    /// Hear when saved views change (the server's events socket, `Core.startServerEvents`): `viewsVersion` goes up and the
    /// Tasks screen reloads its views. After every sign-in, the core being new.
    func listenToViews() {
        let hub = SavedViewsHub(self)
        _ = local { core in
            core.setSavedViewsListener(listener: hub)
            core.startServerEvents()
        }
    }
}

/// The core's `SavedViewsListener`: called off the main thread, so it only hops to it.
final class SavedViewsHub: SavedViewsListener, @unchecked Sendable {
    private weak var session: SessionModel?

    init(_ session: SessionModel) { self.session = session }

    func onSavedViewsChanged() {
        DispatchQueue.main.async { [weak self] in self?.session?.viewsVersion += 1 }
    }
}

/// What a bulk change left alone, as the toast says it.
enum TaskBulkSkips {
    static func words(_ skipped: [TaskBulkSkip], name: String) -> [String] {
        var out: [String] = []
        let viewOnly = skipped.filter { $0.reason == .viewOnly }.count
        let team = skipped.filter { $0.reason == .noSuchTeam }.count
        let tag = skipped.filter { $0.reason == .noSuchTag }.count
        let other = skipped.count - viewOnly - team - tag
        if viewOnly > 0 { out.append(L10n.tasksBulkSkippedViewOnly(count: viewOnly)) }
        if team > 0 { out.append(L10n.tasksBulkTeamMissing(count: team, name: name)) }
        if tag > 0 { out.append(L10n.appleTasksBulkTagMissing(count: tag, name: name)) }
        if other > 0 { out.append(L10n.appleTasksBulkNotChanged(count: other)) }
        return out
    }

    /// The tasks of `list` the person can't change (counted before a change that doesn't go through the core's bulk calls).
    static func viewOnly(_ list: [CoreTask], _ session: SessionModel) -> (editable: [CoreTask], skipped: Int) {
        let editable = list.filter { session.preview || (!$0.locked && session.canEdit(task: $0)) }
        return (editable, list.count - editable.count)
    }
}

/// Bulk assign's people (the web's `bulkAssignCandidates`): everyone in a workspace of the selected tasks; a person who is not
/// in every one of those workspaces is shown disabled, "Not in <Workspace>".
struct AssignCandidateRow: Identifiable {
    let member: WorkspaceMember
    /// The first workspace of the tasks the person is not in (nil: in all of them).
    let missing: String?
    var id: String { member.id }
}

extension SessionModel {
    func assignCandidates(_ list: [CoreTask]) -> [AssignCandidateRow] {
        if preview { return LookData.members.map { AssignCandidateRow(member: $0, missing: nil) } }
        let ws = scopeWorkspaceIds(Set(list.map(\.workspaceId))).filter { id in list.contains { $0.workspaceId == id } }
        var seen: Set<String> = []
        let people = ws.flatMap { membersBy[$0] ?? [] }.filter { $0.role != "viewer" && seen.insert($0.id).inserted }
        return people.map { m in
            let gone = ws.first { id in !(membersBy[id] ?? []).contains { $0.id == m.id } }
            return AssignCandidateRow(member: m, missing: gone.flatMap { id in workspaces.first { $0.id == id }?.name })
        }
    }

    /// Bulk tags (existing tags only): the tag names of the selected tasks' workspaces, once each.
    func bulkTagNames(_ list: [CoreTask]) -> [TaskTag] {
        if preview { return LookData.tags }
        let ws = Set(list.map(\.workspaceId))
        return TaskNames.mergedTags(scopeWorkspaceIds(ws).filter { ws.contains($0) }.flatMap { tagsBy[$0] ?? [] })
    }

    /// Bulk team: the team names of the selected tasks' workspaces, once each.
    func bulkTeamNames(_ list: [CoreTask]) -> [TaskTeam] {
        if preview { return LookData.teams }
        let ws = Set(list.map(\.workspaceId))
        return TaskNames.mergedTeams(scopeWorkspaceIds(ws).filter { ws.contains($0) }.flatMap { teamsBy[$0] ?? [] })
    }

    /// Every task of `list` has a tag named `name`.
    func allHaveTag(_ list: [CoreTask], named name: String) -> Bool {
        let ids = Set(allTags.filter { TaskNames.key($0.name) == TaskNames.key(name) }.map(\.id))
        return !list.isEmpty && list.allSatisfy { t in t.tagIds.contains { ids.contains($0) } }
    }
}
