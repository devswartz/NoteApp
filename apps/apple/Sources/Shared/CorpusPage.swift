import Foundation
import NotiveloCore

/// A page from the page-format corpus (tests/corpus/cases, bundled as the `cases` folder), read
/// through the core like a live page: `readPage(update:)` gives the boxes, the page settings and
/// the typed box content. Task lines and the title come from the case's `input.json`.
/// Only shown in corpus mode (`-previewSignedIn YES`, CI screenshots).
struct CorpusPage: PageSource {
    let snapshot: PageSnapshot?

    static let bundleFolder = "cases"

    static var caseNames: [String] {
        guard let dir = Bundle.main.url(forResource: bundleFolder, withExtension: nil),
              let names = try? FileManager.default.contentsOfDirectory(atPath: dir.path) else { return [] }
        return names.filter { !$0.hasPrefix(".") }.sorted()
    }

    /// Look-only pages built in code (the corpus has no case for them): one box with only a task line (open,
    /// done, or one the person can't see), and one empty box. Read-only (no page document).
    private static func synthetic(_ name: String) throws -> CorpusPage? {
        let tasks: [String: TaskLine]
        let nodes: [ContentNode]
        func node(_ kind: NodeKind, _ attrs: [Attr] = []) -> ContentNode {
            ContentNode(kind: kind, attrs: attrs, runs: [], children: [], markers: [])
        }
        let ref = node(.taskRef, [Attr(name: "taskId", value: .text(value: "t-only"))])
        switch name {
        case "box-task-open":
            tasks = ["t-only": .shown(title: "Add ChatGPT app connection", done: false, due: nil)]
            nodes = [ref]
        case "box-task-done":
            tasks = ["t-only": .shown(title: "Add ChatGPT app connection", done: true, due: nil)]
            nodes = [ref]
        case "box-task-hidden":
            tasks = ["t-only": .hidden]
            nodes = [ref]
        case "box-empty":
            tasks = [:]
            nodes = [node(.paragraph)]
        case "media":
            // Pictures and file cards (`-lookState page-media`): built below, two boxes.
            tasks = [:]
            nodes = []
        case "wide-column", "wide-column-before":
            // The AI connector's page: a column of wide boxes laid out for a wide window (`-lookState page-wide-column`). Narrow
            // windows push the boxes down (`PushDown`); "-before" draws them at their stored y, as before the fix.
            tasks = [:]
            nodes = []
        case "long":
            // Thirty short boxes down the page (taller than any screen): the scroll test (CI) swipes it.
            tasks = [:]
            nodes = []
        default:
            return nil
        }
        guard let dir = Bundle.main.url(forResource: bundleFolder, withExtension: nil)?.appendingPathComponent("empty") else {
            throw CocoaError(.fileNoSuchFile)
        }
        var info = try readPage(update: Data(contentsOf: dir.appendingPathComponent("page.bin")))
        info.kind = .canvas
        if name == "long" {
            info.boxes = (0..<30).map { PageBox(id: "b\($0)", x: 20, y: 20 + Double($0) * 110, w: 400, z: Double($0), wide: false) }
            info.content = (0..<30).map { i in
                let text = ContentNode(kind: .text, attrs: [], runs: [TextRun(text: "Box \(i + 1): a few words so the page is long enough to scroll.", marks: [])], children: [], markers: [])
                return BoxContent(boxId: "b\(i)", nodes: [ContentNode(kind: .paragraph, attrs: [], runs: [], children: [text], markers: [])])
            }
        } else if name.hasPrefix("wide-column") {
            let texts = [
                "Summary. The team agreed to move the release to the second week of January so the new sync engine gets two full weeks of testing on real devices, and the store listing, screenshots and privacy answers are updated in the same week.",
                "Decisions. Offline editing ships behind a setting first. Shared notebooks keep their current roles. The old desktop app gets one last update that points people to the new one, and the import from OneNote stays in the web app for now.",
                "Next steps. Devon checks the TestFlight build on the iPad in split view and on the Mac in a narrow window, the web gets the same layout rule, and the release notes mention that pages written by the assistant now read well on small screens.",
            ]
            func para(_ text: String) -> ContentNode {
                let run = ContentNode(kind: .text, attrs: [], runs: [TextRun(text: text, marks: [])], children: [], markers: [])
                return ContentNode(kind: .paragraph, attrs: [], runs: [], children: [run], markers: [])
            }
            info.boxes = texts.indices.map { PageBox(id: "w\($0)", x: 20, y: 20 + Double($0) * 72, w: 1100, z: Double($0), wide: true) }
            info.content = texts.enumerated().map { BoxContent(boxId: "w\($0.offset)", nodes: [para($0.element)]) }
        } else if name == "media" {
            func para(_ text: String) -> ContentNode {
                let run = ContentNode(kind: .text, attrs: [], runs: [TextRun(text: text, marks: [])], children: [], markers: [])
                return ContentNode(kind: .paragraph, attrs: [], runs: [], children: [run], markers: [])
            }
            func image(_ src: String, alt: String, width: Double? = nil) -> ContentNode {
                var attrs = [Attr(name: "src", value: .text(value: src)), Attr(name: "alt", value: .text(value: alt))]
                if let width { attrs.append(Attr(name: "width", value: .number(value: width))) }
                return ContentNode(kind: .image, attrs: attrs, runs: [], children: [], markers: [])
            }
            func file(_ name: String, size: Double, mime: String) -> ContentNode {
                ContentNode(kind: .fileAttachment, attrs: [Attr(name: "url", value: .text(value: "/uploads/look-\(name)")), Attr(name: "name", value: .text(value: name)),
                                                           Attr(name: "size", value: .number(value: size)), Attr(name: "mime", value: .text(value: mime))],
                            runs: [], children: [], markers: [])
            }
            info.boxes = [PageBox(id: "a", x: 20, y: 20, w: 420, z: 1, wide: false), PageBox(id: "b", x: 470, y: 20, w: 300, z: 2, wide: false)]
            info.content = [
                BoxContent(boxId: "a", nodes: [para("Site photos and the report"), image("/uploads/look-sample.png", alt: "Sample photo"),
                                               file("Quarterly report.pdf", size: 2_516_582, mime: "application/pdf"),
                                               file("Budget 2026.xlsx", size: 151_552, mime: "application/vnd.ms-excel")]),
                BoxContent(boxId: "b", nodes: [para("Resized, and one that can't load"), image("/uploads/look-sample.png", alt: "Resized photo", width: 200),
                                               image("/uploads/look-missing.png", alt: "Site plan", width: 240)]),
            ]
        } else {
            info.boxes = [PageBox(id: "only", x: 20, y: 20, w: 400, z: 1, wide: false)]
            info.content = [BoxContent(boxId: "only", nodes: nodes)]
        }
        return CorpusPage(snapshot: PageSnapshot(id: "corpus:\(name)", title: "Notivelo", info: info, tasks: tasks, pageTitles: [:], document: nil))
    }

    static func load(_ name: String) throws -> CorpusPage {
        if let page = try synthetic(name) { return page }
        guard let dir = Bundle.main.url(forResource: bundleFolder, withExtension: nil)?.appendingPathComponent(name) else {
            throw CocoaError(.fileNoSuchFile)
        }
        let update = try Data(contentsOf: dir.appendingPathComponent("page.bin"))
        let info = try readPage(update: update)

        let input = try JSONSerialization.jsonObject(with: Data(contentsOf: dir.appendingPathComponent("input.json"))) as? [String: Any] ?? [:]
        var tasks: [String: TaskLine] = [:]
        for (id, value) in input["tasks"] as? [String: Any] ?? [:] {
            if let t = value as? [String: Any] {
                tasks[id] = .shown(title: t["title"] as? String ?? "", done: t["done"] as? Bool ?? false, due: t["due"] as? String)
            } else {
                tasks[id] = .hidden
            }
        }
        let title = input["title"] as? String ?? name
        return CorpusPage(snapshot: PageSnapshot(id: "corpus:\(name)", title: title.isEmpty ? name : title, info: info,
                                                 tasks: tasks, pageTitles: [:], document: update))
    }
}
