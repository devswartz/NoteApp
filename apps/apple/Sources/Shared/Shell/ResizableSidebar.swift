import SwiftUI

/// The sidebar with its draggable edge (`PanelResizer`, Sidebar.tsx): drag to resize between 180 and 420 pt, double-tap to
/// go back to 216. The width stays on this device.
struct ResizableSidebar: View {
    private static let range: ClosedRange<Double> = 180...420
    private static let standard: Double = 216

    let chrome: Palette
    @AppStorage("sidebarWidth") private var stored = ResizableSidebar.standard
    @State private var dragStart: Double?
    @State private var hovering = false
    @FocusState private var focused: Bool

    /// The web's arrow-key step (PanelResizer: Left/Right resize by 16).
    private static let step: Double = 16

    private func nudge(_ delta: Double) {
        stored = min(max(width + delta, Self.range.lowerBound), Self.range.upperBound)
    }

    private var width: Double { min(max(stored, Self.range.lowerBound), Self.range.upperBound) }

    var body: some View {
        Sidebar()
            .frame(width: width)
            .overlay(alignment: .trailing) { Rectangle().fill(chrome.border.color).frame(width: 1) }
            .overlay(alignment: .trailing) { edge }
    }

    /// The 6 pt strip on the sidebar's right edge; a 2 pt accent line shows while the pointer is over it or it is dragged.
    private var edge: some View {
        Color.clear
            .frame(width: 6)
            .overlay(alignment: .trailing) {
                Rectangle().fill(chrome.accent.color).frame(width: 2).opacity(hovering || focused || dragStart != nil ? 1 : 0)
            }
            .contentShape(Rectangle())
            .focusable()
            .focusEffectDisabled()
            .focused($focused)
            .onKeyPress(.leftArrow) { nudge(-Self.step); return .handled }
            .onKeyPress(.rightArrow) { nudge(Self.step); return .handled }
            .accessibilityElement()
            .accessibilityLabel("Resize sidebar")
            .accessibilityValue("\(Int(width)) points")
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment: nudge(Self.step)
                case .decrement: nudge(-Self.step)
                @unknown default: break
                }
            }
            .onHover { inside in
                hovering = inside
                #if os(macOS)
                if inside { NSCursor.resizeLeftRight.push() } else { NSCursor.pop() }
                #endif
            }
            #if os(macOS)
            .onDisappear { if hovering { NSCursor.pop(); hovering = false } }
            #endif
            .onTapGesture(count: 2) { stored = Self.standard }
            .gesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .global)
                    .onChanged { drag in
                        let start = dragStart ?? width
                        dragStart = start
                        stored = min(max((start + drag.translation.width).rounded(), Self.range.lowerBound), Self.range.upperBound)
                    }
                    .onEnded { _ in dragStart = nil }
            )
    }
}
