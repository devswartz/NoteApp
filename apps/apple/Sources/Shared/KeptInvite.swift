import Foundation
import NotiveloCore

/// An invite link opened in the app (`https://<host>/invite/<token>`, `notivelo://invite/<token>`), kept on this device until
/// the workspace is open: through sign-up, the "Check your email" screen and app restarts (src/components/sharing/InvitePage.tsx
/// keeps the same in local storage). The emailed link also carries `#e=<proof>`, the proof that the reader has the invited
/// mailbox: sent with sign-up (`Core.registerInvited`) or, signed in but unconfirmed, to `Core.verifyInvite`; either one
/// confirms the address and joins the workspace at once. `workspaceId`, `email` and `pageId` come from the invite's lookup.
struct KeptInvite: Codable, Equatable {
    var token: String
    var proof: String?
    var workspaceId: String?
    /// The invited address: the sign-up form is filled with it.
    var email: String?
    /// Set for an invite to one page (the Join dialog opens the page).
    var pageId: String?

    private static let key = "pendingInvite"

    /// The invite kept on this device, if any.
    static var saved: KeptInvite? {
        UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(KeptInvite.self, from: $0) }
    }

    static func save(_ invite: KeptInvite?) {
        if let invite, let data = try? JSONEncoder().encode(invite) {
            UserDefaults.standard.set(data, forKey: key)
        } else {
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    /// The invite a link holds (the whole address, fragment included: `Core.parseInviteLink`), or nil when it is not an
    /// invite link. Older `/invites/<token>` links are read by their path (no proof).
    static func from(_ url: URL) -> KeptInvite? {
        if let link = parseInviteLink(url: url.absoluteString) { return KeptInvite(token: link.token, proof: link.proof) }
        let isWeb = url.scheme == "http" || url.scheme == "https"
        let parts = ((isWeb ? [] : [url.host]) + url.pathComponents).compactMap { $0 }.filter { $0 != "/" }
        guard let i = parts.firstIndex(where: { $0 == "invite" || $0 == "invites" }), i + 1 < parts.count else { return nil }
        return KeptInvite(token: parts[i + 1])
    }

    /// What sign-up sends (the core leaves the invite out when there is no proof).
    var link: InviteLink { InviteLink(token: token, proof: proof) }
}
