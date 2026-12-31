import NotiveloCore
import SwiftUI

/// Who a task names (`TaskPeopleRules`, the core's `task_people`): the members of the task's own workspace, then the people
/// who can open its page. The core keeps the lists on the device, so names are there before a page shows, and offline.
extension SessionModel {
    private func shown(_ m: WorkspaceMember) -> ShownPerson { ShownPerson(id: m.id, name: m.name, color: m.color) }

    private func peopleWorkspace(_ task: CoreTask) -> String { task.workspaceId.isEmpty ? (workspaceId ?? "") : task.workspaceId }

    private var shownMe: ShownPerson? { shownUser.map { ShownPerson(id: $0.id, name: $0.name, color: $0.color) } }

    private func knownMembers(_ workspace: String) -> [ShownPerson] { (preview ? shownMembers : members(in: workspace)).map(shown) }

    private func pagePeople(_ task: CoreTask) -> [ShownPerson] {
        namedPeople[PeopleKey(workspace: peopleWorkspace(task), page: task.pageId)] ?? []
    }

    /// Who `id` is on this task (its assignee, or who assigned it); nil when this viewer is given no name.
    func taskPerson(_ id: String?, on task: CoreTask) -> ShownPerson? {
        guard let id else { return nil }
        return TaskPeopleRules.find(id, members: knownMembers(peopleWorkspace(task)), page: pagePeople(task), me: shownMe)
    }

    func assignee(of task: CoreTask) -> AssigneeState {
        TaskPeopleRules.state(task.assigneeId, members: knownMembers(peopleWorkspace(task)), page: pagePeople(task), me: shownMe)
    }

    /// Names for the people on the tasks that the member lists here don't have: what the device keeps at once, then the
    /// server's answer (the core asks again only for a list that is no longer fresh).
    func loadTaskPeople() {
        guard !preview else { return }
        var wanted: [PeopleKey: Set<String>] = [:]
        for t in tasks {
            let ws = peopleWorkspace(t)
            guard !ws.isEmpty else { continue }
            let known = Set(members(in: ws).map(\.id))
            for id in [t.assigneeId, details[t.id]?.assignedBy].compactMap({ $0 }) where !id.isEmpty && !known.contains(id) {
                wanted[PeopleKey(workspace: ws, page: t.pageId), default: []].insert(id)
            }
        }
        guard !wanted.isEmpty else { return }
        let asked = wanted.map { (key: $0.key, ids: Array($0.value)) }
        for a in asked {
            let kept = local { $0.cachedTaskPeople(workspaceId: a.key.workspace, pageId: a.key.page, userIds: a.ids) } ?? []
            if !kept.isEmpty { keepNamed(kept, for: a.key) }
        }
        call({ core in
            asked.map { a in (a.key, core.taskPeople(workspaceId: a.key.workspace, pageId: a.key.page, userIds: a.ids)) }
        }) { result in
            guard case let .success(found) = result else { return }
            for (key, people) in found { self.keepNamed(people, for: key) }
        }
    }

    private func keepNamed(_ people: [TaskPerson], for key: PeopleKey) {
        let list = people.map { ShownPerson(id: $0.id, name: $0.name, color: $0.color) }
        if namedPeople[key] ?? [] != list { namedPeople[key] = list }
    }
}

/// One list of names: a workspace's, for the tasks of one page (or of no page).
struct PeopleKey: Hashable {
    var workspace: String
    var page: String?
}

/// The neutral avatar of "Assigned to someone else" (the web's `UnnamedAvatar`): a person outline, no initials, no colour.
struct UnnamedAvatar: View {
    var size: CGFloat = 20
    let palette: Palette

    var body: some View {
        Circle()
            .fill(palette.bgActive.color)
            .overlay(Circle().strokeBorder(palette.borderStrong.color, lineWidth: 1))
            .overlay(Icon(name: "user-round", size: size * 0.6, color: palette.textMuted.color))
            .frame(width: size, height: size)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(TaskPeopleRules.someoneElseLabel)
            .help(TaskPeopleRules.someoneElseLabel)
    }
}
