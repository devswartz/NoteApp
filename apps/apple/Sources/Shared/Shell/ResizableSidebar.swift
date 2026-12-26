import SwiftUI

/// The sidebar with its draggable edge (`PanelResizer`, Sidebar.tsx): drag to resize between 180 and 420 pt, double-click to
/// go back to 216. The width stays on this device.
struct ResizableSidebar: View {
    private static let range: ClosedRange<Double> = 180...420
    private static let standard: Double = 216

    let chrome: Palette
    @AppStorage("sidebarWidth") private var stored = ResizableSidebar.standard

    var body: some View {
        let width = min(max(stored, Self.range.lowerBound), Self.range.upperBound)
        Sidebar()
            .frame(width: width)
            .overlay(alignment: .trailing) { Rectangle().fill(chrome.border.color).frame(width: 1) }
            .overlay(alignment: .trailing) {
                PanelResizer(stored: $stored, range: Self.range, standard: Self.standard, label: L10n.panelResizeSidebar, chrome: chrome, id: "sidebar-resizer")
            }
            // The handle reaches over the border into the next panel: drawn (and hit) above it. Above the pages panel too, which
            // is the next view in the row and would otherwise cover the handle's right half (BDD run 51932363094: a press there
            // went to the page list and the sidebar could not be resized).
            .zIndex(2)
    }
}

/// The pages panel (the second panel, next to the sections tree) with its own draggable edge, as the web's
/// `PanelResizer which="pages"`: 160 to 380 pt, double-click back to 200, kept on this device (Mac 1.99.615: it could not be
/// resized).
struct ResizablePagesPanel: View {
    private static let range: ClosedRange<Double> = 160...380
    private static let standard: Double = Double(PagesPanel.width)

    let chrome: Palette
    @AppStorage("pagesPanelWidth") private var stored = ResizablePagesPanel.standard

    var body: some View {
        let width = min(max(stored, Self.range.lowerBound), Self.range.upperBound)
        PagesPanel()
            .frame(width: width)
            .overlay(alignment: .trailing) { Rectangle().fill(chrome.border.color).frame(width: 1) }
            .overlay(alignment: .trailing) {
                PanelResizer(stored: $stored, range: Self.range, standard: Self.standard, label: L10n.panelResizePages, chrome: chrome, id: "pages-resizer")
            }
            .zIndex(1)
    }
}

/// A panel's draggable right edge (web `.sb-resizer`): a strip straddling the panel's border, the left-right resize pointer
/// over it, a 2 pt accent line while the pointer is over it, it has the focus or it is dragged; drag to resize, double-click
/// (double-tap) to reset, Left/Right arrows (VoiceOver: adjust) step by 16.
struct PanelResizer: View {
    @Binding var stored: Double
    let range: ClosedRange<Double>
    let standard: Double
    let label: String
    let chrome: Palette
    /// The accessibility identifier (UI tests, docs/testing/bdd.md section 7).
    var id: String?

    @State private var dragStart: Double?
    @State private var hovering = false
    @FocusState private var focused: Bool

    /// The web's arrow-key step (PanelResizer: Left/Right resize by 16).
    private static let step: Double = 16
    /// The hit strip: the web's 6 px on the Mac, wider for a finger on the iPad. Half of it lies past the border.
    #if os(macOS)
    private static let hit: CGFloat = 8
    #else
    private static let hit: CGFloat = 16
    #endif

    private var width: Double { min(max(stored, range.lowerBound), range.upperBound) }

    private func set(_ value: Double) {
        stored = min(max(value.rounded(), range.lowerBound), range.upperBound)
    }

    var body: some View {
        let lit = hovering || focused || dragStart != nil
        Color.clear
            .frame(width: Self.hit)
            .overlay {
                // Centred on the panel's 1 pt border (the strip's centre is half a point inside the panel's edge).
                Rectangle().fill(chrome.accent.color).frame(width: 2).offset(x: -0.5).opacity(lit ? 1 : 0)
            }
            .contentShape(Rectangle())
            .offset(x: Self.hit / 2)
            .modifier(ResizeCursor(hovering: $hovering, dragging: dragStart != nil))
            .help(L10n.panelResizeHint)
            .focusable()
            .focusEffectDisabled()
            .focused($focused)
            .onKeyPress(.leftArrow) { set(width - Self.step); return .handled }
            .onKeyPress(.rightArrow) { set(width + Self.step); return .handled }
            .accessibilityElement()
            .accessibilityLabel(label)
            .accessibilityValue("\(Int(width))")
            .optionalIdentifier(id)
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: set(width + Self.step)
                case .decrement: set(width - Self.step)
                @unknown default: break
                }
            }
            .onTapGesture(count: 2) { stored = standard }
            .highPriorityGesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .onChanged { drag in
                        let start = dragStart ?? width
                        dragStart = start
                        set(start + drag.translation.width)
                    }
                    .onEnded { _ in dragStart = nil }
            )
    }
}

/// The left-right resize pointer over a panel edge. On the Mac it is set on every pointer move (a push/pop pair lost out to
/// the panel's own list, which sets the arrow, so the pointer never changed) and kept while a drag runs past the strip.
private struct ResizeCursor: ViewModifier {
    @Binding var hovering: Bool
    let dragging: Bool

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .onContinuousHover { phase in
                switch phase {
                case .active:
                    hovering = true
                    NSCursor.resizeLeftRight.set()
                case .ended:
                    hovering = false
                    if !dragging { NSCursor.arrow.set() }
                }
            }
            .onChange(of: dragging) { _, on in
                if on { NSCursor.resizeLeftRight.push() } else { NSCursor.pop(); if !hovering { NSCursor.arrow.set() } }
            }
        #else
        content
            .onHover { hovering = $0 }
        #endif
    }
}
