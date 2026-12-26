import Foundation

/// "Request access" to a notebook (the web's RequestAccess.tsx and AccessRequestPage.tsx): the choices of its two dialogs and which
/// actions a request offers. Pure (roles as the server's words "view" / "edit" / "manage"), so the unit tests compile it on its own.
enum AccessRequestRules {
    /// The ask dialog's "Ask to": Edit is preselected; "Either" sends no role.
    static let askRoles = ["View", "Edit", "Either"]
    static let askDefault = 1
    static func askRole(_ index: Int) -> String? {
        switch index {
        case 0: return "view"
        case 1: return "edit"
        default: return nil
        }
    }

    /// The roles someone who decides can give.
    static let decideRoles = ["View", "Edit", "Manage"]
    static func decideRole(_ index: Int) -> String {
        switch index {
        case 2: return "manage"
        case 1: return "edit"
        default: return "view"
        }
    }

    /// The role preselected when deciding: the one asked for, else View.
    static func decideIndex(_ asked: String?) -> Int {
        switch asked {
        case "manage": return 2
        case "edit": return 1
        default: return 0
        }
    }

    /// What a request offers the person looking at it.
    enum Actions: Equatable {
        /// Pending and theirs to decide: the role picker, Approve and Decline.
        case decide
        /// Pending and their own: where it stands, and "Withdraw request".
        case withdraw
        /// Where it stands, nothing to do.
        case none
    }

    static func actions(pending: Bool, canDecide: Bool, mine: Bool) -> Actions {
        guard pending else { return .none }
        if canDecide { return .decide }
        return mine ? .withdraw : .none
    }

    static let maxMessage = 500
    /// The optional message as it is sent: trimmed, at most 500 characters (the web's maxLength).
    static func message(_ text: String) -> String {
        String(text.trimmingCharacters(in: .whitespacesAndNewlines).prefix(maxMessage))
    }
}
