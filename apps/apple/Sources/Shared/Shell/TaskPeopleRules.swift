import Foundation

/// A person a task names, as far as showing them goes.
struct ShownPerson: Equatable {
    var id: String
    var name: String
    /// #rrggbb, the colour of their avatar.
    var color: String
}

/// Who a task's assignee is to this viewer. The same three states as the web (`useTaskPerson`, `AssigneeChip`): there is no
/// "is it me" case, the signed-in user is found like anyone else.
enum AssigneeState: Equatable {
    case unassigned
    case named(ShownPerson)
    /// Assigned to someone this viewer is given no name for: a neutral avatar, never a guessed name.
    case someoneElse

    var person: ShownPerson? {
        if case let .named(p) = self { return p }
        return nil
    }
}

enum TaskPeopleRules {
    static let someoneElseLabel = "Assigned to someone else"
    static let someoneElseName = "Someone else"

    /// The members of the task's own workspace, then the people the core named for the task's page; the signed-in user is
    /// also known from the sign-in (a first start without the network).
    static func find(_ id: String, members: [ShownPerson], page: [ShownPerson], me: ShownPerson?) -> ShownPerson? {
        members.first { $0.id == id } ?? page.first { $0.id == id } ?? (me?.id == id ? me : nil)
    }

    static func state(_ id: String?, members: [ShownPerson], page: [ShownPerson], me: ShownPerson?) -> AssigneeState {
        guard let id, !id.isEmpty else { return .unassigned }
        return find(id, members: members, page: page, me: me).map(AssigneeState.named) ?? .someoneElse
    }
}
