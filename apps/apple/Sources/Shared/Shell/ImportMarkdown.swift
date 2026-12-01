import SwiftUI
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// "Import Markdown…" (the page menu; the web's `importMarkdownFiles`, src/editor/exportPage.ts): pick .md/.markdown/.txt
// files, each becomes one new text box under the others (core `LivePage.importMarkdownFile`); the first file's "# Title"
// names a page that has no title. Toast "Imported <file name>".

/// Where the lowest box of the open page ends, in page px (the canvases set it as they lay out; nil: not known, e.g. the
/// phone's stacked page). The core can't measure text, so the import asks for the box to go 24 px below this.
enum PageBottom {
    static var y: Double?
}

struct MarkdownFile {
    let name: String
    let text: String
}

enum MarkdownPicker {
    static let types: [UTType] = [UTType(filenameExtension: "md"), UTType(filenameExtension: "markdown"), .plainText].compactMap { $0 }

    /// The text of a picked file: UTF-8 (a BOM is dropped), else whatever Foundation can read.
    static func read(_ url: URL) -> MarkdownFile? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        let text = String(data: data, encoding: .utf8) ?? String(data: data, encoding: .utf16) ?? String(decoding: data, as: UTF8.self)
        return MarkdownFile(name: url.lastPathComponent, text: text.hasPrefix("\u{FEFF}") ? String(text.dropFirst()) : text)
    }

    #if canImport(UIKit)
    private static var current: PickerDelegate?

    private final class PickerDelegate: NSObject, UIDocumentPickerDelegate {
        let done: ([MarkdownFile]) -> Void
        init(done: @escaping ([MarkdownFile]) -> Void) { self.done = done }
        func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
            MarkdownPicker.current = nil
            done(urls.compactMap { MarkdownPicker.read($0) })
        }
        func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { MarkdownPicker.current = nil }
    }

    static func pick(_ done: @escaping ([MarkdownFile]) -> Void) {
        guard let top = FileExport.topViewController() else { return }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
        picker.allowsMultipleSelection = true
        let delegate = PickerDelegate(done: done)
        current = delegate
        picker.delegate = delegate
        top.present(picker, animated: true)
    }
    #else
    static func pick(_ done: @escaping ([MarkdownFile]) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.allowedContentTypes = types
        panel.begin { response in
            guard response == .OK else { return }
            done(panel.urls.compactMap { read($0) })
        }
    }
    #endif
}

private final class ImportResult {
    var title: String?
    var boxId: String?
}

extension Shell {
    /// Pick Markdown files and add each to the open page.
    func importMarkdown(_ session: SessionModel) {
        menu = nil
        guard !session.preview, let live = openLive else {
            notYet("Import")
            return
        }
        if session.workspace?.role == "viewer" {
            say("You can only view this workspace.")
            return
        }
        MarkdownPicker.pick { [weak self, weak live] files in
            guard let self, let live, !files.isEmpty else { return }
            self.importNext(files, 0, live, session, fresh: false)
        }
    }

    /// The Notes ribbon's Import > "Markdown filesâ€¦" (the web's NotesRibbon `importMarkdown`): pick the files, make an untitled
    /// page in the section, open it and import them once it is live.
    func importMarkdownToNewPage(in sectionId: String?, _ session: SessionModel) {
        menu = nil
        guard let sectionId, !sectionId.isEmpty else {
            say("Create a notebook first")
            return
        }
        if session.preview {
            notYet("Import")
            return
        }
        guard session.canEditTree else {
            say("You can only view this workspace.")
            return
        }
        MarkdownPicker.pick { [weak self] files in
            guard let self, !files.isEmpty else { return }
            session.changeTree({ core, _ -> String in
                try core.createPage(sectionId: sectionId, title: nil)
            }) { [weak self] (result: Result<String, Error>) in
                guard let self else { return }
                switch result {
                case let .success(id):
                    self.expanded.insert(sectionId)
                    self.open(page: id)
                    self.importWhenOpen(id, files, session, tries: 0)
                case let .failure(e):
                    self.say(SessionModel.plainMessage(e))
                }
            }
        }
    }

    /// The Notes ribbon's Import > "From OneNoteâ€¦". The web opens its workspace settings, where the OneNote importer is
    /// (Microsoft sign-in, notebook picker, progress, cancel); that sign-in ends on the web page, so the native app opens
    /// the same settings page in the browser.
    func importFromOneNote(_ session: SessionModel) {
        menu = nil
        if session.preview {
            notYet("Import from OneNote")
            return
        }
        guard let ws = session.workspaceId, session.canEditTree else {
            say("You can only view this workspace.")
            return
        }
        let id = ws.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? ws
        guard let url = URL(string: session.serverURL + "/w/" + id + "/settings?s=workspace") else { return }
        #if canImport(UIKit)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
        say("Opening OneNote import in your browser")
    }

    /// Wait (up to 15 s) for the new page to be on screen and live, then import into it.
    private func importWhenOpen(_ id: String, _ files: [MarkdownFile], _ session: SessionModel, tries: Int) {
        if let live = openLive, live.pageId == id, live.state == .live {
            importNext(files, 0, live, session, fresh: true)
            return
        }
        guard tries < 60 else {
            say("Couldnâ€™t import: the page didnâ€™t open.")
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            self?.importWhenOpen(id, files, session, tries: tries + 1)
        }
    }

    private func importNext(_ files: [MarkdownFile], _ i: Int, _ live: LivePageModel, _ session: SessionModel, fresh: Bool) {
        guard i < files.count, openLive === live else { return }
        let file = files[i]
        let id = live.pageId
        let untitled = i == 0 && (session.tree?.pages.first { $0.id == id }?.title ?? "").isEmpty
        // The first file goes under the lowest box as measured; later ones let the core place them (the page has not been laid
        // out again yet).
        // A page made for the import is empty: the core places the box (the measured bottom may still be the last page's).
        let y = i == 0 && !fresh ? PageBottom.y.map { $0 + 24 } : nil
        let out = ImportResult()
        live.boxCall({ page in
            let r = try page.importMarkdownFile(markdown: file.text, namePage: untitled, y: y)
            out.title = r.title
            out.boxId = r.boxId
        }) { [weak self, weak live] err in
            guard let self else { return }
            if let err {
                self.say(SessionModel.plainMessage(err))
                return
            }
            if let title = out.title {
                session.changeTree({ core, _ -> Void in try core.renamePage(pageId: id, title: title) }) { _ in }
            }
            self.say(out.boxId == nil ? "There is nothing to import in \(file.name)." : "Imported \(file.name)")
            guard let live else { return }
            // The next file after the page has shown this one (so the core's "below the lowest box" includes it).
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self, weak live] in
                guard let self, let live else { return }
                self.importNext(files, i + 1, live, session, fresh: fresh)
            }
        }
    }
}
