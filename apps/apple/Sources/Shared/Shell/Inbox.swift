import NotiveloCore
import Observation
import SwiftUI

/// The notification inbox behind the bell (src/components/sharing/inbox.ts and NotificationBell.tsx): the newest
/// notifications, how many are unread, and "load more" for older ones. Online only (nothing is kept on the device).
@Observable
final class InboxModel {
    private(set) var items: [AppNotification] = []
    private(set) var unread = 0
    private(set) var nextBefore: String?
    private(set) var loaded = false
    private(set) var loadingMore = false
    private(set) var error: String?
    /// Read notifications are hidden until "Show read" (clearing a notification = marking it read, as on the web; hiding
    /// read ones is what makes the list actually clear). For this session only.
    var showRead = false
    @ObservationIgnored private var generation = 0

    /// What the For you list shows: unread only, or everything loaded with "Show read".
    var visible: [AppNotification] { showRead ? items : items.filter { !$0.isRead } }
    var readCount: Int { items.reduce(0) { $0 + ($1.isRead ? 1 : 0) } }
    private static let pageSize: UInt32 = 30

    /// Forget everything (another account signed in).
    func reset() {
        generation += 1
        items = []
        unread = 0
        nextBefore = nil
        loaded = false
        loadingMore = false
        error = nil
        showRead = false
    }

    /// Ask the server again: the bell's count, and with `list` (the inbox is open) the newest page too, unless older
    /// pages were loaded below it (they stay as they are; only the count follows).
    func refresh(_ session: SessionModel, list: Bool) {
        guard !session.preview else { return }
        let gen = generation
        if list && (!loaded || items.count <= Int(Self.pageSize)) {
            session.call({ try $0.notifications(limit: Self.pageSize, before: nil) }) { [weak self] result in
                guard let self, gen == self.generation else { return }
                switch result {
                case let .success(page):
                    self.items = page.items
                    self.unread = Int(page.unread)
                    self.nextBefore = page.nextBefore
                    self.loaded = true
                    self.error = nil
                case let .failure(e):
                    if !(e is CancellationError), !self.loaded { self.error = SessionModel.plainMessage(e) }
                }
            }
        } else {
            session.call({ try $0.unreadNotificationCount() }) { [weak self] result in
                guard let self, gen == self.generation, case let .success(n) = result else { return }
                self.unread = Int(n)
            }
        }
    }

    func loadMore(_ session: SessionModel) {
        guard let before = nextBefore, !loadingMore, !session.preview else { return }
        loadingMore = true
        let gen = generation
        session.call({ try $0.notifications(limit: Self.pageSize, before: before) }) { [weak self] result in
            guard let self, gen == self.generation else { return }
            self.loadingMore = false
            if case let .success(page) = result {
                let have = Set(self.items.map(\.id))
                self.items += page.items.filter { !have.contains($0.id) }
                self.nextBefore = page.nextBefore
                self.unread = Int(page.unread)
            }
        }
    }

    private static func now() -> String { ISO8601DateFormatter().string(from: Date()) }

    /// The bell's count from elsewhere (the mention catch-up carries it).
    func noteUnread(_ n: Int) { unread = n }

    /// Mark one read; also one not in the list (the mention notice's Open, before the inbox was loaded).
    func markRead(_ id: String, _ session: SessionModel) {
        if let i = items.firstIndex(where: { $0.id == id }) {
            guard !items[i].isRead else { return }
            items[i].isRead = true
            items[i].readAt = Self.now()
        }
        unread = max(0, unread - 1)
        guard !session.preview else { return }
        session.call({ try $0.markNotificationRead(id: id) }) { result in
            // Not saved (offline, or refused): show it unread again rather than have it come back unread later.
            guard case let .failure(e) = result, !(e is CancellationError),
                  let j = self.items.firstIndex(where: { $0.id == id }), self.items[j].isRead else { return }
            self.items[j].isRead = false
            self.items[j].readAt = nil
            self.unread += 1
        }
    }

    func markAll(_ session: SessionModel) {
        let ts = Self.now()
        let before = (items, unread)
        items = items.map { n in
            var m = n
            if !m.isRead { m.isRead = true; m.readAt = ts }
            return m
        }
        unread = 0
        guard !session.preview else { return }
        session.call({ try $0.markAllNotificationsRead() }) { result in
            // Not saved: put the unread ones back (those still listed).
            guard case let .failure(e) = result, !(e is CancellationError) else { return }
            let wasUnread = Set(before.0.filter { !$0.isRead }.map(\.id))
            for j in self.items.indices where wasUnread.contains(self.items[j].id) {
                self.items[j].isRead = false
                self.items[j].readAt = nil
            }
            self.unread = self.items.filter { !$0.isRead }.count
            _ = before.1
        }
    }

    /// Dismiss one: it leaves the inbox here and, once the server has it, on every device.
    func dismiss(_ id: String, _ session: SessionModel) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        if !items[i].isRead { unread = max(0, unread - 1) }
        items.remove(at: i)
        guard !session.preview else { return }
        session.call({ try $0.dismissNotification(id: id) }) { _ in }
    }

    /// "Clear read": dismiss every read one; the unread stay.
    func clearRead(_ session: SessionModel) {
        items.removeAll { $0.isRead }
        guard !session.preview else { return }
        session.call({ try $0.clearReadNotifications() }) { _ in }
    }

    /// Open what a notification is about (its task, else its page), and mark it read.
    func open(_ n: AppNotification, _ session: SessionModel, _ shell: Shell) {
        markRead(n.id, session)
        shell.menu = nil
        if session.preview { return }
        if let id = AccessRequestRules.requestId(n) {
            shell.sheet = .accessRequest(id)
        } else if let id = n.taskId {
            session.pendingLink = DeepLink(workspaceId: n.workspaceId, target: .task(id))
        } else if let id = n.pageId {
            session.pendingLink = DeepLink(workspaceId: n.workspaceId, target: .page(id))
        } else if let link = n.link, let url = URL(string: SessionModel.production + link), let parsed = DeepLink.parse(url) {
            session.pendingLink = parsed
        }
    }

    /// BDD mode: the sample data's notifications.
    func seed(_ list: [AppNotification]) {
        items = list
        unread = list.filter { !$0.isRead }.count
        loaded = true
    }

    /// `-lookState inbox` (CI screenshots): a few notifications from the demo people.
    func seedLook() {
        func n(_ id: String, _ kind: String, _ actor: String?, _ title: String, _ body: String, _ minutes: Double, read: Bool = false) -> AppNotification {
            AppNotification(id: id, kind: kind, workspaceId: "demo-team", actorId: actor, title: title, body: body, link: nil, pageId: nil,
                            taskId: nil, createdAt: LookData.iso(minutesAgo: minutes), readAt: read ? LookData.iso(minutesAgo: minutes - 1) : nil,
                            isRead: read)
        }
        items = [
            n("n1", "mention", "ana", "Ana Silva mentioned you in “Weekly sync”", "@Demo can you take the launch checklist?", 6),
            n("n2", "assigned", "ben", "Ben Okafor assigned you “Review the launch checklist”", "", 42),
            n("n3", "comment", "ana", "Ana Silva commented on “Canvas”", "Looks good, moving the table up.", 3 * 60),
            n("n4", "shared", "chen", "Chen Wei shared “Q4 roadmap” with you", "", 26 * 60, read: true),
            n("n5", "reminder", nil, "Reminder: Send the meeting notes to the team", "Due today", 2 * 24 * 60, read: true),
        ]
        unread = 3
        loaded = true
    }
}

/// The bell with its unread badge (the web's `.bell-btn` and `.bell-badge`): a red pill at the top right, ringed in the
/// background it sits on.
struct BellButton: View {
    let size: CGFloat
    let box: CGFloat
    let color: Color
    let ring: Color
    let anchorId: String
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let unread = shell.inbox.unread
        Button {
            if shell.menu == .inbox {
                shell.menu = nil
            } else {
                CatchUpModel.markMentionsSeen(session)
                shell.menu = .inbox
            }
        } label: {
            Icon("bell", size, color).frame(width: box, height: box)
                .overlay(alignment: .topTrailing) {
                    if unread > 0 {
                        Text(unread > 99 ? "99+" : "\(unread)").font(.web(10, 600)).foregroundStyle(Color.white)
                            .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                            .background(Capsule().fill(Color(red: 0.937, green: 0.267, blue: 0.267)))
                            .overlay(Capsule().stroke(ring, lineWidth: 2))
                            .offset(x: 2, y: 4)
                    }
                }
        }
        .buttonStyle(PressStyle(radius: 9, pressed: p.bgPressed.color))
        .accessibilityLabel(unread > 0 ? "Notifications, \(unread) unread" : "Notifications")
        .accessibilityIdentifier(anchorId)
        .accessibilityValue("unread=\(unread)")
        .help(L10n.railNotifications)
        .anchor(anchorId, shell)
    }
}

/// The inbox popover (a bottom sheet on the phone): title, "Mark all read" and "Clear read", the list, an empty note. A row is
/// dismissed by swiping it left (touch), its x (Mac, on hover) or its context menu (long-press or right-click).
struct InboxCard: View {
    let palette: Palette
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        let p = palette
        let inbox = shell.inbox
        let catchUp = shell.catchUp
        // The Catch up tab only when the server has it and it is on (else the panel is as before).
        let tabs = catchUp.on || (session.preview && CatchUpModel.lookState)
        let onCatchUp = tabs && catchUp.tab == .catchUp
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text("Notifications").font(.web(phone ? 15 : 14, 600)).foregroundStyle(p.text.color)
                Spacer(minLength: 0)
                if onCatchUp ? catchUp.listed > 0 : inbox.unread > 0 {
                    Button { if onCatchUp { catchUp.markRead("all", session) } else { inbox.markAll(session) } } label: {
                        HStack(spacing: 4) {
                            Icon("check-check", 14, p.text2.color)
                            Text(L10n.inboxMarkAllRead).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                        }
                        .padding(.horizontal, 8).frame(height: phone ? 36 : 28)
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .accessibilityIdentifier("inbox-mark-all")
                }
                if !onCatchUp, inbox.items.contains(where: \.isRead) {
                    Button { inbox.clearRead(session) } label: {
                        Text(L10n.inboxClearRead).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                            .padding(.horizontal, 8).frame(height: phone ? 36 : 28)
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .accessibilityIdentifier("inbox-clear-read")
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 10)
            Rectangle().fill(p.border.color).frame(height: 1)
            if tabs { InboxTabs(palette: p) }
            if onCatchUp {
                CatchUpList(palette: p, listHeight: listHeight).padding(4)
            } else {
                content(inbox, p).padding(4)
            }
        }
        .frame(width: width, alignment: .leading)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .shadowLg(p)
        .onAppear {
            inbox.refresh(session, list: true)
            if !session.preview { catchUp.refreshCount(session) }
            MentionNotice.markSeen(session)
        }
        .onDisappear { if !session.preview { catchUp.closed() } }
    }

    @ViewBuilder private func content(_ inbox: InboxModel, _ p: Palette) -> some View {
        if !inbox.loaded {
            Text(inbox.error ?? "Loading…").font(.web(12.5)).foregroundStyle((inbox.error == nil ? p.textMuted : p.danger).color)
                .padding(.horizontal, 12).padding(.vertical, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else if inbox.visible.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Text("You’re all caught up. Mentions, replies and shares show up here.").font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 12).padding(.vertical, 16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if inbox.readCount > 0 { showReadButton(inbox, p) }
            }
        } else {
            let shown = inbox.visible
            ListBox(count: shown.count + (inbox.nextBefore == nil ? 0 : 2) + (inbox.readCount > 0 ? 1 : 0), height: listHeight) {
                ForEach(shown, id: \.id) { n in row(n, inbox, p) }
                if inbox.readCount > 0 { showReadButton(inbox, p) }
                if inbox.nextBefore != nil {
                    Button { inbox.loadMore(session) } label: {
                        Text(inbox.loadingMore ? "Loading…" : "Load more").font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                            .frame(maxWidth: .infinity).frame(height: 36).contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle(radius: 8, pressed: p.bgHover.color))
                    .disabled(inbox.loadingMore)
                }
            }
        }
    }

    private func person(_ id: String?) -> (name: String, color: String)? {
        guard let id else { return nil }
        if let m = session.members.first(where: { $0.id == id }) { return (m.name, m.color) }
        return session.preview ? LookData.people[id] : nil
    }

    /// "Show read (2)" / "Hide read": read notifications are hidden so marking them read clears the list.
    private func showReadButton(_ inbox: InboxModel, _ p: Palette) -> some View {
        Button { inbox.showRead.toggle() } label: {
            Text(inbox.showRead ? L10n.inboxHideRead : L10n.inboxShowRead(count: inbox.readCount)).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                .padding(.horizontal, 8).frame(height: phone ? 36 : 30).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
        .padding(.horizontal, 4)
        .accessibilityIdentifier("inbox-show-read")
    }

    private func row(_ n: AppNotification, _ inbox: InboxModel, _ p: Palette) -> some View {
        InboxRowView(n: n, inbox: inbox, palette: p, person: person(n.actorId))
    }
}

/// A For you row: avatar or kind icon, title, body, "6 minutes ago", the unread dot. An unread row clears (is marked
/// read) with a swipe left on touch, or its × (shown on hover; always, a little faded, on touch), like Catch up's rows.
struct InboxRowView: View {
    let n: AppNotification
    let inbox: InboxModel
    let palette: Palette
    let person: (name: String, color: String)?
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var hover = false

    private static let icons = ["mention": "at-sign", "comment": "message-square", "shared": "share-2", "invite": "user-plus",
                                "assigned": "user-plus", "reminder": "alarm-clock", "access_request": "key-round"]

    var body: some View {
        let p = palette
        let unread = !n.isRead
        // Touch: swipe right marks read, swipe left dismisses. Pointer: × marks read, the trash button dismisses.
        SwipeRow(
            right: unread ? .init(label: L10n.inboxMarkRead, icon: "check", success: true, run: { inbox.markRead(n.id, session) }) : nil,
            left: .init(label: L10n.inboxDismiss, icon: "trash", destructive: true, run: { inbox.dismiss(n.id, session) })
        ) {
            button(p)
                .overlay(alignment: .topTrailing) {
                    HStack(spacing: 0) {
                        if unread {
                            CatchUpXButton(palette: p, icon: "x", label: L10n.inboxMarkRead, shown: hover) { inbox.markRead(n.id, session) }
                        }
                        CatchUpXButton(palette: p, icon: "trash", label: L10n.inboxDismiss, shown: hover) { inbox.dismiss(n.id, session) }
                            .accessibilityIdentifier("inbox-dismiss-\(n.id)")
                    }
                    .padding(4)
                }
                // After the overlay, as Catch up's rows: the pointer over the two buttons is still over the row. Before it,
                // the buttons hid again as the pointer reached them (BDD run 51788947488, "Dismiss one notification").
                .onHover { hover = $0 }
        }
        .accessibilityAction(named: L10n.inboxMarkRead) { if unread { inbox.markRead(n.id, session) } }
        .accessibilityAction(named: L10n.inboxDismiss) { inbox.dismiss(n.id, session) }
    }

    private func button(_ p: Palette) -> some View {
        Button { inbox.open(n, session, shell) } label: {
            HStack(alignment: .top, spacing: 10) {
                if let who = person {
                    AvatarView(name: who.name, color: PlatformColor(css: who.color), size: 28)
                } else {
                    Circle().fill(p.bgSubtle.color).frame(width: 28, height: 28)
                        .overlay(Icon(Self.icons[n.kind] ?? "bell", 15, p.text2.color))
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(n.title).font(.web(13, n.isRead ? 400 : 600)).foregroundStyle(p.text.color)
                        .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    if !n.body.isEmpty {
                        Text(n.body).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
                    }
                    Text(InboxCard.ago(n.createdAt)).font(.web(12)).foregroundStyle(p.textMuted.color)
                }
                Spacer(minLength: 0)
                if !n.isRead {
                    Circle().fill(p.accent.color).frame(width: 8, height: 8).padding(.top, 6)
                        .accessibilityLabel("unread")
                }
            }
            .padding(8).padding(.trailing, n.isRead ? 32 : 60)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(radius: 8, pressed: p.bgHover.color))
        .contextMenu {
            if !n.isRead {
                Button(L10n.inboxMarkRead) { inbox.markRead(n.id, session) }
            }
            Button(L10n.inboxDismiss) { inbox.dismiss(n.id, session) }
        }
    }
}

extension InboxCard {
    /// "6 minutes ago" (the web's `formatDistanceToNow(…, { addSuffix: true })`).
    static func ago(_ iso: String) -> String {
        guard let d = Due.instant(iso) else { return "" }
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f.localizedString(for: d, relativeTo: Date())
    }
}
