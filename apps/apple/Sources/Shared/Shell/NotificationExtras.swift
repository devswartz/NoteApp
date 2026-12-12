import NotiveloCore
import SwiftUI

// Settings > Notifications, the rest of the web's panel (notifications/NotificationSettingsPanel.tsx): quiet hours per
// workspace, the private calendar feed link, and "Send a test notification", on core's `quietHours`, `calendarFeed...`
// and `sendTestNotification`.

/// A small outlined button (the web's `.btn.btn-secondary.btn-sm`).
private struct ExtrasButton: View {
    let title: String
    var icon: String?
    var enabled = true
    let action: () -> Void
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        Button(action: action) {
            HStack(spacing: 6) {
                if let icon { Icon(icon, 14, p.text.color) }
                Text(title).font(.web(13, 500)).foregroundStyle(p.text.color)
            }
            .padding(.horizontal, 10).frame(height: 30)
            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.5)
    }
}

/// One row per workspace: a switch, and the start and end times while it is on.
struct QuietHoursRows: View {
    @Environment(SessionModel.self) private var session
    @Binding var message: String?
    @State private var list: [QuietHours]?
    let theme = Theme.shared

    var body: some View {
        Group {
            if let list {
                ForEach(session.workspaces, id: \.id) { w in
                    row(w, list.first { $0.workspaceId == w.id })
                }
            }
        }
        .onAppear(perform: load)
    }

    private func row(_ w: Workspace, _ q: QuietHours?) -> some View {
        SettingsRow(title: "Quiet hours" + (session.workspaces.count > 1 ? " \u{00B7} \(w.name)" : ""),
                    detail: "Reminders for this workspace wait until quiet hours end") {
            HStack(spacing: 8) {
                if let q {
                    TimeMenu(value: q.start, label: "Quiet hours start for \(w.name)") { set(w.id, $0, q.end) }
                    Text("to").font(.web(13)).foregroundStyle(theme.chrome.textMuted.color)
                    TimeMenu(value: q.end, label: "Quiet hours end for \(w.name)") { set(w.id, q.start, $0) }
                }
                Toggle("Quiet hours for \(w.name)", isOn: Binding(get: { q != nil }, set: { on in
                    if on { set(w.id, "22:00", "07:00") } else { clear(w.id) }
                }))
                .labelsHidden().tint(theme.chrome.accentSolid.color)
            }
        }
    }

    private func load() {
        if session.preview { list = []; return }
        session.call({ try $0.quietHours() }) { result in
            switch result {
            case let .success(l): list = l
            case let .failure(e): message = SettingsMessage.text(e)
            }
        }
    }

    private func set(_ workspace: String, _ start: String, _ end: String) {
        message = nil
        session.call({ try $0.setQuietHours(workspaceId: workspace, start: start, end: end) }) { result in
            switch result {
            case let .success(q): list = (list ?? []).filter { $0.workspaceId != workspace } + [q]
            case let .failure(e): message = SettingsMessage.text(e)
            }
        }
    }

    private func clear(_ workspace: String) {
        message = nil
        session.call({ try $0.clearQuietHours(workspaceId: workspace) }) { result in
            switch result {
            case .success: list = (list ?? []).filter { $0.workspaceId != workspace }
            case let .failure(e): message = SettingsMessage.text(e)
            }
        }
    }
}

/// The private .ics link of dated tasks. The server keeps only a hash, so the link shows once, when it is made.
struct CalendarFeedRow: View {
    @Environment(SessionModel.self) private var session
    @Environment(\.openURL) private var openURL
    @Binding var message: String?
    @State private var enabled: Bool?
    @State private var url: String?
    @State private var copied = false
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        Group {
            if let enabled {
                VStack(alignment: .leading, spacing: 10) {
                    SettingsRow(title: "Calendar feed", detail: detail(enabled)) {
                        HStack(spacing: 8) {
                            if enabled { ExtrasButton(title: "Turn off") { disable() } }
                            ExtrasButton(title: enabled ? "Reset link" : "Create link") { create() }
                        }
                    }
                    if let url {
                        HStack(spacing: 8) {
                            Text(url).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text2.color)
                                .lineLimit(2).truncationMode(.middle)
                            Spacer(minLength: 0)
                            ExtrasButton(title: copied ? "Copied" : "Copy", icon: copied ? "check" : "copy") {
                                copyToClipboard(url)
                                copied = true
                            }
                            ExtrasButton(title: "Subscribe") { subscribe(url) }
                        }
                        .padding(8)
                        .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    }
                }
            }
        }
        .onAppear(perform: load)
    }

    private func detail(_ on: Bool) -> String {
        if url != nil {
            return "Copy this private link into Apple or Google Calendar (\u{201C}subscribe by URL\u{201D}). It is shown only now; anyone with it can see your dated tasks."
        }
        return on ? "On. Reset the link to see it again (the old one stops working)."
                  : "Subscribe to your tasks with due dates from any calendar app"
    }

    private func load() {
        if session.preview { enabled = false; return }
        session.call({ try $0.calendarFeedEnabled() }) { result in
            if case let .success(on) = result { enabled = on }
        }
    }

    private func create() {
        message = nil
        if session.preview { return }
        session.call({ try $0.resetCalendarFeed() }) { result in
            switch result {
            case let .success(u): enabled = true; url = u; copied = false
            case let .failure(e): message = SettingsMessage.text(e)
            }
        }
    }

    private func disable() {
        message = nil
        if session.preview { return }
        session.call({ try $0.disableCalendarFeed() }) { result in
            switch result {
            case .success: enabled = false; url = nil
            case let .failure(e): message = SettingsMessage.text(e)
            }
        }
    }

    /// The web opens the link with `webcal:` in place of `https:`, which the calendar app takes.
    private func subscribe(_ link: String) {
        let webcal = link.replacingOccurrences(of: "^https?:", with: "webcal:", options: .regularExpression)
        if let u = URL(string: webcal) { openURL(u) }
    }
}

/// "Send a test notification", with the web's two answers.
struct TestNotificationRow: View {
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @State private var busy = false

    var body: some View {
        HStack {
            ExtrasButton(title: busy ? "Sending\u{2026}" : "Send a test notification", icon: "send", enabled: !busy) { send() }
            Spacer(minLength: 0)
        }
    }

    private func send() {
        if session.preview { shell.notYet("Sending a test notification"); return }
        busy = true
        session.call({ try $0.sendTestNotification() }) { result in
            busy = false
            switch result {
            case let .success(r):
                shell.say(r.sent > 0 ? "Test sent to \(r.sent) destination\(r.sent == 1 ? "" : "s")"
                                     : "Nothing to send to \u{2014} enable push or email first")
            case let .failure(e): if let m = SettingsMessage.text(e) { shell.say(m) }
            }
        }
    }
}
