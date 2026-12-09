import NotiveloCore
import SwiftUI

/// The bell panel's tabs (the web's `Tabs` in `.inbox-tabs`): For you | Catch up, 36 high, 13 pt 500, muted until active, a
/// 2 pt accent line under the active one; Catch up has a quiet grey count (`.badge-neutral`), never red.
struct InboxTabs: View {
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        let p = palette
        let model = shell.catchUp
        let pages = Int(model.count?.pages ?? 0)
        HStack(spacing: 4) {
            tab("For you", nil, model.tab == .forYou, p) { model.showTab(.forYou, session) }
            tab("Catch up", pages > 0 ? pages : nil, model.tab == .catchUp, p) { model.showTab(.catchUp, session) }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 8)
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Notification lists")
    }

    private func tab(_ title: String, _ count: Int?, _ active: Bool, _ p: Palette, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).font(.web(13, 500)).foregroundStyle((active ? p.text : p.textMuted).color)
                if let count {
                    Text(count > 99 ? "99+" : "\(count)").font(.web(10.5, 600)).monospacedDigit().foregroundStyle(p.text2.color)
                        .padding(.horizontal, 6).frame(minWidth: 18, minHeight: 18)
                        .background(Capsule().fill(p.bgHover.color))
                }
            }
            .padding(.horizontal, 12).frame(height: phone ? 40 : 36)
            .overlay(alignment: .bottom) { Rectangle().fill(active ? p.accent.color : Color.clear).frame(height: 2) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? [.isSelected] : [])
        .accessibilityLabel(count.map { "\(title), \($0)" } ?? title)
    }
}

/// The Catch up tab's list (the web's CatchUpList.tsx): grouped by notebook (small caps header, "Mark notebook read"), then
/// page rows: title, "who · 2 hours ago", the counts line, the snippet; × marks a page read.
struct CatchUpList: View {
    let palette: Palette
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let model = shell.catchUp
        VStack(alignment: .leading, spacing: 0) {
            if model.feed?.offline == true {
                note("Catch up needs a connection", p).padding(.horizontal, 8).padding(.top, 8).padding(.bottom, 2)
            }
            if model.scope != nil { scopeBar(model, p) }
            if let feed = model.feed {
                if feed.groups.isEmpty {
                    empty("You’re all caught up.", p)
                } else {
                    groups(feed, model, p)
                }
            } else {
                empty(model.error ?? "Loading…", p, error: model.error != nil)
            }
        }
    }

    private func note(_ text: String, _ p: Palette) -> some View {
        Text(text).font(.web(12)).foregroundStyle(p.textMuted.color).frame(maxWidth: .infinity, alignment: .leading)
    }

    private func empty(_ text: String, _ p: Palette, error: Bool = false) -> some View {
        Text(text).font(.web(12.5)).foregroundStyle((error ? p.danger : p.textMuted).color)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 12).padding(.vertical, 16)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func scopeBar(_ model: CatchUpModel, _ p: Palette) -> some View {
        HStack(spacing: 8) {
            Text(model.scopeName ?? model.feed?.groups.first?.title ?? "").font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            Spacer(minLength: 0)
            Button { model.load(session, scope: nil) } label: {
                Text(L10n.catchUpShowAll).font(.web(12, 500)).foregroundStyle(p.accent.color)
            }
            .buttonStyle(.plain)
        }
        .padding(.horizontal, 8).padding(.top, 6)
    }

    @ViewBuilder private func groups(_ feed: CatchUpFeed, _ model: CatchUpModel, _ p: Palette) -> some View {
        let pages = feed.groups.reduce(0) { $0 + $1.pages.count }
        let more = max(0, Int(feed.totalPages) - pages)
        let stack = VStack(alignment: .leading, spacing: 6) {
            ForEach(feed.groups, id: \.notebookId) { g in
                CatchUpGroupView(palette: p, group: g)
            }
            if more > 0, feed.nextCursor != nil {
                Button { model.loadMore(session) } label: {
                    Text(model.loadingMore ? "Loading…" : (more == 1 ? "+1 more page" : "+\(more) more pages"))
                        .font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                        .frame(maxWidth: .infinity).frame(height: 30).contentShape(Rectangle())
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
                .disabled(model.loadingMore)
                .padding(.top, 4)
            }
        }
        if pages > 3 {
            ScrollView { stack }.frame(height: listHeight)
        } else {
            stack
        }
    }
}

/// A notebook's header (11 pt 600, upper case, spaced, muted) and its page rows.
struct CatchUpGroupView: View {
    let palette: Palette
    let group: CatchUpGroup
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var hover = false

    var body: some View {
        let p = palette
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                Text(group.title.uppercased()).font(.web(11, 600)).tracking(0.44).foregroundStyle(p.textMuted.color).lineLimit(1)
                Spacer(minLength: 0)
                if let id = group.notebookId {
                    CatchUpXButton(palette: p, icon: "check-check", label: "Mark notebook read", shown: hover) {
                        shell.catchUp.markRead(id, session)
                    }
                }
            }
            .frame(minHeight: 26)
            .padding(.leading, 8).padding(.trailing, 4).padding(.top, 4)
            .onHover { hover = $0 }
            .contextMenu {
                if let id = group.notebookId {
                    Button(L10n.catchUpMarkNotebookRead) { shell.catchUp.markRead(id, session) }
                }
            }
            ForEach(group.pages, id: \.pageId) { row in
                CatchUpRowView(palette: p, group: group, row: row)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(group.title)
    }
}

/// The row's ×, and the header's "Mark notebook read": 26 pt, muted, shown on hover (always, a little faded, on touch).
struct CatchUpXButton: View {
    let palette: Palette
    let icon: String
    let label: String
    let shown: Bool
    let action: () -> Void

    private var opacity: Double {
        #if os(iOS)
        return shown ? 1 : 0.7
        #else
        return shown ? 1 : 0
        #endif
    }

    var body: some View {
        Button(action: action) {
            Icon(icon, 14, palette.textMuted.color).frame(width: 26, height: 26).contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(radius: 6, pressed: palette.bgPressed.color))
        .opacity(opacity)
        .accessibilityLabel(label)
        .help(label)
    }
}

/// A page row: **title**, "Ann, Sam · 2 hours ago", the counts line (tap it to see what the edits were), the snippet.
struct CatchUpRowView: View {
    let palette: Palette
    let group: CatchUpGroup
    let row: CatchUpPageRow
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var hover = false

    var body: some View {
        let p = palette
        let model = shell.catchUp
        SwipeRow(left: .init(label: "Mark read", icon: "check", run: { model.markRead(row.pageId, session) })) {
            text(model, p)
                .padding(8).padding(.trailing, 24)
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .onTapGesture { model.open(row, in: group, session, shell) }
                .background(hover ? p.bgHover.color : Color.clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(alignment: .topTrailing) {
                    CatchUpXButton(palette: p, icon: "x", label: "Mark read", shown: hover) { model.markRead(row.pageId, session) }
                        .padding(6)
                }
                .onHover { hover = $0 }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { model.open(row, in: group, session, shell) }
        .accessibilityAction(named: "Mark read") { model.markRead(row.pageId, session) }
    }

    private func text(_ model: CatchUpModel, _ p: Palette) -> some View {
        let ago = InboxCard.ago(row.latestAt)
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 4) {
                if row.locked { Icon("lock", 12, p.text.color).accessibilityLabel("Locked page") }
                Text(row.title).font(.web(13, 600)).foregroundStyle(p.text.color).lineLimit(2)
            }
            Text(row.who.isEmpty ? ago : "\(row.who) · \(ago)").font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            if !row.summary.isEmpty {
                Text(row.summary).font(.web(12)).foregroundStyle(p.text2.color).lineLimit(1)
                    .onTapGesture {
                        if row.counts.edits > 0 { model.expandEdits(row.pageId, session) } else { model.open(row, in: group, session, shell) }
                    }
            }
            if let edits = model.edits[row.pageId] {
                Text(edits).font(.web(12)).foregroundStyle(p.text2.color).lineLimit(2)
            }
            if let snippet = row.snippet {
                Text(snippet).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1).truncationMode(.tail)
            }
        }
    }
}
