import NotiveloCore
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Something the view draws in a line's indent (markers aren't characters: the drawn string has
/// exactly the view's text, EDITOR.md 10.1). `x` is where the line's text starts (container coordinates).
struct BoxMarker {
    enum Kind {
        /// A list marker ("1.", "b)"), right-aligned just before the text.
        case text(NSAttributedString)
        /// A bullet by depth: disc, circle, square.
        case bullet(Int)
        /// A checklist box (15×15, accent when checked), 8 pt before the text.
        case checkbox(Bool)
        /// A task line's fold arrow, in the 26 pt gutter left of its circle.
        case fold(collapsed: Bool, taskId: String)
        /// A toggle's triangle (open or closed).
        case toggle(Bool)
    }

    let offset: Int
    let kind: Kind
    let x: CGFloat
}

/// A task line's title area: the line starts at `offset`; `x` and `width` are in the container.
struct BoxTaskTitle {
    let offset: Int
    let id: String
    let x: CGFloat
    let width: CGFloat
    /// The meta chips drawn on the row (x from the row's left, the circle's; the row is 34 pt tall from the line's top + 11).
    var chips: [BoxTaskChip] = []
}

/// A chip on a task line (the row is one picture, so the box views hit-test these to make them buttons).
struct BoxTaskChip {
    enum Kind { case open, addChecklist, assignee, due, priority, checklist, more, addSubtask, tags }
    let kind: Kind
    let x: CGFloat
    let width: CGFloat
}

/// A block drawn behind its lines (from the first line at `from` to the line ending before `to`).
struct BoxDecoration {
    enum Kind {
        case callout(emoji: String)
        case code(language: String)
        case quote
        /// The guide line left of a task's notes (dashed when the task is done).
        case guide(done: Bool)
        /// A table, drawn in the space above its (hidden) cell lines: rows of (text, header).
        /// `fixed`: each column's stored width in points (the cells' `colwidth`; 0 = none, the column shares what is left).
        case table(rows: [[(String, Bool)]], heights: [CGFloat], fixed: [CGFloat])
    }

    let kind: Kind
    let from: Int
    let to: Int
    /// The block's outer left and right edges in the container.
    let left: CGFloat
    let right: CGFloat
    /// Space between the block's edge and its first / last line's text.
    var topPad: CGFloat = 0
    var bottomPad: CGFloat = 0
    /// A table on rule lines: rows of whole units, each cell line one unit, no padding (`BoxTextRenderer.cellTextTop`).
    var ruled = false
}

/// An image or a file card drawn on its own line (the view draws its selection, handles and answers taps from this).
struct BoxMedia {
    enum Kind { case image, file }
    let kind: Kind
    /// The line's U+FFFC in the view text.
    let offset: Int
    /// Where the picture starts, from the container's left.
    let x: CGFloat
    /// The size as drawn.
    let size: CGSize
    /// An image's `src`, or a file card's `url` (the stored `/uploads/...` path).
    let src: String
    let name: String
    let mime: String
    let bytes: Double
}

extension NSAttributedString.Key {
    /// A link's address, on the text it covers (the link editor and taps read it back).
    static let nvHref = NSAttributedString.Key("nvHref")
    /// A comment mark's thread id, on the text it covers.
    static let nvThread = NSAttributedString.Key("nvThread")
    /// A page-link pill's page id (taps open the page).
    static let nvPageLink = NSAttributedString.Key("nvPageLink")
}

struct BoxRendering {
    /// The view's text with attributes: the same UTF-16 length as `text_for_view()`, plus a
    /// zero-width space when the last line is empty (so TextKit lays out a line for the caret).
    let string: NSAttributedString
    let markers: [BoxMarker]
    let decorations: [BoxDecoration]
    /// Length of the view's text (without the zero-width space).
    let length: Int
    /// The first block's top margin (CSS keeps it inside the box): added to the text's top inset.
    let topMargin: CGFloat
    /// The last line's half-leading: added to the bottom inset.
    var bottomMargin: CGFloat = 0
    /// Where each task line's title is drawn (the title field of a task being edited goes there).
    var taskTitles: [BoxTaskTitle] = []
    /// The document is no blocks, or one empty paragraph (the web's lone empty line: the only box that shows the
    /// placeholder unfocused). Decided from the tree, not the drawn text: a task line or an image draws only an
    /// object character and is not blank.
    var blank = false
    /// The images and file cards, in order.
    var media: [BoxMedia] = []
    /// The completed task lines hidden ("Show completed tasks" off), for `EditorSession.setHiddenTasks`.
    var hiddenTasks: [String] = []

    static let empty = BoxRendering(string: NSAttributedString(), markers: [], decorations: [], length: 0, topMargin: 0)
}

/// Draws a box's tree as one attributed string that lines up with the engine's view text
/// character for character: every text block a line, `\n` between lines, a hard break as U+2028
/// (one unit, like the engine's `\n`), inline atoms (mentions, page links) and text-less blocks
/// (rules, images, files, task lines) as U+FFFC text attachments drawn as images. Styled as the
/// web app's `.ProseMirror` (LOOK.md 2.3, 2.4): 16 / 1.7 lines, block margins collapsed as CSS
/// does, headings, list markers by depth, checklists, quotes, callouts, code blocks, task rows.
struct BoxTextRenderer {
    /// 16, phones 16.5 (LOOK.md 2.3); headings are em-based and scale with it.
    var bodySize: CGFloat = BoxTextRenderer.phoneChips ? 16.5 : 16
    var tasks: [String: TaskLine] = [:]
    var pageTitles: [String: String] = [:]
    /// The text container's width (attachments and block backgrounds use it).
    var width: CGFloat = 600
    var palette: Palette = .light
    var decor: [String: TaskDecor] = [:]
    /// The page has rule lines or a grid on (the web's `.has-rules`, src/styles/canvas.css and src/editor/ruleGrid.ts): every
    /// line of text is one `unit` high, block margins are zeroed, headings take two units (one at the top of the box), and
    /// blocks that aren't text (dividers, pictures, files, tables, code blocks, callouts) are rounded up to whole units, so the
    /// text stays on the lines all the way down.
    var ruled = false
    /// The rule lines' spacing (the web's `--rule`), the surface's `MacSurfaceView.rule` / `PageSurfaceView.rule`.
    static let unit: CGFloat = 28

    /// Tasks whose notes are folded away (the arrow left of the task; kept on this device, as the web does).
    static var collapsedTasks: Set<String> = Set(UserDefaults.standard.stringArray(forKey: "collapsedTasks") ?? [])

    static func toggleCollapsed(_ id: String) {
        if collapsedTasks.contains(id) { collapsedTasks.remove(id) } else { collapsedTasks.insert(id) }
        UserDefaults.standard.set(Array(collapsedTasks), forKey: "collapsedTasks")
    }

    /// After Tab: unfold the tasks the line is in now, so it doesn't vanish into a folded one.
    static func unfoldAround(_ session: EditorSession) {
        for id in session.enclosingTasks() where collapsedTasks.contains(id) { toggleCollapsed(id) }
    }

    /// An open task (one known here) anywhere under a task line.
    private func openTask(under c: BoxNode) -> Bool {
        HiddenTasks.openTask(under: c.content, children: { $0.content }, taskId: { $0.type == "taskRef" ? $0.string("taskId") : nil }) { id in
            guard case .shown(_, false, _)? = tasks[id] else { return false }
            return !(decor[id]?.hiddenDone ?? false)
        }
    }

    static let object = "\u{FFFC}"
    /// Phones: task lines show only the checklist count, due chip, the Add checklist icon and open (LOOK.md 2.4).
    static var phoneChips = false
    /// List indent: 1.6 em.
    static let listIndent: CGFloat = 25.6
    /// CSS puts half the leading above the text; TextKit puts it all above. The baseline is raised
    /// by (line height − font height) / this.
    static let baselineDivisor: CGFloat = 2

    private struct Context {
        var left: CGFloat = 0
        var right: CGFloat = 0
        var marker: BoxMarker.Kind?
        var color: PlatformColor?
        var checked = false
        var hidden = false
        var bulletDepth = 0
    }

    private final class Output {
        let string = NSMutableAttributedString()
        var markers: [BoxMarker] = []
        var decorations: [BoxDecoration] = []
        var taskTitles: [BoxTaskTitle] = []
        var media: [BoxMedia] = []
        var hiddenTasks: [String] = []
        var lastStyle: NSParagraphStyle?
        var lastLineEmpty = true
        var lines = 0
        /// Collapsing margins waiting for the next line (CSS: the larger wins).
        var pendingTop: CGFloat = 0
        var pendingBottom: CGFloat = 0
        /// Padding of closed blocks (added below the last line) and of opened ones (added above the next).
        var addAfter: CGFloat = 0
        var addBefore: CGFloat = 0
        /// Spacing already settled (padding of an opened callout, a table's height): added as is.
        var base: CGFloat = 0
        /// The previous line's half-leading (CSS puts it below the text).
        var prevHalf: CGFloat = 0
        /// The last line's space above its text in its line (CSS) and from its text's bottom to its line's bottom, for
        /// block backgrounds drawn around the text.
        var lastHalf: CGFloat = 0
        var below: CGFloat = 0
        var topMargin: CGFloat = 0
        /// The spacing above the next line, inside a just-opened padded block (for its background).
        var capture = false
        var captured: CGFloat = 0

        /// Settle the collapsed margins so far and add `pad` (a block's own padding starts here).
        func flush(pad: CGFloat) {
            base += addAfter + max(pendingTop, pendingBottom) + addBefore + pad
            addAfter = 0
            pendingTop = 0
            pendingBottom = 0
            addBefore = 0
        }
    }

    func render(_ doc: BoxNode) -> BoxRendering {
        let out = Output()
        blocks(doc, Context(), out)
        let length = out.string.length
        if out.lines == 0 || out.lastLineEmpty {
            var attrs: [NSAttributedString.Key: Any] = [.font: font(bodySize)]
            if let style = out.lastStyle { attrs[.paragraphStyle] = style }
            out.string.append(NSAttributedString(string: "\u{200B}", attributes: attrs))
        }
        let blank = doc.content.isEmpty || (doc.content.count == 1 && doc.content[0].type == "paragraph" && doc.content[0].content.isEmpty)
        return BoxRendering(string: out.string, markers: out.markers, decorations: out.decorations, length: length, topMargin: out.topMargin,
                            bottomMargin: max(out.pendingBottom, 0) + out.addAfter - out.prevHalf, taskTitles: out.taskTitles, blank: blank, media: out.media, hiddenTasks: out.hiddenTasks)
    }

    // MARK: Blocks (the same walk as nv-editor's `ViewText::blocks`)

    private func blocks(_ node: BoxNode, _ ctx: Context, _ out: Output) {
        for (i, c) in node.content.enumerated() {
            var cx = ctx
            if i > 0 { cx.marker = nil } // a list item's marker goes on its first block only
            block(c, cx, out)
        }
    }

    /// CSS margins (top, bottom) of a block at 16 pt.
    private func margins(_ c: BoxNode) -> (CGFloat, CGFloat) {
        if ruled { return (0, 0) }
        switch c.type {
        case "heading":
            switch Int(c.number("level") ?? 1) {
            case 1: return (33.6, bodySize > 16 ? 3.9 : 8.4)
            case 2: return (23.76, bodySize > 16 ? 0 : 5.4)
            default: return (17.92, 3.58)
            }
        case "bulletList", "orderedList", "taskList": return (4.8, 4.8)
        case "blockquote", "callout", "codeBlock", "image": return (9.6, 9.6)
        case "table": return (12.8, 12.8)
        case "fileAttachment": return (6.4, 6.4)
        default: return (0, 0)
        }
    }

    private func open(_ c: BoxNode, _ out: Output, _ ctx: Context) {
        guard !ctx.hidden else { return }
        let (top, _) = margins(c)
        out.pendingTop = max(out.pendingTop, top)
    }

    private func close(_ c: BoxNode, _ out: Output, _ ctx: Context) {
        guard !ctx.hidden else { return }
        let (_, bottom) = margins(c)
        out.pendingBottom = max(out.pendingBottom, bottom)
    }

    private func block(_ c: BoxNode, _ ctx: Context, _ out: Output) {
        var inner = ctx
        inner.marker = nil
        open(c, out, ctx)
        defer { close(c, out, ctx) }
        if BoxNode.textblocks.contains(c.type) {
            textblock(c, ctx, out)
            return
        }
        if BoxNode.leafBlocks.contains(c.type) {
            leaf(c, ctx, out)
            return
        }
        switch c.type {
        case "bulletList":
            var cx = ctx
            cx.bulletDepth += 1
            let bullet = (cx.bulletDepth - 1) % 3
            for item in c.content { block(item, with(cx, marker: .bullet(bullet)), out) }
        case "orderedList":
            let start = Int(c.number("start") ?? 1)
            var cx = ctx
            cx.bulletDepth += 1
            for (i, item) in c.content.enumerated() {
                let marker: String
                if let markers = c.markers, i < markers.count {
                    marker = markers[i]
                } else {
                    let m = listMarker(listType: c.string("type"), n: Int64(start + i))
                    marker = m + ((c.bool("paren") ?? false) ? ")" : ".")
                }
                block(item, with(cx, marker: .text(markerText(marker))), out)
            }
        case "taskList":
            for item in c.content {
                var cx = ctx
                cx.checked = item.bool("checked") ?? false
                cx.marker = .checkbox(cx.checked)
                block(item, cx, out)
            }
        case "listItem":
            var cx = ctx
            cx.left += Self.listIndent
            blocks(c, cx, out)
        case "taskItem":
            // Checklist: padding-left 0.2 em, a 15 pt box, gap 8.
            var cx = ctx
            cx.left += 3.2 + 15 + 8
            blocks(c, cx, out)
        case "taskRef":
            taskRef(c, ctx, out)
        case "blockquote":
            var cx = inner
            cx.left += 3 + 16
            cx.color = palette.text2
            let from = out.string.length + (out.lines > 0 ? 1 : 0)
            blocks(c, cx, out)
            out.decorations.append(BoxDecoration(kind: .quote, from: from, to: out.string.length, left: ctx.left, right: ctx.right,
                                                 topPad: 5.6, bottomPad: 5.6))
        case "callout":
            var cx = inner
            cx.left += 1 + 12 + 28 + 10
            cx.right += 1 + 14
            let from = out.string.length + (out.lines > 0 ? 1 : 0)
            // On rule lines its padding takes no room (the web draws its border as an inset shadow), so its text stays on them.
            let pad: CGFloat = ruled ? 0 : 13
            if !ctx.hidden {
                out.flush(pad: pad)
                out.capture = true
            }
            blocks(c, cx, out)
            var bottomPad: CGFloat = pad
            if !ctx.hidden {
                let tail = out.pendingBottom + out.addAfter
                bottomPad = pad + tail + out.below
                out.addAfter = tail + pad
                out.pendingBottom = 0
            }
            var d = BoxDecoration(kind: .callout(emoji: c.string("emoji").flatMap { $0.isEmpty ? nil : $0 } ?? "💡"),
                                  from: from, to: out.string.length, left: ctx.left, right: ctx.right)
            d.topPad = pad + out.captured
            d.bottomPad = bottomPad
            out.decorations.append(d)
        case "details":
            let isOpen = c.bool("open") ?? false
            for part in c.content {
                var cx = inner
                if part.type == "detailsSummary" {
                    cx.left += 26
                    cx.marker = .toggle(isOpen)
                } else {
                    cx.left += 26
                    if !isOpen { cx.hidden = true }
                }
                block(part, cx, out)
            }
        case "detailsContent":
            blocks(c, inner, out)
        case "table" where !ctx.hidden:
            // TextKit 2 can't set paragraphs side by side: the table is drawn in the space above
            // its cell lines, which are kept (for the view text's offsets) but hidden.
            let rows = c.content.map { row in row.content.map { cell in (plainText(cell), cell.type == "tableHeader") } }
            // Cells wrap inside their column: a row is 40.2 for one line, 27.2 more for each further line.
            let cols = max(rows.map(\.count).max() ?? 1, 1)
            // The stored column widths (prosemirror-tables' `colwidth` on a cell: one entry per column it spans).
            var fixed = [CGFloat](repeating: 0, count: cols)
            for row in c.content {
                for (j, cell) in row.content.enumerated() where j < cols && fixed[j] == 0 {
                    if let w = (cell.attrs["colwidth"] as? [Any])?.first.flatMap({ $0 as? NSNumber })?.doubleValue, w > 0 { fixed[j] = CGFloat(w) }
                }
            }
            let colWs = TableColumns.widths(total: max(width - ctx.left - ctx.right, 20), cols: cols, fixed: fixed)
            let heights: [CGFloat] = rows.map { row in
                var lines = 1
                for (j, cell) in row.enumerated() {
                    let colW = colWs[min(j, cols - 1)]
                    let a = Self.cellText(cell.0, header: cell.1, color: palette.text)
                    let h = a.boundingRect(with: CGSize(width: max(colW - 20, 10), height: .greatestFiniteMagnitude), options: .usesLineFragmentOrigin, context: nil).height
                    lines = max(lines, Int(((h + Self.cellLeading) / 27.2).rounded()))
                }
                // On rule lines one unit per line, no cell padding (the web's `.has-rules` td).
                return ruled ? CGFloat(lines) * Self.unit : 40.2 + CGFloat(lines - 1) * 27.2
            }
            // The bottom border takes no room on rule lines (drawn over the last row), so the rows stay whole units.
            let height = heights.reduce(0, +) + (ruled ? 0 : 1)
            out.flush(pad: height)
            var cx = inner
            cx.hidden = true
            let from = out.string.length + (out.lines > 0 ? 1 : 0)
            blocks(c, cx, out)
            var d = BoxDecoration(kind: .table(rows: rows, heights: heights, fixed: fixed), from: from, to: out.string.length, left: ctx.left, right: ctx.right)
            d.topPad = height
            d.ruled = ruled
            out.decorations.append(d)
        default:
            // table, rows, unknown nodes: their blocks, one line each.
            blocks(c, inner, out)
        }
    }

    /// Where a cell's text starts below the top of its row: the cell padding (6.5) and half the leading of a 27.2 line, or
    /// on rule lines (no padding) half the leading of a unit, so the text sits on the page's lines.
    static func cellTextTop(header: Bool, ruled: Bool) -> CGFloat {
        let natural = WebType.ui(16, header ? 600 : 400).lineHeight
        return ruled ? (unit - natural) / 2 : 6.5 + (27.2 - natural) / 2
    }

    /// The extra leading that makes wrapped cell lines 27.2 apart (16 pt text, line-height 1.7).
    static var cellLeading: CGFloat { 27.2 - WebType.ui(16, 400).lineHeight }

    /// A table cell's text (wraps inside its column).
    static func cellText(_ text: String, header: Bool, color: PlatformColor) -> NSAttributedString {
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byWordWrapping
        style.lineSpacing = cellLeading
        return NSAttributedString(string: text, attributes: [.font: WebType.ui(16, header ? 600 : 400), .foregroundColor: color, .paragraphStyle: style])
    }

    private func plainText(_ n: BoxNode) -> String {
        if n.type == "text" { return n.text }
        return n.content.map(plainText).joined(separator: n.content.first.map { BoxNode.textblocks.contains($0.type) } == true ? " " : "")
    }

    private func markerText(_ s: String) -> NSAttributedString {
        NSAttributedString(string: s, attributes: [.font: font(bodySize), .foregroundColor: palette.text])
    }

    private func leaf(_ c: BoxNode, _ ctx: Context, _ out: Output) {
        let avail = max(width - ctx.left - ctx.right, 40)
        switch c.type {
        case "horizontalRule":
            let h: CGFloat = 22.4 * 2 + 1
            let image = Self.image(CGSize(width: avail, height: h)) { _ in
                palette.border.setFill()
                platformFill(CGRect(x: 0, y: 22.4, width: avail, height: 1))
            }
            leafLine(attachment(image, height: h), ctx, out, height: h)
        case "image":
            let (image, size, src) = imageNode(c, avail: avail)
            let offset = out.string.length + (out.lines > 0 ? 1 : 0)
            if !ctx.hidden {
                out.media.append(BoxMedia(kind: .image, offset: offset, x: ctx.left, size: size, src: src, name: c.string("alt") ?? "", mime: "", bytes: 0))
            }
            leafLine(attachment(image, height: size.height), ctx, out, height: size.height)
        default:
            let width = min(avail, 520)
            let image = fileCard(c, width: width)
            let offset = out.string.length + (out.lines > 0 ? 1 : 0)
            if !ctx.hidden {
                out.media.append(BoxMedia(kind: .file, offset: offset, x: ctx.left, size: image.size, src: c.string("url") ?? "", name: c.string("name") ?? "file",
                                          mime: c.string("mime") ?? "", bytes: c.number("size") ?? 0))
            }
            leafLine(attachment(image, height: image.size.height), ctx, out, height: image.size.height)
        }
    }

    /// A line of 16 pt text: 1.7 em, or one unit on rule lines.
    private var bodyLine: CGFloat { ruled ? Self.unit : bodySize * 1.7 }

    /// `h` rounded up to whole units.
    static func toUnit(_ h: CGFloat) -> CGFloat { (h / unit - 0.02).rounded(.up) * unit }

    /// A divider, picture or file card: its own height, and on rule lines the space below it that rounds it up to whole
    /// units (the web's `ruleGrid.ts` bottom margin), so the text after it lands back on the lines.
    private func leafLine(_ text: NSAttributedString, _ ctx: Context, _ out: Output, height: CGFloat) {
        line(text, ctx, out, lineHeight: height, raise: false)
        if ruled, !ctx.hidden { out.addAfter += Self.toUnit(height) - height }
    }

    /// An image node as the web draws it (`img` with max-width 100%, height auto, radius 8): its own width (or its natural
    /// one) capped to the box, the picture's own aspect. While it loads, or when it can't, a placeholder of the saved size.
    private func imageNode(_ c: BoxNode, avail: CGFloat) -> (PlatformImage, CGSize, String) {
        let src = c.string("src") ?? ""
        let attrW = c.number("width").flatMap { $0 > 0 ? $0 : nil }
        let attrH = c.number("height").flatMap { $0 > 0 ? $0 : nil }
        let state: MediaCache.State = src.isEmpty ? .failed : MediaCache.shared.state(src)
        if case let .ready(picture, natural) = state, natural.width > 0, natural.height > 0 {
            let w = max(min(attrW ?? natural.width, avail), 1)
            let size = CGSize(width: w, height: (w * natural.height / natural.width).rounded())
            let image = Self.image(size) { _ in
                PlatformPath(roundedRect: CGRect(origin: .zero, size: size), cornerRadius: 8).addClip()
                picture.paint(in: CGRect(origin: .zero, size: size))
            }
            return (image, size, src)
        }
        let w = max(min(attrW ?? 320, avail), 60)
        var h = w * 0.6
        if let attrW, let attrH { h = w * attrH / attrW }
        let size = CGSize(width: w, height: max(h.rounded(), 40))
        var failed = false
        if case .failed = state { failed = true }
        let p = palette
        let alt = c.string("alt") ?? ""
        let label = NSAttributedString(string: failed ? (alt.isEmpty ? "Image can’t be shown" : alt) : "",
                                       attributes: [.font: WebType.ui(13), .foregroundColor: p.textMuted])
        let image = Self.image(size) { _ in
            let box = PlatformPath(roundedRect: CGRect(x: 0.5, y: 0.5, width: size.width - 1, height: size.height - 1), cornerRadius: 8)
            p.bgSubtle.setFill()
            box.fill()
            p.border.setStroke()
            box.lineWidth = 1
            box.stroke()
            let glyph = PlatformImage.lucide("image", size: 22, color: p.textMuted)
            if failed {
                let tw = min(label.size().width, size.width - 24)
                glyph?.paint(at: CGPoint(x: (size.width - 22) / 2, y: size.height / 2 - 24))
                label.draw(in: CGRect(x: (size.width - tw) / 2, y: size.height / 2 + 6, width: tw + 1, height: 18))
            } else {
                glyph?.paint(at: CGPoint(x: (size.width - 22) / 2, y: (size.height - 22) / 2))
            }
        }
        return (image, size, src)
    }

    private func taskRef(_ c: BoxNode, _ ctx: Context, _ out: Output) {
        let id = c.string("taskId") ?? ""
        let avail = max(width - ctx.left - ctx.right, 60)
        let image: PlatformImage
        var titleWidth: CGFloat?
        var chips: [BoxTaskChip] = []
        var done = false
        switch tasks[id] {
        case let .shown(title, isDone, due)?:
            done = isDone
            let row = taskRow(title: title, done: isDone, due: due, decor: decor[id], width: avail)
            image = row.image
            titleWidth = row.titleWidth
            chips = row.chips
        default:
            image = missingTask(width: avail)
        }
        var lineCtx = ctx
        // "Show completed tasks" off for the page (the Task menu): a completed line and its notes are hidden, unless an
        // open task is under it.
        let hideLine = (decor[id]?.hiddenDone ?? false) && !openTask(under: c)
        if hideLine {
            lineCtx.hidden = true
            out.hiddenTasks.append(id)
        }
        let folded = Self.collapsedTasks.contains(id)
        if !c.content.isEmpty && tasks[id] != nil && tasks[id] != .hidden { lineCtx.marker = .fold(collapsed: folded, taskId: id) }
        // Task rows sat about 11 pt higher in their line than the web's (chips over the heading above).
        // On rule lines the row takes one unit (the web's `.task-ref-inner` min-height), drawn centred on it.
        let rowLine = ruled ? Self.unit : image.size.height
        let drop = (titleWidth == nil ? 0 : 11) + (image.size.height - rowLine) / 2
        line(attachment(image, height: image.size.height, drop: drop), lineCtx, out, lineHeight: rowLine, raise: false)
        if let titleWidth, !lineCtx.hidden { out.taskTitles.append(BoxTaskTitle(offset: out.string.length - 1, id: id, x: ctx.left + 26, width: titleWidth, chips: chips)) }
        guard !c.content.isEmpty else { return }
        var notes = ctx
        notes.marker = nil
        notes.left += 38
        if tasks[id] == nil || tasks[id] == .hidden || folded || hideLine { notes.hidden = true }
        let from = out.string.length + 1
        blocks(c, notes, out)
        // Hidden notes (missing task, folded) draw no guide line (it showed as a dot in the gutter).
        if !notes.hidden {
            out.decorations.append(BoxDecoration(kind: .guide(done: done), from: from, to: out.string.length, left: ctx.left + 26, right: ctx.right))
        }
    }

    private func textblock(_ c: BoxNode, _ ctx: Context, _ out: Output) {
        switch c.type {
        case "heading":
            let level = Int(c.number("level") ?? 1)
            let size: CGFloat = ([1: 28, 2: 21.6, 3: 17.92][level] ?? 16) * bodySize / 16 * (level == 1 && bodySize > 16 ? 1.045 : 1)
            let lh: CGFloat = [1: 1.3, 2: 1.35, 3: 1.7][level] ?? 1.7
            let text = NSMutableAttributedString(attributedString: inline(c.content, size: size, weight: 700, ctx: ctx))
            let kern: CGFloat = level == 1 ? -0.02 * size : level == 2 ? -0.01 * size : 0
            if kern != 0 { text.addAttribute(.kern, value: kern, range: NSRange(location: 0, length: text.length)) }
            if ruled {
                // One unit of line; the web's padding (h1 24, h2 26, h3 28; at the top of the box h1 −4, h2 −2) sets the text
                // on the second unit, and the rest of the unit goes below it.
                let lift: CGFloat = level == 1 ? 4 : level == 2 ? 2 : 0
                if !ctx.hidden { out.base += out.lines == 0 ? -lift : Self.unit - lift }
                line(text, ctx, out, lineHeight: Self.unit, font: font(size, weight: 700))
                if !ctx.hidden { out.addAfter += lift }
                return
            }
            line(text, ctx, out, lineHeight: size * lh, font: font(size, weight: 700))
        case "codeBlock":
            var cx = ctx
            let from = out.string.length + (out.lines > 0 ? 1 : 0)
            cx.left += 15
            cx.right += 15
            // On rule lines: its bar takes one unit and its lines one unit each, no padding below (the web's `pre` there).
            let topPad: CGFloat = ruled ? Self.unit : 35
            let bottomPad: CGFloat = ruled ? 0 : 13
            if !ctx.hidden { out.flush(pad: topPad) }
            let code = NSMutableAttributedString(attributedString: inline(c.content, size: 13.5, mono: true, ctx: cx))
            CodeHighlight.apply(code, language: c.string("language"), dark: palette.isDark)
            line(code, cx, out, lineHeight: ruled ? Self.unit : 13.5 * 1.7, font: WebType.mono(13.5))
            if !ctx.hidden { out.addAfter += bottomPad }
            var d = BoxDecoration(kind: .code(language: c.string("language") ?? ""), from: from, to: out.string.length,
                                  left: ctx.left, right: ctx.right)
            d.topPad = topPad + out.lastHalf
            d.bottomPad = bottomPad + out.below
            out.decorations.append(d)
        case "detailsSummary":
            line(inline(c.content, size: bodySize, weight: 500, ctx: ctx), ctx, out, lineHeight: bodyLine)
        default:
            line(inline(c.content, size: bodySize, ctx: ctx), ctx, out, lineHeight: bodyLine)
        }
    }

    // MARK: Lines

    private func with(_ ctx: Context, marker: BoxMarker.Kind) -> Context {
        var c = ctx
        c.marker = marker
        return c
    }

    /// Append one line: `\n` before it (with the previous line's style), the text with its
    /// paragraph style (fixed line height, indents, the collapsed spacing above it).
    private func line(_ text: NSAttributedString, _ ctx: Context, _ out: Output, lineHeight: CGFloat, font lineFont: PlatformFont? = nil, raise: Bool = true) {
        let style = NSMutableParagraphStyle()
        var lowered: CGFloat = 0
        let f = lineFont ?? font(bodySize)
        // CSS line-height: the leading is split above and below the text. TextKit gets the natural
        // line height, the half-leading as spacing before/after, and the full leading between wrapped lines.
        // On rule lines (`fixed`) every line must be exactly `lineHeight` apart, and TextKit 2's own height of a line is not
        // the font's `lineHeight` (the lines came out 27.2 apart instead of 28 and drifted off the rules), so the space above
        // and between lines comes from what TextKit itself does with this font (`TextKitLine`): the baseline lands where CSS
        // puts it (half the leading above the font's ascent) and the next line one `lineHeight` further down.
        // TextKit 2 puts a paragraph's lineSpacing (and its spacing before) above each of its lines, never below, and none
        // above the container's first line: so the gap is part of the space above this line, and nothing of it sits below.
        let fixed = ruled && raise && !ctx.hidden
        var half: CGFloat = (raise && !ctx.hidden) ? max(lineHeight - f.lineHeight, 0) / 2 : 0
        var gap = half * 2
        var carry = half
        var below = half
        var above: CGFloat = 0
        if fixed {
            let m = TextKitLine.metrics(f)
            let baseline = (lineHeight - f.lineHeight) / 2 + f.ascender
            // The text's top (TextKit's line top) below the top of its band, the gap that makes wrapped lines one band apart,
            // and how far the text reaches past the bottom of its band (negative: it ends above it).
            half = baseline - m.ascent
            gap = max((lineHeight - m.pitch) / m.gain, 0)
            carry = half + m.pitch - lineHeight
            below = -carry
            if out.lines > 0 { above = gap * m.gain }
        }
        let inner = out.addAfter + max(out.pendingTop, out.pendingBottom) + out.addBefore
        if out.capture {
            out.captured = inner + half
            out.capture = false
        }
        var spacing = out.base + inner
        if out.lines == 0 {
            out.topMargin = spacing + half
            spacing = 0
        } else if fixed {
            // From the previous text's bottom (`prevHalf` past its band) to this text's top (`half` into its band), less the
            // gap TextKit adds above the line itself. It may be negative (a heading's descender reaches further down than a
            // body line's gap reaches up): TextKit adds it to the gap, which stays larger.
            spacing = max(spacing + half - out.prevHalf - above, -above)
        } else {
            // The previous line's lineSpacing (its full leading) already sits below it: CSS wants
            // half of it there and this line's half above, so the difference goes before this line.
            spacing = max(spacing + half - out.prevHalf, 0)
        }
        out.pendingTop = 0
        out.pendingBottom = 0
        out.addAfter = 0
        out.addBefore = 0
        out.base = 0
        if ctx.hidden {
            style.minimumLineHeight = 0.01
            style.maximumLineHeight = 0.01
        } else if !raise {
            style.minimumLineHeight = lineHeight
            style.maximumLineHeight = lineHeight
        } else if fixed {
            // Laid out at its own height (above).
        } else if lineHeight < f.lineHeight {
            // Text taller than its line (an h1 on rule lines): CSS centres it, overflowing both ways; TextKit keeps the
            // descender in the line, so the text is lowered by half the overflow.
            style.minimumLineHeight = lineHeight
            style.maximumLineHeight = lineHeight
            lowered = (f.lineHeight - lineHeight) / 2
        }
        style.lineSpacing = gap
        style.paragraphSpacingBefore = spacing
        style.firstLineHeadIndent = ctx.left
        style.headIndent = ctx.left
        if ctx.right > 0 { style.tailIndent = -ctx.right }
        if out.lines > 0 {
            var attrs: [NSAttributedString.Key: Any] = [.font: font(bodySize)]
            if let last = out.lastStyle { attrs[.paragraphStyle] = last }
            out.string.append(NSAttributedString(string: "\n", attributes: attrs))
        }
        let start = out.string.length
        let line = NSMutableAttributedString(attributedString: text)
        let all = NSRange(location: 0, length: line.length)
        line.addAttribute(.paragraphStyle, value: style, range: all)
        if lowered > 0 { line.addAttribute(.baselineOffset, value: -lowered, range: all) }
        if ctx.hidden {
            line.addAttribute(.foregroundColor, value: PlatformColor.clear, range: all)
            line.addAttribute(.font, value: font(1), range: all)
            line.removeAttribute(.attachment, range: all)
        }
        out.string.append(line)
        if let marker = ctx.marker, !ctx.hidden {
            out.markers.append(BoxMarker(offset: start, kind: marker, x: ctx.left))
        }
        out.prevHalf = carry
        out.lastHalf = half
        out.below = below
        out.lastStyle = style
        out.lastLineEmpty = line.length == 0
        out.lines += 1
    }

    /// One U+FFFC drawn as `image`, sitting at the top of a line as tall as the image.
    private func attachment(_ image: PlatformImage, height: CGFloat, drop: CGFloat = 0) -> NSAttributedString {
        let a = NSTextAttachment.drawing(image)
        let body = font(bodySize)
        a.bounds = CGRect(x: 0, y: body.descender - drop, width: image.size.width, height: height)
        let s = NSMutableAttributedString(attributedString: NSAttributedString(attachment: a))
        s.addAttribute(.font, value: body, range: NSRange(location: 0, length: s.length))
        return s
    }

    /// An inline atom (mention, page link): a pill image on the baseline.
    private func inlineAttachment(_ image: PlatformImage, size: CGFloat) -> NSAttributedString {
        let a = NSTextAttachment.drawing(image)
        let f = font(size)
        a.bounds = CGRect(x: 0, y: f.descender - 1, width: image.size.width, height: image.size.height)
        let s = NSMutableAttributedString(attributedString: NSAttributedString(attachment: a))
        s.addAttribute(.font, value: f, range: NSRange(location: 0, length: s.length))
        return s
    }

    static func image(_ size: CGSize, _ draw: @escaping (CGContext) -> Void) -> PlatformImage {
        PlatformImage.render(CGSize(width: max(size.width, 1), height: max(size.height, 1)), draw)
    }

    // MARK: Task rows (TaskRef.tsx, LOOK.md 2.4)

    private func taskRow(title: String, done: Bool, due: String?, decor d: TaskDecor?, width: CGFloat) -> (image: PlatformImage, titleWidth: CGFloat, chips: [BoxTaskChip]) {
        let p = palette
        let rowHeight: CGFloat = 34
        let phone = Self.phoneChips
        // Phones draw the chips a little larger (28 pt, not 22) so they are easier to hit; Mac and iPad stay as the web.
        let k: CGFloat = phone ? 28.0 / 22.0 : 1
        let ch: CGFloat = 22 * k
        let icon: CGFloat = 13 * k
        let chipFont = WebType.ui(phone ? 12.5 : 11.5, 500)
        // Meta chips, right to left: open, Add checklist, assignee, due, priority, checklist count.
        var items: [(width: CGFloat, kind: BoxTaskChip.Kind, draw: (CGFloat) -> Void)] = []
        let chipY: CGFloat = (rowHeight - ch) / 2
        let iconY: CGFloat = chipY + 4.5 * k
        func chip(_ w: CGFloat, _ x: CGFloat) {
            p.bgHover.setFill()
            PlatformPath(roundedRect: CGRect(x: x, y: chipY, width: w, height: ch), cornerRadius: 6).fill()
        }
        // The line menu (cut, copy, link, select, break free …) and "Add subtask" (top-level tasks), as the web's TaskRef.
        items.append((24 * k, .more, { x in PlatformImage.lucide("ellipsis", size: icon, color: p.text2)?.paint(at: CGPoint(x: x + 5.5 * k, y: iconY)) }))
        items.append((24 * k, .open, { x in PlatformImage.lucide("maximize-2", size: icon, color: p.text2)?.paint(at: CGPoint(x: x + 5.5 * k, y: iconY)) }))
        // Phones leave it out (the task panel has Subtasks; the web hides it below 760 px).
        if !(d?.subtask ?? false) && !phone {
            items.append((24 * k, .addSubtask, { x in PlatformImage.lucide("list-tree", size: icon, color: p.text2)?.paint(at: CGPoint(x: x + 5.5 * k, y: iconY)) }))
        }
        let add = NSAttributedString(string: phone ? "" : "Add checklist", attributes: [.font: chipFont, .foregroundColor: p.text2])
        let addTextWidth: CGFloat = add.size().width
        let addW: CGFloat = 25 * k + addTextWidth
        items.append((addW, .addChecklist, { x in
            PlatformImage.lucide("list-plus", size: icon, color: p.text2)?.paint(at: CGPoint(x: x + 4 * k, y: iconY))
            add.draw(at: CGPoint(x: x + 21, y: chipY + (ch - chipFont.lineHeight) / 2))
        }))
        // Tags sit between the assignee and the Add checklist button (docs/design/task-tags-on-pages.md); not on phones.
        if !phone, let tags = d?.tags, !tags.shown.isEmpty { items.append(tagsItem(tags, chipY: chipY)) }
        if phone {
            // no assignee on phones
        } else if let name = d?.assignee, let color = d?.assigneeColor {
            let ini = NSAttributedString(string: initials(name), attributes: [.font: WebType.ui(8.4, 600), .foregroundColor: color.initialsColor])
            items.append((20, .assignee, { x in
                color.setFill()
                PlatformPath(ovalIn: CGRect(x: x, y: chipY + 1, width: 20, height: 20)).fill()
                let s = ini.size()
                ini.draw(at: CGPoint(x: x + (20 - s.width) / 2, y: chipY + 1 + (20 - s.height) / 2))
            }))
        } else if d?.someoneElse == true {
            items.append((20, .assignee, { x in
                let circle = PlatformPath(ovalIn: CGRect(x: x + 0.5, y: chipY + 1.5, width: 19, height: 19))
                p.bgActive.setFill()
                circle.fill()
                p.borderStrong.setStroke()
                circle.lineWidth = 1
                circle.stroke()
                PlatformImage.lucide("user-round", size: 12, color: p.textMuted)?.paint(at: CGPoint(x: x + 4, y: chipY + 5))
            }))
        } else {
            items.append((20, .assignee, { x in
                p.borderStrong.setStroke()
                let path = PlatformPath(ovalIn: CGRect(x: x + 0.75, y: chipY + 1.75, width: 18.5, height: 18.5))
                path.lineWidth = 1.5
                path.dash(3, 2)
                path.stroke()
            }))
        }
        let dueText = Due.words(due).map { NSAttributedString(string: $0, attributes: [.font: chipFont, .foregroundColor: Due.tone(due, p)]) }
        let dueTextWidth: CGFloat = dueText?.size().width ?? 0
        let dueW: CGFloat = dueText == nil ? 26 * k : 31 * k + dueTextWidth
        items.append((dueW, .due, { x in
            chip(dueW, x)
            let tone = dueText == nil ? p.text2 : Due.tone(due, p)
            PlatformImage.lucide("calendar-days", size: icon, color: tone)?.paint(at: CGPoint(x: x + (dueText == nil ? 6.5 : 7) * k, y: iconY))
            dueText?.draw(at: CGPoint(x: x + 24 * k, y: chipY + (ch - chipFont.lineHeight) / 2))
        }))
        let priority = d?.priority ?? 4
        if !phone || priority < 4 { items.append((26 * k, .priority, { x in
            chip(26 * k, x)
            if priority < 4 {
                PlatformImage.lucide("flag-filled", size: icon, color: priorityColor(priority, p))?.paint(at: CGPoint(x: x + 6.5 * k, y: iconY))
            } else {
                PlatformImage.lucide("flag", size: icon, color: p.text2)?.paint(at: CGPoint(x: x + 6.5 * k, y: iconY))
            }
        })) }
        if let list = d?.checklist {
            let complete = list.done >= list.total
            let t = NSAttributedString(string: "\(list.done)/\(list.total)", attributes: [.font: chipFont, .foregroundColor: complete ? p.success : p.text2])
            let tWidth: CGFloat = t.size().width
            let w: CGFloat = 30 * k + tWidth
            items.append((w, .checklist, { x in
                chip(w, x)
                PlatformImage.lucide("square-check", size: 12 * k, color: complete ? p.success : p.text2)?.paint(at: CGPoint(x: x + 7 * k, y: chipY + 5 * k))
                t.draw(at: CGPoint(x: x + 23 * k, y: chipY + (ch - chipFont.lineHeight) / 2))
            }))
        }
        var metaWidth: CGFloat = CGFloat(items.count - 1) * 4
        for item in items { metaWidth += item.width }
        // A box too narrow for every chip: Add subtask goes first, then the "Add checklist" word (its icon stays), so the
        // open and ⋯ chips stay inside the box (Mac audit 85).
        if 34 + metaWidth > width - 6, let i = items.firstIndex(where: { $0.kind == .addSubtask }) {
            metaWidth -= items[i].width + 4
            items.remove(at: i)
        }
        if 34 + metaWidth > width - 6, !phone, let i = items.firstIndex(where: { $0.kind == .addChecklist }) {
            let w: CGFloat = 24 * k
            metaWidth -= items[i].width - w
            items[i] = (w, .addChecklist, { x in
                PlatformImage.lucide("list-plus", size: icon, color: p.text2)?.paint(at: CGPoint(x: x + 5.5 * k, y: iconY))
            })
        }
        let titleX: CGFloat = 26
        let titleWidth: CGFloat = width - 14 - metaWidth - titleX
        // A box too narrow for the chips lets them run past its edge, 34 pt from the circle's left, as the web does.
        let rowStart = max(width - 6, 34 + metaWidth)
        var chips: [BoxTaskChip] = []
        var cx = rowStart
        for item in items {
            cx -= item.width
            chips.append(BoxTaskChip(kind: item.kind, x: cx, width: item.width))
            cx -= 4
        }
        let cut = d?.cut ?? false, picked = d?.picked ?? false, flash = d?.flash ?? 0, selecting = d?.selecting ?? false
        let image = Self.image(CGSize(width: rowStart + 6, height: rowHeight)) { ctx in
            // Gone to from the Tasks view: a yellow wash that fades (`.task-ref.flash`, rgba(250, 204, 21, 0.35)).
            if flash > 0 {
                PlatformColor(red: 250 / 255, green: 204 / 255, blue: 21 / 255, alpha: 0.35 * flash).setFill()
                PlatformPath(roundedRect: CGRect(x: 0, y: 1, width: rowStart + 6, height: rowHeight - 2), cornerRadius: 6).fill()
            }
            // Picked for the bulk bar: the accent wash and a 3 pt bar on the left (`.task-ref.is-picked`); in select mode the wash
            // inside the card's outline.
            if picked {
                p.accentSoft.setFill()
                PlatformPath(roundedRect: CGRect(x: 0, y: 1, width: rowStart + 6, height: rowHeight - 2), cornerRadius: 6).fill()
                if !selecting {
                    p.accent.setFill()
                    PlatformPath(rect: CGRect(x: 0, y: 1, width: 3, height: rowHeight - 2)).fill()
                }
            }
            // Select mode (Devon's task-row spec, 2026-12-10): every line is a selectable card, a rounded 2 pt accent outline
            // around the whole line.
            if selecting {
                p.accent.setStroke()
                let outline = PlatformPath(roundedRect: CGRect(x: 1, y: 2, width: rowStart + 4, height: rowHeight - 4), cornerRadius: 7)
                outline.lineWidth = 2
                outline.stroke()
            }
            // Cut: faded with a dashed outline until pasted (`.task-ref.is-cut`).
            if cut {
                p.textMuted.setStroke()
                let outline = PlatformPath(roundedRect: CGRect(x: 0.75, y: 1.75, width: rowStart + 4.5, height: rowHeight - 3.5), cornerRadius: 6)
                outline.lineWidth = 1.5
                outline.dash(4, 3)
                outline.stroke()
                ctx.setAlpha(0.45)
            }
            // The circle: 18, 1.6 ring; done: filled with a white check.
            let ring = priorityColor(priority, p)
            let circle = CGRect(x: 0.8, y: 8.8, width: 16.4, height: 16.4)
            // Selection mode (the Task menu's "Select tasks") draws the tick as it is: no select box; a picked line shows the
            // accent wash above, and a click anywhere on the line picks it.
            if done {
                (priority < 4 ? ring : p.textMuted).setFill()
                PlatformPath(ovalIn: circle.insetBy(dx: -0.8, dy: -0.8)).fill()
                PlatformImage.lucide("check", size: 11, color: .white)?.paint(at: CGPoint(x: 3.5, y: 11.5))
            } else {
                if priority < 4 {
                    ring.withAlphaComponent(0.10).setFill()
                    PlatformPath(ovalIn: circle).fill()
                }
                ring.setStroke()
                let path = PlatformPath(ovalIn: circle)
                path.lineWidth = 1.6
                path.stroke()
            }
            if titleWidth > 24 {
                let style = NSMutableParagraphStyle()
                style.lineBreakMode = .byTruncatingTail
                var attrs: [NSAttributedString.Key: Any] = [.font: font(bodySize), .foregroundColor: done ? p.textMuted : p.text, .paragraphStyle: style]
                if done { attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
                NSAttributedString(string: title, attributes: attrs)
                    .draw(in: CGRect(x: titleX, y: 5 + (24 - font(bodySize).lineHeight) / 2, width: titleWidth, height: 24))
            }
            var x = rowStart
            for item in items {
                x -= item.width
                item.draw(x)
                x -= 4
            }
        }
        return (image, titleWidth, chips)
    }

    /// The tag pills of a task line: up to three, then a neutral "+N". Pill: 18 tall, 6 side padding, fully rounded,
    /// 11.5 medium, text 70 % tag colour over the text colour on 16 % tag colour, cut with an ellipsis at 90 wide; the
    /// group is at most 260 wide (the web's `.task-line-tags`).
    private func tagsItem(_ tags: LineTags, chipY: CGFloat) -> (width: CGFloat, kind: BoxTaskChip.Kind, draw: (CGFloat) -> Void) {
        let p = palette
        let font = WebType.ui(11.5, 500)
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingTail
        struct Pill { let text: NSAttributedString; let width: CGFloat; let fill: PlatformColor }
        var pills: [Pill] = []
        func pill(_ label: String, _ ink: PlatformColor, _ fill: PlatformColor) {
            let t = NSAttributedString(string: label, attributes: [.font: font, .foregroundColor: ink, .paragraphStyle: style])
            pills.append(Pill(text: t, width: min(90, ceil(t.size().width) + 12), fill: fill))
        }
        for c in tags.shown {
            let tint = PlatformColor(css: c.color)
            pill(c.name, PlatformColor.mix(tint, 0.7, p.text), tint.withAlphaComponent(0.16))
        }
        if tags.more > 0 { pill("+\(tags.more)", p.textMuted, p.textMuted.withAlphaComponent(0.14)) }
        let total = min(260, pills.reduce(CGFloat(0)) { $0 + $1.width } + CGFloat(pills.count - 1) * 4)
        return (total, BoxTaskChip.Kind.tags, { (x: CGFloat) in
            var px = x
            for pl in pills {
                let w = min(pl.width, x + total - px)
                if w <= 0 { break }
                pl.fill.setFill()
                PlatformPath(roundedRect: CGRect(x: px, y: chipY + 2, width: w, height: 18), cornerRadius: 9).fill()
                pl.text.draw(in: CGRect(x: px + 6, y: chipY + 2 + (18 - font.lineHeight) / 2, width: max(w - 12, 0), height: font.lineHeight))
                px += pl.width + 4
            }
        })
    }

    private func missingTask(width: CGFloat) -> PlatformImage {
        let p = palette
        let text = NSAttributedString(string: "This task was deleted or is not visible to you.",
                                      attributes: [.font: WebType.ui(12.5), .foregroundColor: p.textMuted])
        let remove = NSAttributedString(string: "Remove from page", attributes: [.font: WebType.ui(13, 500), .foregroundColor: p.text2])
        if Self.phoneChips {
            // Phones: the button wraps under the text (the web's flex-wrap), indented 14 from the box.
            return Self.image(CGSize(width: width, height: 70)) { _ in
                PlatformImage.lucide("file-x-corner", size: 15, color: p.textMuted)?.paint(at: CGPoint(x: 4, y: 6))
                text.draw(at: CGPoint(x: 27, y: 6 + (15 - WebType.ui(12.5).lineHeight) / 2 + 1))
                remove.draw(at: CGPoint(x: 14, y: 39 + (15 - WebType.ui(13).lineHeight) / 2 + 1))
            }
        }
        return Self.image(CGSize(width: width, height: 40)) { _ in
            PlatformImage.lucide("file-x-corner", size: 15, color: p.textMuted)?.paint(at: CGPoint(x: 0, y: 6))
            text.draw(at: CGPoint(x: 23, y: 6 + (15 - WebType.ui(12.5).lineHeight) / 2 + 1))
            // On the text's line, as the web's flex row centres them (Mac audit 80).
            remove.draw(at: CGPoint(x: 23 + text.size().width + 18, y: 6 + (15 - WebType.ui(13).lineHeight) / 2 + 1))
        }
    }

    /// The web's file icon by type (`fileIcon` in blocks.tsx).
    static func fileIcon(mime: String, name: String) -> String {
        let ext = name.split(separator: ".").last.map { $0.lowercased() } ?? ""
        let m = mime.lowercased()
        if m.hasPrefix("image/") { return "file-image" }
        if m.hasPrefix("video/") { return "file-play" }
        if m.hasPrefix("audio/") { return "file-headphone" }
        if ["zip", "tar", "gzip", "7z", "rar"].contains(where: { m.contains($0) }) || ["zip", "gz", "7z", "rar", "tar"].contains(ext) { return "file-archive" }
        if ["sheet", "excel", "csv"].contains(where: { m.contains($0) }) || ["xls", "xlsx", "csv", "numbers"].contains(ext) { return "file-spreadsheet" }
        if m.hasPrefix("text/") || ["pdf", "word", "document"].contains(where: { m.contains($0) }) { return "file-text" }
        return "file"
    }

    /// `formatSize` in blocks.tsx.
    static func fileSize(_ n: Double) -> String {
        if n <= 0 { return "" }
        if n < 1024 { return "\(Int(n)) B" }
        if n < 1_048_576 { return "\(Int((n / 1024).rounded())) KB" }
        return String(format: "%.1f MB", n / 1_048_576)
    }

    private func fileCard(_ c: BoxNode, width: CGFloat) -> PlatformImage {
        let p = palette
        let fileName = c.string("name") ?? "File"
        let nameStyle = NSMutableParagraphStyle()
        nameStyle.lineBreakMode = .byTruncatingTail
        let nameFont = font(bodySize, weight: 500)
        let name = NSAttributedString(string: fileName, attributes: [.font: nameFont, .foregroundColor: p.text, .paragraphStyle: nameStyle])
        let size = NSAttributedString(string: Self.fileSize(c.number("size") ?? 0), attributes: [.font: WebType.ui(12), .foregroundColor: p.textMuted])
        let icon = Self.fileIcon(mime: c.string("mime") ?? "", name: fileName)
        let h: CGFloat = 52
        return Self.image(CGSize(width: width, height: h)) { _ in
            let card = PlatformPath(roundedRect: CGRect(x: 0.5, y: 0.5, width: width - 1, height: h - 1), cornerRadius: 8)
            p.bg.setFill()
            card.fill()
            p.border.setStroke()
            card.lineWidth = 1
            card.stroke()
            p.accentSoft.setFill()
            PlatformPath(roundedRect: CGRect(x: 11, y: 9, width: 34, height: 34), cornerRadius: 7).fill()
            PlatformImage.lucide(icon, size: 20, color: p.accent)?.paint(at: CGPoint(x: 18, y: 16))
            let sw = size.size().width
            let nameWidth = max(width - 11 - 28 - 8 - sw - 8 - 55, 20)
            name.draw(in: CGRect(x: 55, y: (h - nameFont.lineHeight) / 2, width: nameWidth, height: ceil(nameFont.lineHeight) + 1))
            size.draw(at: CGPoint(x: width - 11 - 28 - 8 - sw, y: (h - size.size().height) / 2))
            PlatformImage.lucide("download", size: 16, color: p.text2)?.paint(at: CGPoint(x: width - 11 - 22, y: 18))
        }
    }

    // MARK: Inline

    private func inline(_ content: [BoxNode], size: CGFloat, weight: Int = 400, mono: Bool = false, ctx: Context) -> NSAttributedString {
        let out = NSMutableAttributedString()
        for node in content {
            switch node.type {
            case "text":
                out.append(textRun(node, size: size, weight: weight, mono: mono, ctx: ctx))
            case "hardBreak":
                // The engine's view text has `\n` here; U+2028 breaks the line without starting a paragraph.
                out.append(NSAttributedString(string: "\u{2028}", attributes: [.font: font(size)]))
            case "mention":
                let label = node.string("label") ?? ""
                let mine = EditorMarks.selfMentionIds.contains(node.string("id") ?? "")
                out.append(inlineAttachment(pill("@" + label, size: size, fg: mine ? palette.text : palette.accent,
                                                 bg: mine ? PlatformColor(red: 250 / 255, green: 204 / 255, blue: 21 / 255, alpha: 0.35) : palette.accentSoft,
                                                 underline: false), size: size))
            case "pageLink":
                let id = node.string("pageId") ?? ""
                let pillText = NSMutableAttributedString(attributedString: inlineAttachment(pill(pageTitles[id] ?? "Page", size: size, fg: palette.text, bg: .clear, underline: true, icon: "file-text"), size: size))
                if !id.isEmpty { pillText.addAttribute(.nvPageLink, value: id, range: NSRange(location: 0, length: pillText.length)) }
                out.append(pillText)
            case "taskLink":
                // "Copy link" chip (task model): the task's tick and title, no placement (TaskLink.tsx).
                let id = node.string("taskId") ?? ""
                var label = "☐ Task"
                var done = false
                if case let .shown(title, isDone, _)? = tasks[id] {
                    done = isDone
                    label = (isDone ? "☑ " : "☐ ") + (title.isEmpty ? "Untitled task" : title)
                }
                out.append(inlineAttachment(pill(label, size: size * 0.95, fg: done ? palette.textMuted : palette.text, bg: palette.bgSubtle, underline: false), size: size))
            default:
                // Any other inline atom is one U+FFFC in the engine's text.
                out.append(inlineAttachment(pill("◻︎", size: size, fg: palette.textMuted, bg: .clear, underline: false), size: size))
            }
        }
        return out
    }

    /// A mention or page-link pill: padding 0 3, radius 4, weight 500.
    private func pill(_ text: String, size: CGFloat, fg: PlatformColor, bg: PlatformColor, underline: Bool, icon: String? = nil) -> PlatformImage {
        let f = font(size, weight: 500)
        let s = NSAttributedString(string: text, attributes: [.font: f, .foregroundColor: fg])
        let iconW: CGFloat = icon == nil ? 0 : size * 0.95 + 3
        let textWidth: CGFloat = s.size().width
        let w: CGFloat = 6 + iconW + textWidth
        let h: CGFloat = ceil(f.lineHeight) + 2
        return Self.image(CGSize(width: w, height: h)) { _ in
            bg.setFill()
            PlatformPath(roundedRect: CGRect(x: 0, y: 0, width: w, height: h), cornerRadius: 4).fill()
            if let icon {
                PlatformImage.lucide(icon, size: size * 0.95, color: palette.textMuted)?.paint(at: CGPoint(x: 3, y: (h - size * 0.95) / 2))
            }
            s.draw(at: CGPoint(x: 3 + iconW, y: 1))
            if underline {
                palette.borderStrong.setFill()
                platformFill(CGRect(x: 0, y: h - 1, width: w, height: 1))
            }
        }
    }

    private func textRun(_ node: BoxNode, size: CGFloat, weight: Int, mono: Bool, ctx: Context) -> NSAttributedString {
        var w = weight
        var italic = false
        var code = mono
        var attrs: [NSAttributedString.Key: Any] = [.foregroundColor: ctx.color ?? palette.text]
        if ctx.checked {
            attrs[.foregroundColor] = palette.textMuted
            attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
        }
        for mark in node.marks {
            switch mark.type {
            case "bold": w = 700
            case "italic": italic = true
            case "code": code = true
            case "underline": attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            case "strike": attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            case "textStyle":
                if let name = mark.attrs["color"] as? String, let c = palette.textColor(name) { attrs[.foregroundColor] = c }
            case "highlight":
                attrs[.backgroundColor] = palette.highlight(mark.attrs["color"] as? String)
            case "link":
                if let href = mark.attrs["href"] as? String { attrs[.nvHref] = href }
                attrs[.foregroundColor] = palette.accent
                attrs[.underlineStyle] = NSUnderlineStyle.single.rawValue
            case "comment":
                // The anchor of an open thread (`CommentHighlights`): background and a 2 pt line; the thread open in the
                // panel is stronger. A resolved thread's text looks plain.
                let thread = mark.attrs["threadId"] as? String ?? ""
                attrs[.nvThread] = thread
                if !EditorMarks.resolvedThreads.contains(thread) {
                    let active = thread == EditorMarks.activeThread
                    attrs[.backgroundColor] = PlatformColor(red: 250 / 255, green: 204 / 255, blue: 21 / 255, alpha: active ? 0.55 : 0.28)
                    attrs[.underlineStyle] = NSUnderlineStyle.thick.rawValue
                    attrs[.underlineColor] = PlatformColor(red: 234 / 255, green: 179 / 255, blue: 8 / 255, alpha: 0.8)
                }
            default:
                break
            }
        }
        if code && !mono {
            attrs[.font] = WebType.mono(size * 0.88, w)
            if attrs[.backgroundColor] == nil { attrs[.backgroundColor] = palette.bgHover }
        } else {
            attrs[.font] = font(size, weight: w, italic: italic, mono: code)
        }
        return NSAttributedString(string: node.text, attributes: attrs)
    }

    func font(_ size: CGFloat, weight: Int = 400, italic: Bool = false, mono: Bool = false) -> PlatformFont {
        let base: PlatformFont = mono ? WebType.mono(size, weight) : WebType.ui(size, weight)
        return italic ? base.italicVariant(size) : base
    }
}

/// How TextKit 2 itself lays out lines of one font, measured once per font: where the first baseline sits below the top
/// (`ascent`), how far apart two paragraphs' baselines are with no spacing (`pitch`), and how much of a paragraph style's
/// `lineSpacing` that distance gains (`gain`, 1 when TextKit adds it in full). They need not match the font's own metrics
/// (on the Mac, 16 pt lines set from `lineHeight` came out 27.2 apart instead of 28), so text set on the page's rule lines
/// uses these to land exactly one rule apart.
enum TextKitLine {
    struct Metrics {
        var ascent: CGFloat
        var pitch: CGFloat
        var gain: CGFloat
    }

    private static var cache: [String: Metrics] = [:]

    static func metrics(_ font: PlatformFont) -> Metrics {
        let key = "\(font.fontName) \(font.pointSize)"
        if let m = cache[key] { return m }
        let plain = baselines(font, spacing: 0)
        let spaced = baselines(font, spacing: 10)
        var m = Metrics(ascent: font.ascender, pitch: font.lineHeight, gain: 1)
        if plain.count >= 2, spaced.count >= 2 {
            m.ascent = plain[0]
            m.pitch = plain[1] - plain[0]
            let gain = ((spaced[1] - spaced[0]) - m.pitch) / 10
            if gain > 0.1 { m.gain = gain }
        }
        cache[key] = m
        return m
    }

    /// The baselines of two one-line paragraphs in `font`, from the top of the container.
    private static func baselines(_ font: PlatformFont, spacing: CGFloat) -> [CGFloat] {
        let storage = NSTextContentStorage()
        let layout = NSTextLayoutManager()
        storage.addTextLayoutManager(layout)
        let container = NSTextContainer(size: CGSize(width: 2000, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        layout.textContainer = container
        let style = NSMutableParagraphStyle()
        style.lineSpacing = spacing
        storage.attributedString = NSAttributedString(string: "Hg\nHg", attributes: [.font: font, .paragraphStyle: style])
        layout.ensureLayout(for: layout.documentRange)
        var ys: [CGFloat] = []
        layout.enumerateTextLayoutFragments(from: layout.documentRange.location, options: [.ensuresLayout]) { fragment in
            for line in fragment.textLineFragments {
                ys.append(fragment.layoutFragmentFrame.minY + line.typographicBounds.minY + line.glyphOrigin.y)
            }
            return true
        }
        return ys
    }
}
