import NotiveloCore
import SwiftUI

extension FollowLevel {
    var title: String {
        switch self {
        case .all: return "All activity"
        case .catchUp: return "Catch-up only"
        case .muted: return "Muted"
        }
    }

    var note: String {
        switch self {
        case .all: return "Catch up, plus a notification when someone edits"
        case .catchUp: return "Changes collect quietly in Catch up"
        case .muted: return "Nothing from this notebook, except things for you"
        }
    }

    var icon: String {
        switch self {
        case .all: return "bell-ring"
        case .catchUp: return "bell-dot"
        case .muted: return "bell-off"
        }
    }

    static let order: [FollowLevel] = [.all, .catchUp, .muted]
}

/// The notebook menu's "Follow ▸" row (the web's FollowMenuEntry): only for a notebook you share with someone, on a server
/// with Catch up (`follow_level` non-nil). Opens the Follow sub-view in the same card.
struct FollowMenuRow: View {
    let palette: Palette
    let notebookId: String
    @Environment(Shell.self) private var shell

    var body: some View {
        if shell.catchUp.level(notebookId) != nil {
            MenuItem(palette: palette, title: L10n.catchUpFollow, icon: "rss", trailingChevron: true) { shell.catchUp.followOpen = notebookId }
        }
    }
}

/// The Follow sub-view (the web's FollowMenuItems): back, three radio items with their notes, then "Catch up on this notebook".
struct FollowMenuItems: View {
    let palette: Palette
    let notebook: Notebook
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let model = shell.catchUp
        let current = model.level(notebook.id) ?? .catchUp
        VStack(alignment: .leading, spacing: 0) {
            MenuItem(palette: p, title: L10n.catchUpFollow, icon: "chevron-left") { model.followOpen = nil }
            MenuSeparator(palette: p)
            ForEach(FollowLevel.order, id: \.self) { level in
                MenuItem(palette: p, title: level.title, icon: level.icon, note: level.note, checked: current == level) {
                    model.setLevel(notebook.id, level, session, shell)
                    if !session.preview { shell.menu = nil }
                }
            }
            if model.on || session.preview {
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: L10n.catchUpOnThisNotebook, icon: "history") {
                    model.openPanel(.catchUp, scope: notebook.id, name: notebook.name, shell, session)
                }
            }
        }
    }
}

/// Settings → Notifications → Catch up (the web's CatchUpRows): only when the server has Catch up.
struct CatchUpSettingsCard: View {
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @State private var settings: CatchUpSettings?
    @State private var followed: [FollowEntry] = []
    @State private var message: String?
    let theme = Theme.shared

    var body: some View {
        Group {
            if let s = settings, s.supported {
                SettingsCard(title: L10n.catchUpTitle, detail: L10n.catchUpSettingsDetail) {
                    rows(s)
                }
                if let message { SettingsNote(text: message, error: true).padding(.bottom, 8) }
            }
        }
        .onAppear(perform: load)
    }

    private func rows(_ s: CatchUpSettings) -> some View {
        VStack(alignment: .leading, spacing: 20) {
            SettingsRow(title: L10n.catchUpTitle, detail: L10n.catchUpToggleDetail) {
                toggle("Catch up", s.catchUp) { save(CatchUpSettingsChange(catchUp: $0, toast: nil, pushMentions: nil, pushFollowed: nil)) }
            }
            SettingsRow(title: L10n.catchUpToast, detail: L10n.catchUpToastDetail) {
                toggle("Show a summary when I come back", s.catchUp && s.toast) {
                    save(CatchUpSettingsChange(catchUp: nil, toast: $0, pushMentions: nil, pushFollowed: nil))
                }
                .disabled(!s.catchUp)
            }
            SettingsRow(title: L10n.catchUpPushMentions, detail: L10n.catchUpPushMentionsDetail) {
                toggle("Notify me about @mentions", s.pushMentions) { save(CatchUpSettingsChange(catchUp: nil, toast: nil, pushMentions: $0, pushFollowed: nil)) }
            }
            SettingsRow(title: L10n.catchUpPushFollowed, detail: L10n.catchUpPushFollowedDetail) {
                toggle("Notify me for notebooks set to All activity", s.pushFollowed) {
                    save(CatchUpSettingsChange(catchUp: nil, toast: nil, pushMentions: nil, pushFollowed: $0))
                }
            }
            if s.catchUp, !followed.isEmpty { FollowedList(entries: followed) { id, level in setLevel(id, level) } }
        }
    }

    private func toggle(_ label: String, _ on: Bool, _ set: @escaping (Bool) -> Void) -> some View {
        Toggle(label, isOn: Binding(get: { on }, set: set)).labelsHidden().tint(theme.chrome.accentSolid.color)
    }

    private func load() {
        if session.preview {
            if LookData.state == "catchup-settings" {
                settings = LookData.catchUpSettings
                followed = LookData.followEntries
            }
            return
        }
        session.call({ try $0.catchUpSettings() }) { result in
            guard case let .success(s) = result else { return }
            settings = s
            if s.supported { loadFollowed() }
        }
    }

    private func loadFollowed() {
        session.call({ try $0.followLevels() }) { result in
            if case let .success(l) = result { followed = l.items.filter { !$0.isPage } }
        }
    }

    private func save(_ change: CatchUpSettingsChange) {
        message = nil
        if session.preview { return }
        session.call({ try $0.updateCatchUpSettings(change: change) }) { result in
            switch result {
            case let .success(s):
                settings = s
                // Shows or hides the bell's tab at once.
                shell.catchUp.refreshCount(session)
                if s.catchUp, followed.isEmpty { loadFollowed() }
            case let .failure(e):
                message = SettingsMessage.text(e)
            }
        }
    }

    private func setLevel(_ id: String, _ level: FollowLevel) {
        guard let i = followed.firstIndex(where: { $0.id == id }) else { return }
        followed[i].level = level
        shell.catchUp.setLevel(id, level, session, shell)
    }
}

/// "Followed notebooks": each shared notebook with its level as a select.
struct FollowedList: View {
    let entries: [FollowEntry]
    let pick: (String, FollowLevel) -> Void
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        VStack(alignment: .leading, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(L10n.catchUpFollowed).font(.web(14, 500)).foregroundStyle(p.text.color)
                Text(L10n.catchUpFollowedDetail).font(.web(13)).foregroundStyle(p.textMuted.color)
            }
            ForEach(entries, id: \.id) { e in
                HStack(spacing: 12) {
                    Text(e.name).font(.web(phone ? 15 : 14)).foregroundStyle(p.text.color).lineLimit(1)
                    Spacer(minLength: 0)
                    Menu {
                        ForEach(FollowLevel.order, id: \.self) { level in
                            Button { pick(e.id, level) } label: {
                                if level == e.level { Label(level.title, systemImage: "checkmark") } else { Text(level.title) }
                            }
                        }
                    } label: {
                        SettingsSelectLabel(value: e.level.title, width: 160)
                    }
                    #if os(macOS)
                    .menuStyle(.borderlessButton)
                    .menuIndicator(.hidden)
                    #endif
                    .fixedSize()
                    .accessibilityLabel(e.name)
                }
            }
        }
    }
}
