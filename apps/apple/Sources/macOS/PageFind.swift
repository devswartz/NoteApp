import AppKit
import Observation
import SwiftUI

/// Find in page (Edit ▸ Find… ⌘F on a page): a bar over the page that finds text in its boxes, as the browser's find does for
/// the web app (Mac audit 48). The all-pages search stays on ⇧⌘F and ⌘K.
@Observable
final class PageFind {
    static let shared = PageFind()

    struct Match: Equatable {
        let box: String
        let range: NSRange
    }

    var open = false
    var query = "" {
        didSet { if query != oldValue { refresh() } }
    }
    private(set) var matches: [Match] = []
    private(set) var index = 0
    /// Moves when ⌘F is pressed again with the bar open: the field takes the keyboard again.
    private(set) var focusTick = 0

    private init() {}

    func show() {
        open = true
        focusTick += 1
        refresh()
    }

    func close() {
        open = false
        MacCanvasView.current?.clearFind()
        matches = []
        index = 0
    }

    /// The page changed (or the query did): find again, keeping near the current match.
    func refresh() {
        guard open, let canvas = MacCanvasView.current else {
            matches = []
            return
        }
        matches = canvas.findAll(query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : query)
        index = matches.isEmpty ? 0 : min(index, matches.count - 1)
        canvas.showFind(matches.isEmpty ? nil : matches[index])
    }

    /// Next (⌘G, Return) or previous (⇧⌘G, Shift-Return) match, wrapping round.
    func step(_ by: Int) {
        if !open { show() }
        guard !matches.isEmpty else { return }
        index = (index + by + matches.count) % matches.count
        MacCanvasView.current?.showFind(matches[index])
    }
}

/// The find bar, top right over the page: the field, "2 of 5", previous, next, Done.
struct PageFindBar: View {
    @Bindable var find = PageFind.shared
    @FocusState private var focused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 6) {
            Icon("search", 14, p.textMuted.color)
            TextField(L10n.findInPage, text: $find.query)
                .textFieldStyle(.plain)
                .font(.web(13.5))
                .focused($focused)
                .frame(width: 180)
                .onSubmit { find.step(NSEvent.modifierFlags.contains(.shift) ? -1 : 1) }
                .onExitCommand { find.close() }
            if !find.query.isEmpty {
                Text(find.matches.isEmpty ? L10n.findNoMatches : L10n.findCount(current: find.index + 1, total: find.matches.count))
                    .font(.web(12)).foregroundStyle(p.textMuted.color).monospacedDigit().lineLimit(1).fixedSize()
            }
            button("chevron-up", L10n.findPrevious, p) { find.step(-1) }
            button("chevron-down", L10n.findNext, p) { find.step(1) }
            Button(L10n.findDone) { find.close() }
                .buttonStyle(.plain).font(.web(13, 500)).foregroundStyle(p.accent.color).padding(.leading, 2)
        }
        .padding(.leading, 10).padding(.trailing, 10).frame(height: 36)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .shadowLg(p)
        .padding(.top, 8).padding(.trailing, 16)
        .onAppear { focused = true }
        .onChange(of: find.focusTick) { _, _ in focused = true }
    }

    private func button(_ icon: String, _ label: String, _ p: Palette, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Icon(icon, 14, p.text2.color).frame(width: 24, height: 24) }
            .buttonStyle(PressStyle(radius: 5, pressed: p.bgPressed.color))
            .disabled(find.matches.isEmpty)
            .help(label).accessibilityLabel(label)
    }
}
