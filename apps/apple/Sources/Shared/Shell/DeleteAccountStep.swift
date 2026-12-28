import Foundation

/// How "Delete account" is confirmed, from the server's preview (`deleteConfirm`, `sharedDeleteUrl`).
/// `password`: the app's own account, deleted here with the password (older servers send no `deleteConfirm`).
/// `shared`: the account is on the shared login and is deleted as a whole on the sign-in service's page, opened in the
/// system browser with the server's address unchanged. `sharedUnavailable`: shared, but the server sent no address that
/// can be opened; say so. A shared account never gets the password form, and the app never builds the address itself.
enum DeleteAccountStep: Equatable {
    case password
    case shared(URL)
    case sharedUnavailable

    /// The server's error code when DELETE is refused because the account is on the shared login (409).
    static let deleteAtCore = "delete_at_core"

    static func from(confirm: String?, url: String?) -> DeleteAccountStep {
        guard confirm == "shared" else { return .password }
        guard let url, let parsed = URL(string: url), parsed.scheme?.lowercased() == "https",
              let host = parsed.host, !host.isEmpty else { return .sharedUnavailable }
        return .shared(parsed)
    }

    var isShared: Bool { self != .password }
}
