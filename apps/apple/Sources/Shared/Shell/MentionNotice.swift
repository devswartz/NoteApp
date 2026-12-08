import Foundation
import NotiveloCore

/// The "you were mentioned" catch-up (`Core.mentionCatchUp`): when the app opens or comes to the front, unread
/// @mentions newer than what this device last showed become one sticky toast with Open. iOS also gets a push for each
/// mention; the Mac has no push, so this is how it hears about them. The marker ("last shown" instant) is per account and
/// per device, in UserDefaults; opening the inbox moves it to now.
enum MentionNotice {
    /// At most one check every 30 s (shared by all windows, so two Mac windows don't both show it).
    private static var lastCheck: Date?
    private static var checking = false

    private static func key(_ userId: String) -> String { "mentionsSeen.\(userId)" }

    private static func iso(_ date: Date) -> String { ISO8601DateFormatter().string(from: date) }

    /// The inbox was opened: everything up to now has been seen.
    static func markSeen(_ session: SessionModel) {
        guard !session.preview, let uid = session.user?.id else { return }
        UserDefaults.standard.set(iso(Date()), forKey: key(uid))
    }

    /// Ask the server for mentions since the marker, and say so if there are any.
    static func check(_ session: SessionModel, _ shell: Shell) {
        guard !session.preview, session.phase == .signedIn, let uid = session.user?.id, !checking else { return }
        if let last = lastCheck, Date().timeIntervalSince(last) < 30 { return }
        lastCheck = Date()
        checking = true
        let defaults = UserDefaults.standard
        let seen = defaults.string(forKey: key(uid)) ?? iso(Date().addingTimeInterval(-24 * 60 * 60))
        session.call({ try $0.mentionCatchUp(seenAfter: seen) }) { result in
            checking = false
            guard case let .success(found) = result, let m = found, session.user?.id == uid else { return }
            defaults.set(m.createdAt, forKey: key(uid))
            shell.inbox.noteUnread(Int(m.unread))
            show(m, session, shell)
        }
    }

    private static func show(_ m: MentionCatchUp, _ session: SessionModel, _ shell: Shell) {
        let text: String
        if m.count <= 1 {
            text = "You were mentioned in “\(m.pageTitle ?? m.title)”"
        } else if let page = m.pageTitle {
            text = "\(m.count) new mentions · newest in “\(page)”"
        } else {
            text = "\(m.count) new mentions"
        }
        let close = { [weak shell] in
            shell?.toast = nil
            shell?.toastAction = nil
            shell?.toastDismiss = nil
        }
        shell.sticky(text, action: (label: "Open", run: { [weak shell] in
            close()
            guard let shell else { return }
            if m.count <= 1 { shell.inbox.markRead(m.notificationId, session) }
            if let link = m.link, let url = URL(string: SessionModel.production + link), let parsed = DeepLink.parse(url) {
                session.pendingLink = parsed
            } else if let page = m.pageId {
                session.pendingLink = DeepLink(workspaceId: nil, target: .page(page))
            } else {
                shell.menu = .inbox
            }
        }), dismiss: close)
    }
}
