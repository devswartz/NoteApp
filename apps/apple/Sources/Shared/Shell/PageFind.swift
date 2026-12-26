#if os(macOS)
import AppKit
#else
import UIKit
#endif
import Observation
import SwiftUI

/// Find in page: a bar over the page that finds text in its boxes, as the browser's find does for the web app (Mac audit 48).
/// Mac: Edit ▸ Find… ⌘F on a page. iPad and iPhone: the page's ⋯ menu, and ⌘F with a keyboard. The all-pages search stays on
/// ⌘K (and ⇧⌘F on the Mac).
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
        FindCanvas.current?.clearFind()
        matches = []
        index = 0
    }

    /// The page changed (or the query did): find again, keeping near the current match.
    func refresh() {
        guard open, let canvas = FindCanvas.current else {
            matches = []
            return
        }
        matches = canvas.findAll(query)
        index = FindRules.kept(index, count: matches.count)
        canvas.showFind(matches.isEmpty ? nil : matches[index])
    }

    /// Next (⌘G, Return) or previous (⇧⌘G, Shift-Return) match, wrapping round.
    func step(_ by: Int) {
        if !open { show() }
        guard !matches.isEmpty else { return }
        index = FindRules.step(index, by: by, count: matches.count)
        FindCanvas.current?.showFind(matches[index])
    }
}

/// The page canvas on screen, which finds the matches in its boxes, draws them and scrolls to the current one
/// (`findAll`, `showFind`, `clearFind`: MacCanvas.swift on the Mac, PageCanvasView.swift on iPad and iPhone).
private enum FindCanvas {
    #if os(macOS)
    static var current: MacCanvasView? { MacCanvasView.current }
    #else
    static var current: PageScrollView? { PageScrollView.current }
    #endif
}

/// The find bar, top right over the page (the page's width on a phone): the field, "2 of 5", previous, next, Done.
struct PageFindBar: View {
    @Bindable var find = PageFind.shared
    @FocusState private var focused: Bool
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    #if os(macOS)
    private static let height: CGFloat = 36
    private static let side: CGFloat = 24
    #else
    // Fingers: taller, with bigger buttons.
    private static let height: CGFloat = 40
    private static let side: CGFloat = 30
    #endif

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 6) {
            Icon("search", 14, p.textMuted.color)
            field
                .frame(width: phone ? nil : 180)
                .frame(maxWidth: phone ? CGFloat.infinity : nil)
            if !find.query.isEmpty {
                Text(find.matches.isEmpty ? L10n.findNoMatches : L10n.findCount(current: find.index + 1, total: find.matches.count))
                    .font(.web(12)).foregroundStyle(p.textMuted.color).monospacedDigit().lineLimit(1).fixedSize()
            }
            button("chevron-up", L10n.findPrevious, p) { find.step(-1) }
            button("chevron-down", L10n.findNext, p) { find.step(1) }
            Button(L10n.findDone) { find.close() }
                .buttonStyle(.plain).font(.web(13, 500)).foregroundStyle(p.accent.color).padding(.leading, 2)
        }
        .padding(.leading, 10).padding(.trailing, 10).frame(height: Self.height)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .shadowLg(p)
        .padding(.top, 8).padding(.trailing, phone ? 8 : 16).padding(.leading, phone ? 8 : 0)
        .onAppear { takeKeyboard() }
        .onChange(of: find.focusTick) { _, _ in takeKeyboard() }
    }

    /// The query field. Return goes to the next match and Shift-Return to the previous one; Esc closes the bar.
    @ViewBuilder private var field: some View {
        #if os(macOS)
        TextField(L10n.findInPage, text: $find.query)
            .textFieldStyle(.plain)
            .font(.web(13.5))
            .focused($focused)
            .onSubmit { find.step(NSEvent.modifierFlags.contains(.shift) ? -1 : 1) }
            .onExitCommand { find.close() }
        #else
        TextField(L10n.findInPage, text: $find.query)
            .textFieldStyle(.plain)
            .font(.web(13.5))
            .focused($focused)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .submitLabel(.search)
            // Return (and the keyboard's Search key) ends a text field's editing on iOS: the field takes the keyboard back, so
            // Return again goes to the match after.
            .onSubmit {
                find.step(1)
                takeKeyboard()
            }
            // A hardware keyboard's Shift-Return and Esc.
            .onKeyPress(keys: [.return]) { press in
                guard press.modifiers.contains(.shift) else { return .ignored }
                find.step(-1)
                return .handled
            }
            .onKeyPress(.escape) {
                find.close()
                return .handled
            }
        #endif
    }

    private func takeKeyboard() {
        #if os(macOS)
        focused = true
        #else
        // After this update: the bar has just appeared, or the field is just ending its editing.
        DispatchQueue.main.async { focused = true }
        #endif
    }

    private func button(_ icon: String, _ label: String, _ p: Palette, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Icon(icon, 14, p.text2.color).frame(width: Self.side, height: Self.side) }
            .buttonStyle(PressStyle(radius: 5, pressed: p.bgPressed.color))
            .disabled(find.matches.isEmpty)
            .help(label).accessibilityLabel(label)
    }
}
