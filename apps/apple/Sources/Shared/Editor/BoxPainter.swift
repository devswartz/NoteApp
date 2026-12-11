import Foundation
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// A table's columns: the widths stored on the cells (the web's resizable `Table`, `colwidth`) and what is left shared by the others.
enum TableColumns {
    /// Points a column keeps at least (the core's minimum).
    static let minWidth: CGFloat = 25

    /// Each column's width inside `total`: a stored width is kept, the columns without one share the rest; when they do not fit,
    /// all are scaled down to the box (the web scrolls the table sideways, a box here does not).
    static func widths(total: CGFloat, cols: Int, fixed: [CGFloat]) -> [CGFloat] {
        var w = (0..<max(cols, 1)).map { $0 < fixed.count ? max(fixed[$0], 0) : 0 }
        let free = w.filter { $0 == 0 }.count
        if free > 0 {
            let share = max((total - w.reduce(0, +)) / CGFloat(free), minWidth)
            for i in w.indices where w[i] == 0 { w[i] = share }
        }
        let sum = w.reduce(0, +)
        if sum > total, sum > 0 { w = w.map { $0 * total / sum } }
        return w
    }

    /// The x of each column's left edge and of the last column's right edge.
    static func edges(_ widths: [CGFloat], left: CGFloat) -> [CGFloat] {
        var xs = [left]
        for w in widths { xs.append(xs[xs.count - 1] + w) }
        return xs
    }

    /// `fixed` with the column being dragged at its dragged width.
    static func previewed(_ fixed: [CGFloat], _ preview: (col: Int, width: CGFloat)?) -> [CGFloat] {
        guard let preview, fixed.indices.contains(preview.col) else { return fixed }
        var f = fixed
        f[preview.col] = max(preview.width, minWidth)
        return f
    }

    /// The column edge of the table holding the caret that `point` (view coordinates) is on: the column to the left of it and its
    /// width now. `insetLeft` is the text's left in the view; `lineTop` the top of the line at an offset.
    static func hit(_ decorations: [BoxDecoration], caret: Int, point: CGPoint, insetLeft: CGFloat, layoutWidth: CGFloat,
                    lineTop: (Int) -> CGFloat?, slop: CGFloat) -> (col: Int, width: CGFloat)? {
        for d in decorations {
            guard case let .table(rows, heights, fixed) = d.kind, caret >= d.from, caret <= d.to, let first = lineTop(d.from) else { continue }
            let left = insetLeft + d.left, right = insetLeft + layoutWidth - d.right
            let top = first - d.topPad
            guard point.y >= top, point.y <= top + heights.reduce(0, +) + 1 else { continue }
            let cols = max(rows.map(\.count).max() ?? 1, 1)
            let ws = widths(total: right - left, cols: cols, fixed: fixed)
            let xs = edges(ws, left: left)
            for j in 0..<cols where abs(point.x - xs[j + 1]) <= slop { return (j, ws[j]) }
        }
        return nil
    }
}

/// A line of a box as drawn: its top, height and baseline in the view's coordinates.
struct BoxLineBox {
    let top: CGFloat
    let height: CGFloat
    let baseline: CGFloat
}

/// Draws what the renderer leaves for the view to draw around the text (BoxRendering's decorations and markers): callout,
/// code block, quote and table backgrounds, a task's note guide, list markers, checklist boxes and toggles. The same
/// drawing as the iPad's `BoxTextView`; the Mac's box view calls this. Coordinates are the view's (top-left origin).
struct BoxPainter {
    let palette: Palette

    /// The code block bar's name for a language: the web's list (`CODE_LANGUAGES`), Auto-detect for none, the id itself otherwise.
    static func codeLabel(_ language: String) -> String {
        let names = ["plaintext": "Plain text", "bash": "Bash", "c": "C", "cpp": "C++", "csharp": "C#", "css": "CSS", "diff": "Diff", "go": "Go",
                     "graphql": "GraphQL", "xml": "HTML / XML", "java": "Java", "javascript": "JavaScript", "json": "JSON", "kotlin": "Kotlin",
                     "markdown": "Markdown", "php": "PHP", "python": "Python", "ruby": "Ruby", "rust": "Rust", "sql": "SQL", "swift": "Swift",
                     "typescript": "TypeScript", "yaml": "YAML"]
        return language.isEmpty ? "Auto-detect" : (names[language] ?? language)
    }

    /// A decoration over the lines from `first` to `bottom` (the bottom of its last line); `left` and `right` are the
    /// block's edges.
    func decoration(_ d: BoxDecoration, left: CGFloat, right: CGFloat, first: BoxLineBox, bottom: CGFloat, preview: (col: Int, width: CGFloat)? = nil) {
        let p = palette
        switch d.kind {
        case let .callout(emoji):
            let r = CGRect(x: left, y: first.top - d.topPad, width: right - left, height: bottom - first.top + d.topPad + d.bottomPad)
            let path = PlatformPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 8)
            p.bgSubtle.setFill()
            path.fill()
            p.border.setStroke()
            path.lineWidth = 1
            path.stroke()
            let e = NSAttributedString(string: emoji, attributes: [.font: PlatformFont.systemFont(ofSize: 19)])
            let s = e.size()
            // The emoji's 28 pt slot sits 13 pt in from the top; on rule lines the callout has no padding (it can be one line tall),
            // so the slot is centred on the first line instead and stays inside the callout (audit #16).
            let slotTop = d.topPad >= 13 ? r.minY + 13 : first.top + (first.height - 28) / 2
            e.draw(at: CGPoint(x: left + 13 + (28 - s.width) / 2, y: max(r.minY, slotTop) + (28 - s.height) / 2))
        case let .code(language):
            let r = CGRect(x: left, y: first.top - d.topPad, width: right - left, height: bottom - first.top + d.topPad + d.bottomPad)
            let path = PlatformPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 8)
            p.bgSubtle.setFill()
            path.fill()
            p.border.setStroke()
            path.lineWidth = 1
            path.stroke()
            let label = Self.codeLabel(language)
            let attrs: [NSAttributedString.Key: Any] = [.font: WebType.ui(12), .foregroundColor: p.text2]
            NSAttributedString(string: label, attributes: attrs).draw(at: CGPoint(x: left + 14, y: r.minY + 9))
            let copy = NSAttributedString(string: "Copy", attributes: attrs)
            copy.draw(at: CGPoint(x: right - 14 - copy.size().width, y: r.minY + 9))
        case .quote:
            p.borderStrong.setFill()
            platformFill(CGRect(x: left, y: first.top - d.topPad, width: 3, height: bottom - first.top + d.topPad + d.bottomPad))
        case let .guide(done):
            let path = PlatformPath()
            path.move(to: CGPoint(x: left + 1, y: first.top - 4))
            path.addLine(to: CGPoint(x: left + 1, y: bottom + 4))
            path.lineWidth = 2
            if done { path.dash(4, 3) }
            p.border.setStroke()
            path.stroke()
        case let .table(rows, heights, fixed):
            let top = first.top - d.topPad
            let width = right - left
            let cols = max(rows.map(\.count).max() ?? 1, 1)
            let colWs = TableColumns.widths(total: width, cols: cols, fixed: TableColumns.previewed(fixed, preview))
            let xs = TableColumns.edges(colWs, left: left)
            var y = top
            var ys: [CGFloat] = [top]
            for (i, row) in rows.enumerated() {
                let h = heights.indices.contains(i) ? heights[i] : 40.2
                for (j, cell) in row.enumerated() {
                    let colW = colWs[min(j, cols - 1)]
                    let r = CGRect(x: xs[min(j, cols - 1)], y: y, width: colW, height: h)
                    if cell.1 {
                        p.bgSubtle.setFill()
                        platformFill(r)
                    }
                    let text = BoxTextRenderer.cellText(cell.0, header: cell.1, color: p.text)
                    let textTop = BoxTextRenderer.cellTextTop(header: cell.1, ruled: d.ruled)
                    text.draw(with: CGRect(x: r.minX + 10, y: r.minY + textTop, width: colW - 20, height: h), options: .usesLineFragmentOrigin, context: nil)
                }
                y += h
                ys.append(y)
            }
            p.border.setFill()
            // On rule lines the borders take no room: each row's is its own last point (the web's inset shadow).
            for yy in ys { platformFill(CGRect(x: left, y: d.ruled ? max(yy - 1, top) : yy, width: xs[cols] - left, height: 1)) }
            for j in 0...cols { platformFill(CGRect(x: min(xs[j], right - 1), y: top, width: 1, height: y - top + (d.ruled ? 0 : 1))) }
        }
    }

    /// A marker in the indent of the line at `line`; `x` is where the line's text starts.
    func marker(_ kind: BoxMarker.Kind, x: CGFloat, line: BoxLineBox) {
        let p = palette
        switch kind {
        case let .text(text):
            let font = text.attribute(.font, at: 0, effectiveRange: nil) as? PlatformFont ?? PlatformFont.systemFont(ofSize: 16)
            let w = text.size().width
            text.draw(at: CGPoint(x: max(x - w - 5, 0), y: line.baseline - font.ascender))
        case let .checkbox(checked):
            let r = CGRect(x: x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15)
            let path = PlatformPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 2.5)
            if checked {
                p.accent.setFill()
                path.fill()
                PlatformImage.lucide("check", size: 11, color: .white)?.paint(at: CGPoint(x: r.minX + 2, y: r.minY + 2))
            } else {
                p.bg.setFill()
                path.fill()
                p.textMuted.setStroke()
                path.lineWidth = 1
                path.stroke()
            }
        case let .bullet(depth):
            let cx = x - 12.5, cy = line.baseline - 4.6
            let r = CGRect(x: cx - 2.75, y: cy - 2.75, width: 5.5, height: 5.5)
            p.text.setFill()
            p.text.setStroke()
            switch depth {
            case 0: PlatformPath(ovalIn: r).fill()
            case 1:
                let c = PlatformPath(ovalIn: r.insetBy(dx: 0.5, dy: 0.5))
                c.lineWidth = 1
                c.stroke()
            default: platformFill(r.insetBy(dx: 0.25, dy: 0.25))
            }
        case .fold:
            break // drawn separately (outside the text)
        case let .toggle(open):
            let cy = line.top + line.height / 2
            let tri = PlatformPath()
            if open {
                tri.move(to: CGPoint(x: x - 19.5, y: cy - 1.5))
                tri.addLine(to: CGPoint(x: x - 10.5, y: cy - 1.5))
                tri.addLine(to: CGPoint(x: x - 15, y: cy + 4.5))
            } else {
                tri.move(to: CGPoint(x: x - 17, y: cy - 4.5))
                tri.addLine(to: CGPoint(x: x - 17, y: cy + 4.5))
                tri.addLine(to: CGPoint(x: x - 11, y: cy))
            }
            tri.close()
            p.textMuted.setFill()
            tri.fill()
        }
    }
}
