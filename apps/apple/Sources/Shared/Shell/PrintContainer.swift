import CoreText
import NotiveloCore
import PDFKit
import SwiftUI

// Print on a section's or a notebook's menu (src/print/print.ts `printWithContentsChoice`): ask "All pages" or "Contents only".
// All pages: every page in tree order (a section's own pages, then its subsections'), each read through the core
// (`pageDocument`, `readPage`) and drawn by the page canvas read-only, one PDF per page put together and given to the print
// sheet. Contents only: the section or notebook's hierarchy, titles only, on its own sheet.

/// A section or notebook's contents: subsections and pages, in the sidebar's order (`src/print/contents.ts`).
struct ContentsNode {
    enum Kind { case notebook, section, page }

    let kind: Kind
    let id: String
    let title: String
    let icon: String?
    var children: [ContentsNode] = []

    /// The node for a section or notebook, nil when the tree doesn't have it.
    static func of(_ kind: TreeKind, _ id: String, _ tree: Tree) -> ContentsNode? {
        func section(_ id: String, depth: Int) -> ContentsNode? {
            guard depth <= 8, let s = tree.sections.first(where: { $0.id == id }) else { return nil }
            let pages = tree.pages.filter { $0.sectionId == id }.sorted { $0.position < $1.position }
                .map { ContentsNode(kind: .page, id: $0.id, title: $0.title, icon: $0.icon) }
            let subs = tree.sections.filter { $0.parentId == id }.sorted { $0.position < $1.position }
                .compactMap { section($0.id, depth: depth + 1) }
            return ContentsNode(kind: .section, id: id, title: s.name, icon: nil, children: pages + subs)
        }
        if kind == .section { return section(id, depth: 0) }
        guard let nb = tree.notebooks.first(where: { $0.id == id }) else { return nil }
        let top = tree.sections.filter { s in
            s.notebookId == nb.id && (s.parentId == nil || !tree.sections.contains { $0.id == s.parentId })
        }
        .sorted { $0.position < $1.position }
        .compactMap { section($0.id, depth: 0) }
        return ContentsNode(kind: .notebook, id: nb.id, title: nb.name, icon: nil, children: top)
    }

    /// The pages below, in order.
    var pageIds: [String] {
        kind == .page ? [id] : children.flatMap(\.pageIds)
    }

    /// "3 sections · 12 pages" (parts that are zero are left out).
    var summary: String {
        var sections = 0
        var pages = 0
        func walk(_ n: ContentsNode, top: Bool) {
            if n.kind == .page { pages += 1 } else if !top && n.kind == .section { sections += 1 }
            for c in n.children { walk(c, top: false) }
        }
        walk(self, top: true)
        func plural(_ n: Int, _ one: String) -> String { "\(n) \(one)\(n == 1 ? "" : "s")" }
        return [sections > 0 ? plural(sections, kind == .notebook ? "section" : "subsection") : "", pages > 0 ? plural(pages, "page") : ""]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// The contents list on US Letter sheets with 54 pt margins: the title, the summary, then the hierarchy indented.
    var pdf: Data? {
        let text = NSMutableAttributedString()
        func add(_ s: String, size: CGFloat, weight: Int, indent: CGFloat, after: CGFloat, gray: Bool = false) {
            let style = NSMutableParagraphStyle()
            style.firstLineHeadIndent = indent
            style.headIndent = indent
            style.paragraphSpacing = after
            var attrs: [NSAttributedString.Key: Any] = [.font: WebType.ui(size, weight), .paragraphStyle: style]
            if gray { attrs[NSAttributedString.Key(kCTForegroundColorAttributeName as String)] = CGColor(gray: 0.45, alpha: 1) }
            text.append(NSAttributedString(string: s + "\n", attributes: attrs))
        }
        func list(_ nodes: [ContentsNode], depth: CGFloat) {
            for n in nodes {
                let name = n.title.isEmpty ? "Untitled" : n.title
                let icon = n.kind == .page ? (n.icon.map { $0 + " " } ?? "") : ""
                add(icon + name, size: 13, weight: n.kind == .page ? 400 : 600, indent: depth * 18, after: 5)
                list(n.children, depth: depth + 1)
            }
        }
        add(title.isEmpty ? "Untitled" : title, size: 24, weight: 700, indent: 0, after: 4)
        if !summary.isEmpty { add(summary, size: 12, weight: 400, indent: 0, after: 14, gray: true) }
        list(children, depth: 0)

        let out = NSMutableData()
        var media = CGRect(x: 0, y: 0, width: 612, height: 792)
        guard let consumer = CGDataConsumer(data: out as CFMutableData), let ctx = CGContext(consumer: consumer, mediaBox: &media, nil) else { return nil }
        let setter = CTFramesetterCreateWithAttributedString(text)
        let area = CGPath(rect: media.insetBy(dx: 54, dy: 54), transform: nil)
        var start = 0
        while start < text.length {
            ctx.beginPDFPage(nil)
            let frame = CTFramesetterCreateFrame(setter, CFRange(location: start, length: 0), area, nil)
            CTFrameDraw(frame, ctx)
            ctx.endPDFPage()
            let shown = CTFrameGetVisibleStringRange(frame).length
            if shown == 0 { break }
            start += shown
        }
        ctx.closePDF()
        return out as Data
    }
}

/// The question: every page, or a contents list.
struct PrintChoiceCard: View {
    let kind: TreeKind
    let id: String
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let name = session.shownTree.flatMap { ContentsNode.of(kind, id, $0)?.title }
        DialogCard(title: "Print \(kind.rawValue)",
                   description: "Print every page of “\(name ?? kind.rawValue)”, or just a contents list of its \(kind == .notebook ? "sections" : "subsections") and pages?",
                   width: width, close: { shell.sheet = nil }, hasBody: false) {
            EmptyView()
        } foot: {
            DialogButton(title: "Contents only") { shell.printContainer(kind, id, contentsOnly: true, session) }
            DialogButton(title: "All pages", style: .primary) { shell.printContainer(kind, id, contentsOnly: false, session) }
        }
    }
}

extension Shell {
    /// "Print…" on a section's or notebook's menu: ask which.
    func askPrint(_ kind: TreeKind, _ id: String, _ session: SessionModel) {
        openSheet(.printChoice(kind, id), session, "Printing")
    }

    func printContainer(_ kind: TreeKind, _ id: String, contentsOnly: Bool, _ session: SessionModel) {
        sheet = nil
        if session.preview { notYet("Printing"); return }
        guard let tree = session.shownTree, let node = ContentsNode.of(kind, id, tree) else { return }
        if contentsOnly {
            guard !node.children.isEmpty else { say("This \(kind.rawValue) has nothing to list yet"); return }
            if let data = node.pdf { PagePrinter.printPDF(data, title: "\(node.title) contents") }
            return
        }
        // Locked pages print only while unlocked (the server refuses their content otherwise).
        let locked = Set(tree.pages.filter(\.locked).map(\.id))
        let ids = node.pageIds.filter { session.locksOpen || !locked.contains($0) }
        guard !ids.isEmpty else { say("This \(kind.rawValue) has no pages to print"); return }
        say("Preparing to print…")
        let titles = Dictionary(tree.pages.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a })
        session.call({ core -> [(String, Data, PageInfo)] in
            try ids.map { id in
                let document = try core.pageDocument(pageId: id)
                return (id, document, try readPage(update: document))
            }
        }) { [self] result in
            switch result {
            case let .success(read):
                let lines = session.taskLines
                let pageTitles = session.pageTitles
                let parts = read.compactMap { id, document, info in
                    PagePrinter.pdf(of: PageSnapshot(id: id, title: titles[id] ?? "", info: info, tasks: lines, pageTitles: pageTitles, document: document))
                }
                if let merged = Self.merge(parts) { PagePrinter.printPDF(merged, title: node.title) } else { say("There is nothing to print yet.") }
            case let .failure(e):
                if !(e is CancellationError) { say(SessionModel.plainMessage(e)) }
            }
        }
    }

    /// The PDFs one after the other as a single document.
    private static func merge(_ parts: [Data]) -> Data? {
        let out = PDFDocument()
        for part in parts {
            guard let doc = PDFDocument(data: part) else { continue }
            for i in 0..<doc.pageCount {
                if let page = doc.page(at: i) { out.insert(page, at: out.pageCount) }
            }
        }
        return out.pageCount > 0 ? out.dataRepresentation() : nil
    }
}
