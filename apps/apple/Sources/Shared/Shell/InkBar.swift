import SwiftUI

/// Leaves drawing mode (in place of the Draw button while drawing): a check and the word, so the way back to typing is plain.
struct DrawDoneButton: View {
    let m: RibbonMetrics
    private let ink = InkTool.shared
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        Button { ink.toggleBar() } label: {
            HStack(spacing: 5) {
                Icon("check", m.icon, p.accent.color)
                Text("Done").font(.web(13, 500)).foregroundStyle(p.accent.color).lineLimit(1)
            }
            .padding(.horizontal, m.small ? 6 : 10)
            .frame(height: m.height)
            .background(p.accentSoft.color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .help("Stop drawing")
        .accessibilityLabel("Stop drawing")
        .accessibilityIdentifier("ink-done")
    }
}

/// The Draw button at the right of the page ribbon (iPad and Mac): opens and closes the ink bar.
struct DrawToggle: View {
    let m: RibbonMetrics
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    private let ink = InkTool.shared

    /// A page that can only be viewed takes no ink.
    private var canDraw: Bool {
        guard case let .page(id) = shell.route else { return true }
        return session.canEdit(page: id)
    }

    var body: some View {
        RibbonButton(icon: "pen", m: m, help: "Draw", enabled: canDraw, pressed: ink.barOpen) { ink.toggleBar() }
            .accessibilityLabel("Draw")
            .accessibilityIdentifier("ink-draw")
    }
}

/// The pen tools (src/ink/InkToolbar.tsx). In drawing mode they replace the note ribbon's text tools in the ribbon's one row
/// (no second row): select, pen, highlighter, eraser, lasso; for the pen and highlighter the web's colours and three widths; on
/// the iPad the web's "Draw with a finger" (a hand, off by default: only the Pencil draws and a finger scrolls and zooms; on: a
/// finger draws and two fingers scroll and zoom). On the Mac the mouse and trackpad draw. Tapping the tool that is already
/// chosen opens its options: the pen's and highlighter's smoothing and draw-and-hold shapes, the eraser's mode (whole strokes
/// or partial, with its size). The lasso's selection has no controls here: tapping it on the page opens its menu.
/// "Done" (`DrawDoneButton`, right of the ribbon) leaves drawing mode and brings the text tools back.
struct InkBar: View {
    let m: RibbonMetrics
    private let ink = InkTool.shared
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let hl = ink.kind == .highlighter
        let drawing = ink.kind == .pen || hl
        RibbonGroup(label: "Draw", m: m) {
            RibbonButton(icon: "mouse-pointer-2", m: m, help: "Select and type", pressed: ink.kind == .select) { ink.setKind(.select) }
                .accessibilityLabel("Select and type")
            InkToolButton(icon: "pen", kind: .pen, label: "Pen", m: m) { InkStrokeOptions() }
            InkToolButton(icon: "highlighter", kind: .highlighter, label: "Highlighter", m: m) { InkStrokeOptions() }
            InkToolButton(icon: ink.eraserPartial ? "slice" : "eraser", kind: .eraser,
                          label: ink.eraserPartial ? "Partial eraser" : "Eraser (whole strokes)", m: m) { InkEraserOptions() }
            RibbonButton(icon: "lasso", m: m, help: "Lasso: select, move and delete strokes", pressed: ink.kind == .lasso) { ink.setKind(.lasso) }
                .accessibilityLabel("Lasso: select, move and delete strokes")
        }
        if drawing {
            RibbonSeparator(m: m)
            RibbonGroup(label: "Colour", m: m) {
                ForEach(hl ? InkTool.highlighterColors : InkTool.penColors, id: \.hex) { swatch in
                    let on = (hl ? ink.highlighterColor : ink.penColor) == swatch.hex
                    Button { if hl { ink.setHighlighterColor(swatch.hex) } else { ink.setPenColor(swatch.hex) } } label: {
                        Circle().fill(Self.color(swatch.hex)).frame(width: 18, height: 18)
                            .overlay(Circle().stroke(Color.primary.opacity(0.15), lineWidth: 1))
                            .padding(3)
                            .overlay(Circle().stroke(on ? p.accent.color : Color.clear, lineWidth: 2))
                            .frame(minWidth: m.minWidth).frame(height: m.height)
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .accessibilityLabel(swatch.name)
                }
            }
            RibbonSeparator(m: m)
            RibbonGroup(label: "Width", m: m) {
                let widths = hl ? InkTool.highlighterWidths : InkTool.penWidths
                ForEach(Array(widths.enumerated()), id: \.offset) { i, w in
                    let on = (hl ? ink.highlighterWidth : ink.penWidth) == w
                    Button { if hl { ink.setHighlighterWidth(w) } else { ink.setPenWidth(w) } } label: {
                        let d = CGFloat(4 + i * 4)
                        Circle().fill(on ? p.accent.color : p.text2.color).frame(width: d, height: d)
                            .frame(minWidth: m.minWidth).frame(height: m.height)
                            .background(on ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .accessibilityLabel(InkTool.widthNames[i])
                }
            }
        }
        #if os(iOS)
        RibbonSeparator(m: m)
        RibbonGroup(label: "Touch", m: m) {
            RibbonButton(icon: "hand", m: m, help: "Draw with a finger", pressed: ink.fingerDrawing) { ink.setFingerDrawing(!ink.fingerDrawing) }
                .accessibilityLabel("Draw with a finger")
                .accessibilityValue(ink.fingerDrawing ? "On, a finger draws" : "Off, a finger scrolls")
                .accessibilityIdentifier("ink-finger")
        }
        #endif
    }

    static func color(_ hex: UInt32) -> Color {
        Color(red: Double((hex >> 16) & 255) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
}

/// A pen tool's ribbon button: the first tap chooses the tool, a tap on the chosen tool opens its options in a popover.
struct InkToolButton<Options: View>: View {
    let icon: String
    let kind: InkTool.Kind
    let label: String
    let m: RibbonMetrics
    @ViewBuilder let options: () -> Options
    @State private var open = false
    private let ink = InkTool.shared

    var body: some View {
        RibbonButton(icon: icon, m: m, help: label, pressed: ink.kind == kind) {
            if ink.kind == kind { open = true } else { ink.setKind(kind) }
        }
        .accessibilityLabel(label)
        .accessibilityHint(ink.kind == kind ? "Shows the options" : "")
        .popover(isPresented: $open, arrowEdge: .bottom) {
            options()
                .padding(16)
                .frame(width: 280)
                .presentationCompactAdaptation(.popover)
        }
    }
}

/// The pen's and highlighter's options: how much strokes are smoothed, and draw-and-hold shapes.
struct InkStrokeOptions: View {
    private let ink = InkTool.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Smoothing").font(.web(13, 600))
            Picker("Smoothing", selection: Binding(get: { ink.smoothing }, set: { ink.setSmoothing($0) })) {
                ForEach(Array(InkTool.smoothingNames.enumerated()), id: \.offset) { i, name in Text(name).tag(i) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityIdentifier("ink-smoothing")
            Toggle(isOn: Binding(get: { ink.shapeSnap }, set: { ink.setShapeSnap($0) })) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("Draw and hold for shapes").font(.web(13, 500))
                    Text("Hold the pen still at the end of a line, box, circle or arrow to make it neat.")
                        .font(.web(11, 400)).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityIdentifier("ink-shape-snap")
        }
    }
}

/// The eraser's options: whole strokes or only where it passes (partial), and the partial eraser's size.
struct InkEraserOptions: View {
    private let ink = InkTool.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Picker("Eraser", selection: Binding(get: { ink.eraserPartial }, set: { ink.setEraserPartial($0) })) {
                Text("Whole stroke").tag(false)
                Text("Partial").tag(true)
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityIdentifier("ink-eraser-mode")
            if ink.eraserPartial {
                HStack(spacing: 10) {
                    Text("Size").font(.web(13, 500))
                    Slider(value: Binding(get: { Double(ink.eraserSize) }, set: { ink.setEraserSize(Float($0)) }),
                           in: Double(InkTool.eraserSizes.lowerBound)...Double(InkTool.eraserSizes.upperBound))
                        .accessibilityLabel("Eraser size")
                        .accessibilityIdentifier("ink-eraser-size")
                    Circle().stroke(Color.secondary, lineWidth: 1.5)
                        .frame(width: min(CGFloat(ink.eraserSize) * 2, 40), height: min(CGFloat(ink.eraserSize) * 2, 40))
                        .frame(width: 40, height: 40)
                }
            } else {
                Text("Erases every stroke it touches.").font(.web(12, 400)).foregroundStyle(.secondary)
            }
        }
    }
}
