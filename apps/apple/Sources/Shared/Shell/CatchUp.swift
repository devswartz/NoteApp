import NotiveloCore
import Observation
import SwiftUI

/// Catch up (docs/design/catch-up-plan.md §3 and §4.2, the web's src/components/sharing/catchup.ts): what others changed in
/// the notebooks you share, behind the bell's second tab; the follow levels; the one return toast; the seen rule.
///
/// Devon's rules: never in the bell or app icon badge (the tab has a quiet grey count only), turned off or on a server without
/// Catch up (`supported` / `enabled` false) the tab, the toast and the settings rows are hidden, so the app looks as before.
@Observable
final class CatchUpModel {
    enum Tab { case forYou, catchUp }

    /// The bell panel's tab.
    var tab: Tab = .forYou
    /// The last count (nil: not asked yet). Its `supported`/`enabled` decide whether Catch up shows at all.
    private(set) var count: CatchUpTabCount?
    private(set) var feed: CatchUpFeed?
    private(set) var loading = false
    private(set) var loadingMore = false
    private(set) var error: String?
    /// "Catch up on this notebook": the notebook the list is filtered to.
    private(set) var scope: String?
    /// The notebook's name while filtered (from the tree; the list may be empty).
    private(set) var scopeName: String?
    /// Expanded edits lines ("edited 4 paragraphs: “…”"), by page id.
    private(set) var edits: [String: String] = [:]
    /// Follow levels by notebook (or shared page) id; nil until asked, or on a server without Catch up.
    private(set) var follow: [String: FollowLevel]?
    /// The notebook whose menu shows the Follow sub-view.
    var followOpen: String?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var lastReturnCheck: Date?

    /// Catch up is there and turned on.
    var on: Bool { count?.supported == true && count?.enabled == true }
    /// Pages in the loaded list.
    var listed: Int { feed?.groups.reduce(0) { $0 + $1.pages.count } ?? 0 }

    func reset() {
        generation += 1
        tab = .forYou
        count = nil
        feed = nil
        loading = false
        loadingMore = false
        error = nil
        scope = nil
        scopeName = nil
        edits = [:]
        follow = nil
        followOpen = nil
        lastReturnCheck = nil
    }

    // MARK: Count and list

    /// The tab's count (on focus, every 5 minutes, when the panel opens). Hides the tab when Catch up is off.
    func refreshCount(_ session: SessionModel) {
        guard !session.preview else { return }
        let gen = generation
        session.call({ try $0.catchUpCount() }) { [weak self] result in
            guard let self, gen == self.generation, case let .success(c) = result else { return }
            self.count = c
            if !self.on {
                if self.tab == .catchUp { self.tab = .forYou }
                self.feed = nil
            } else if self.follow == nil {
                self.loadFollow(session)
            }
        }
    }

    /// The panel closed: it opens on For you next time, unfiltered.
    func closed() {
        tab = .forYou
        if scope != nil { feed = nil }
        scope = nil
        scopeName = nil
    }

    func showTab(_ t: Tab, _ session: SessionModel) {
        tab = t
        if t == .catchUp { load(session, scope: scope) }
    }

    /// The first page of the list (`scope`: one notebook, or nil for all).
    func load(_ session: SessionModel, scope: String?, name: String? = nil) {
        if scope != self.scope { feed = nil; edits = [:] }
        self.scope = scope
        scopeName = scope == nil ? nil : (name ?? scopeName)
        guard !session.preview else { return }
        loading = true
        let gen = generation
        session.call({ try $0.catchUpFeed(cursor: nil, scope: scope) }) { [weak self] result in
            guard let self, gen == self.generation, scope == self.scope else { return }
            self.loading = false
            switch result {
            case let .success(f):
                self.error = nil
                if !f.supported || !f.enabled {
                    self.count = CatchUpTabCount(supported: f.supported, enabled: false, toast: false, pages: 0, changes: 0, notebooks: 0)
                    self.feed = nil
                    self.tab = .forYou
                } else {
                    self.feed = f
                }
            case let .failure(e):
                if !(e is CancellationError), self.feed == nil { self.error = SessionModel.plainMessage(e) }
            }
        }
    }

    /// "+N more pages".
    func loadMore(_ session: SessionModel) {
        guard let cursor = feed?.nextCursor, !loadingMore, !session.preview else { return }
        loadingMore = true
        let gen = generation
        let scope = self.scope
        session.call({ try $0.catchUpFeed(cursor: cursor, scope: scope) }) { [weak self] result in
            guard let self, gen == self.generation, scope == self.scope else { return }
            self.loadingMore = false
            guard case let .success(more) = result, var f = self.feed else { return }
            var groups = f.groups
            for g in more.groups {
                if let last = groups.indices.last, groups[last].notebookId == g.notebookId {
                    let have = Set(groups[last].pages.map(\.pageId))
                    groups[last].pages += g.pages.filter { !have.contains($0.pageId) }
                } else {
                    groups.append(g)
                }
            }
            f.groups = groups
            f.nextCursor = more.nextCursor
            self.feed = f
        }
    }

    /// Mark read: "all", a notebook id or a page id. Up to the list's `generated_at`, so what came after stays.
    func markRead(_ scope: String, _ session: SessionModel) {
        guard var f = feed else { return }
        let before = listed
        if scope == "all" {
            f.groups = []
        } else {
            f.groups.removeAll { $0.notebookId == scope }
            for i in f.groups.indices { f.groups[i].pages.removeAll { $0.pageId == scope } }
            f.groups.removeAll { $0.pages.isEmpty }
        }
        let gone = before - f.groups.reduce(0) { $0 + $1.pages.count }
        f.totalPages = UInt32(max(0, Int(f.totalPages) - gone))
        if f.groups.isEmpty { f.nextCursor = nil }
        feed = f
        lowerCount(by: gone)
        guard !session.preview else { return }
        let upTo = f.generatedAt
        session.call({ try $0.catchUpMarkRead(scope: scope, upTo: upTo) }) { [weak self] _ in self?.refreshCount(session) }
    }

    private func lowerCount(by n: Int) {
        guard n > 0, var c = count else { return }
        c.pages = UInt32(max(0, Int(c.pages) - n))
        count = c
    }

    /// The row's summary line, expanded with what the edits were (online only).
    func expandEdits(_ pageId: String, _ session: SessionModel) {
        guard edits[pageId] == nil else { edits[pageId] = nil; return }
        if session.preview { edits[pageId] = "edited 4 paragraphs: “Budget moved to Q2, pending sign-off…”"; return }
        session.call({ try $0.catchUpPageEdits(pageId: pageId) }) { [weak self] result in
            if case let .success(e) = result { self?.edits[pageId] = e.text }
        }
    }

    /// Open a row's page (the app's own page navigation) and close the panel.
    func open(_ row: CatchUpPageRow, in group: CatchUpGroup, _ session: SessionModel, _ shell: Shell) {
        shell.menu = nil
        if session.preview { return }
        session.pendingLink = DeepLink(workspaceId: group.workspaceId, target: .page(row.pageId))
    }

    /// The seen rule: the page was open and in front for 3 s. Only when Catch up is known to be there and on, so a server
    /// without it isn't asked. Fire and forget.
    func pageSeen(_ pageId: String, _ session: SessionModel) {
        guard on, !session.preview, !pageId.hasPrefix("corpus:") else { return }
        if var f = feed {
            let before = listed
            for i in f.groups.indices { f.groups[i].pages.removeAll { $0.pageId == pageId } }
            f.groups.removeAll { $0.pages.isEmpty }
            feed = f
            lowerCount(by: before - listed)
        }
        session.call({ $0.catchUpPageSeen(pageId: pageId) }) { _ in }
    }

    // MARK: The panel from elsewhere

    /// Open the bell panel on a tab (the toast, "Catch up on this notebook").
    func openPanel(_ t: Tab, scope: String? = nil, name: String? = nil, _ shell: Shell, _ session: SessionModel) {
        Self.markMentionsSeen(session)
        let target: Tab = t == .catchUp && !on && !session.preview ? .forYou : t
        tab = target
        if target == .catchUp { load(session, scope: scope, name: name) } else if scope == nil { self.scope = nil }
        shell.menu = .inbox
    }

    // MARK: Follow levels

    func loadFollow(_ session: SessionModel) {
        guard !session.preview else { return }
        let gen = generation
        session.call({ try $0.followLevels() }) { [weak self] result in
            guard let self, gen == self.generation, case let .success(l) = result else { return }
            self.follow = l.supported ? Dictionary(l.items.map { ($0.id, $0.level) }, uniquingKeysWith: { a, _ in a }) : nil
        }
    }

    /// The level for the Follow menu; nil hides it (a server without Catch up, or a notebook only you see).
    func level(_ id: String) -> FollowLevel? { follow?[id] }

    func setLevel(_ id: String, _ level: FollowLevel, _ session: SessionModel, _ shell: Shell) {
        let old = follow?[id]
        follow?[id] = level
        guard !session.preview else { return }
        session.call({ try $0.setFollowLevel(id: id, level: level) }) { [weak self] result in
            guard let self else { return }
            switch result {
            case let .success(e): self.follow?[e.id] = e.level
            case let .failure(e):
                self.follow?[id] = old
                if !(e is CancellationError) { shell.say(SessionModel.plainMessage(e)) }
            }
        }
    }

    // MARK: The return toast

    private static func activeKey(_ user: String) -> String { "noteapp.lastActive.\(user)" }
    private static func mentionsKey(_ user: String) -> String { "noteapp.mentionsSeen.\(user)" }

    /// When this device was last in front (to tell how long it was away).
    static func stamp(_ session: SessionModel) {
        guard !session.preview, let user = session.user?.id else { return }
        UserDefaults.standard.set(Date(), forKey: activeKey(user))
    }

    /// Opening the bell counts as seeing the mentions: the toast won't repeat them on this device.
    static func markMentionsSeen(_ session: SessionModel) {
        guard !session.preview, let user = session.user?.id else { return }
        UserDefaults.standard.set(ISO8601DateFormatter().string(from: Date()), forKey: mentionsKey(user))
    }

    /// On launch and on every return to the front: at most one toast, "2 mentions · 14 changes in 3 notebooks".
    func checkReturn(_ session: SessionModel, _ shell: Shell) {
        guard !session.preview, session.phase == .signedIn, let user = session.user?.id else { return }
        let now = Date()
        if let last = lastReturnCheck, now.timeIntervalSince(last) < 30 { return }
        lastReturnCheck = now
        let defaults = UserDefaults.standard
        let away = (defaults.object(forKey: Self.activeKey(user)) as? Date).map { max(0, now.timeIntervalSince($0)) } ?? 0
        defaults.set(now, forKey: Self.activeKey(user))
        let seen = defaults.string(forKey: Self.mentionsKey(user))
            ?? ISO8601DateFormatter().string(from: now.addingTimeInterval(-24 * 3600))
        let gen = generation
        session.call({ try $0.catchUpReturnSummary(awaySecs: UInt64(away), mentionsSeenAfter: seen) }) { [weak self] result in
            guard let self, gen == self.generation, case let .success(summary?) = result else { return }
            if let m = summary.mention { defaults.set(m.createdAt, forKey: Self.mentionsKey(user)) }
            self.showToast(summary, session, shell)
        }
        refreshCount(session)
    }

    func showToast(_ s: ReturnSummary, _ session: SessionModel, _ shell: Shell) {
        let open: () -> Void = { [weak self, weak shell] in
            guard let self, let shell else { return }
            // Only mentions: as today's notice, open the mention itself.
            if s.changes == 0, let m = s.mention {
                if m.count == 1, !session.preview {
                    let id = m.notificationId
                    session.call({ try $0.markNotificationRead(id: id) }) { [weak shell] _ in
                        if let shell { shell.inbox.refresh(session, list: shell.menu == .inbox) }
                    }
                }
                if let link = m.link, let url = URL(string: SessionModel.production + link), let parsed = DeepLink.parse(url) {
                    session.pendingLink = parsed
                    return
                }
            }
            self.openPanel(s.openTab == .catchUp ? .catchUp : .forYou, shell, session)
        }
        let never: (label: String, run: () -> Void)? = s.changes > 0 ? (label: "Don’t show again", run: {
            guard !session.preview else { return }
            let change = CatchUpSettingsChange(catchUp: nil, toast: false, pushMentions: nil, pushFollowed: nil)
            session.call({ try $0.updateCatchUpSettings(change: change) }) { _ in }
        }) : nil
        shell.notice(s.text, action: (label: "Open", run: open), secondary: never)
    }

    // MARK: Look states (CI screenshots, no network)

    /// `catchup`, `catchup-empty`, `catchup-follow`, `catchup-toast`, `catchup-settings`.
    static var lookState: Bool { LookData.state?.hasPrefix("catchup") == true }

    func seedLook(_ shell: Shell, _ session: SessionModel) {
        let state = LookData.state ?? ""
        count = CatchUpTabCount(supported: true, enabled: true, toast: true, pages: state == "catchup-empty" ? 0 : 5, changes: 14, notebooks: 2)
        follow = ["look": .catchUp, "nb-roadmap": .all, "nb-design": .muted]
        feed = state == "catchup-empty" ? LookData.catchUpEmpty : LookData.catchUpFeed
        switch state {
        case "catchup", "catchup-empty":
            tab = .catchUp
        case "catchup-follow":
            followOpen = "look"
        case "catchup-toast":
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self, weak shell] in
                guard let self, let shell else { return }
                self.showToast(LookData.returnSummary, session, shell)
            }
        default: break
        }
    }
}

/// Keeps Catch up going in the shell: the count on launch, on return and every 5 minutes, the return toast, the 3-second seen
/// rule for the open page, the follow levels when a notebook menu opens.
struct CatchUpDriver: ViewModifier {
    let shell: Shell
    let session: SessionModel
    @Environment(\.scenePhase) private var scenePhase

    /// The page in front, or "" (the seen timer restarts whenever this changes).
    private var seenKey: String {
        if case let .page(id) = shell.route, scenePhase == .active { return id }
        return ""
    }

    func body(content: Content) -> some View {
        content
            .onAppear {
                if session.preview {
                    if CatchUpModel.lookState { shell.catchUp.seedLook(shell, session) }
                } else {
                    shell.catchUp.checkReturn(session, shell)
                }
            }
            .onChange(of: scenePhase) { _, phase in
                guard !session.preview else { return }
                if phase == .active {
                    shell.catchUp.checkReturn(session, shell)
                } else {
                    CatchUpModel.stamp(session)
                }
            }
            .onReceive(Timer.publish(every: 300, on: .main, in: .common).autoconnect()) { _ in
                guard scenePhase == .active, !session.preview else { return }
                CatchUpModel.stamp(session)
                if shell.catchUp.count?.supported == true { shell.catchUp.refreshCount(session) }
            }
            .onChange(of: shell.menu) { _, menu in
                if menu != .notebookOptions { shell.catchUp.followOpen = nil }
                if menu == .notebookOptions, shell.catchUp.count?.supported != false { shell.catchUp.loadFollow(session) }
            }
            .onChange(of: session.user?.id) { _, _ in
                shell.catchUp.reset()
                shell.catchUp.checkReturn(session, shell)
            }
            .task(id: seenKey) {
                let id = seenKey
                guard !id.isEmpty else { return }
                try? await _Concurrency.Task.sleep(nanoseconds: 3_000_000_000)
                guard !_Concurrency.Task.isCancelled, seenKey == id else { return }
                shell.catchUp.pageSeen(id, session)
            }
    }
}
