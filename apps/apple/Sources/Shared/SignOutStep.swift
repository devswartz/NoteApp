/// Signing out with changes the server doesn't have yet: they are sent first (`syncing`), and when some are still unsent the
/// person is asked (`unsynced`). The core keeps those for this account and sends them when it signs in again, except edits
/// on an unlocked locked page (`locked`): the device can't keep those, so signing out loses them, and the question says so.
enum SignOutStep: Equatable {
    case syncing
    case unsynced(Int, locked: Bool)

    /// How long signing out may wait for the changes to be sent (the web's limit).
    static let syncMs: UInt32 = 8000
    /// A sync quicker than this isn't worth a notice.
    static let noticeAfter = 0.3

    /// What follows the sync: a question when changes are left, nothing (sign out) when all were sent.
    static func after(unsent: Int, locked: Bool = false) -> SignOutStep? { unsent > 0 ? .unsynced(unsent, locked: locked) : nil }
}
