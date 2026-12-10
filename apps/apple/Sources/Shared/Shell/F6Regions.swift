import SwiftUI

/// F6 / Shift-F6 move keyboard focus between the app's regions (src/components/shell/useF6Regions.ts): ribbon (when a page is
/// open), rail, sidebar, main, wrapping round. The web's panel and pages panel are one sidebar here.
/// Main takes focus on its container, not on the editor caret.
enum F6Region: Hashable, CaseIterable {
    case ribbon, rail, sidebar, main
}

enum F6Regions {
    /// The F6 key (NSF6FunctionKey, U+F709).
    static let key = KeyEquivalent(Character(UnicodeScalar(0xF709)!))

    /// Mirrors the web's `nextRegion`: the next region index from `current` (-1 = none).
    static func next(count: Int, current: Int, back: Bool) -> Int {
        if count == 0 { return -1 }
        if current < 0 { return back ? count - 1 : 0 }
        return (current + (back ? -1 : 1) + count) % count
    }
}

extension Shell {
    /// The regions on screen now, in screen order. The ribbon counts only with a page open and the ribbon showing.
    var f6Regions: [F6Region] {
        var list: [F6Region] = []
        if !ribbonCollapsed, case .page = route { list.append(.ribbon) }
        list.append(.rail)
        if sidebarOpen ?? true { list.append(.sidebar) }
        list.append(.main)
        return list
    }

    func cycleRegion(back: Bool) {
        let list = f6Regions
        let current = f6Current.flatMap { list.firstIndex(of: $0) } ?? -1
        let i = F6Regions.next(count: list.count, current: current, back: back)
        guard i >= 0 else { return }
        f6Target = list[i]
        f6Token += 1
    }
}

extension View {
    /// A region F6 can land on. The system focus ring is off; the web draws none on these containers either.
    func f6Region(_ region: F6Region, _ focus: FocusState<F6Region?>.Binding) -> some View {
        focusable()
            .focusEffectDisabled()
            .focused(focus, equals: region)
    }
}
