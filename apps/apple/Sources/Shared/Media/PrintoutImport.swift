import CoreGraphics
import Foundation
import ImageIO
import NotiveloCore
import PDFKit
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Import PDF… (the page menu; the web's `importPdfAsPage`, src/printout/importPdf.ts and insert.ts): pick a PDF, make a new page
/// for it in the section, titled after the file, open it, and put the PDF on it as a printout: each page rendered once to an image
/// (`render.ts`: 2 image pixels per page px, at most 4096 px a side, PNG or JPEG when the PNG is big), the original and the images
/// uploaded, then one `LivePage.insertPrintout` (the core's printout format, so the web and the other apps show it as theirs).
final class PrintoutImport {
    static let shared = PrintoutImport()

    /// Image pixels per page px (`RENDER_SCALE`).
    static let renderScale: CGFloat = 2
    /// Longest side of a rendered page (`MAX_SIDE`).
    static let maxSide: CGFloat = 4096
    /// A PNG bigger than this is stored as JPEG (`PNG_LIMIT`).
    static let pngLimit = 1_536 * 1024
    /// `MAX_PRINTOUT_MB`.
    static let maxMB = 25

    private enum Pending {
        /// The page exists and is open; its files are still going up.
        case uploading
        /// Uploaded: put it on the page once the page is open and in sync.
        case ready(file: String, name: String, sheets: [PrintoutSheet], more: String)
    }

    private var pending: [String: Pending] = [:]

    private init() {}

    /// One rendered page: its image file and its size as displayed (PDF points, rotation applied).
    struct Sheet {
        var data: Data
        var ext: String
        var pw: Double
        var ph: Double
    }

    /// Import PDF… in `sectionId` (the open page's section).
    func importAsPage(sectionId: String?, _ session: SessionModel, _ shell: Shell) {
        shell.menu = nil
        guard let sectionId else {
            shell.say("Create a notebook first")
            return
        }
        if Bdd.on {
            bddImport(sectionId: sectionId, shell)
            return
        }
        if session.preview {
            shell.notYet("Import PDF")
            return
        }
        guard session.canEditTree else {
            shell.say("You can only view this workspace.")
            return
        }
        PlatformMedia.pick(.pdf) { [weak self] items in
            guard let self, let file = items.first(where: { Self.isPdf($0) }) else { return }
            self.start(file, sectionId: sectionId, session, shell)
        }
    }

    static func isPdf(_ f: PickedFile) -> Bool {
        (f.filename as NSString).pathExtension.lowercased() == "pdf" || f.data.starts(with: Array("%PDF".utf8))
    }

    /// "Form v2.final.pdf" → "Form v2.final" (`titleFromFileName`).
    static func title(from name: String) -> String {
        let t = (name as NSString).deletingPathExtension.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? "Untitled" : t
    }

    private func start(_ file: PickedFile, sectionId: String, _ session: SessionModel, _ shell: Shell) {
        if file.data.count > Self.maxMB * 1024 * 1024 {
            shell.say("“\(file.filename)” is larger than \(Self.maxMB) MB")
            return
        }
        shell.say("Reading \(file.filename)…")
        let limit = Int(maxPrintoutPages())
        DispatchQueue.global(qos: .userInitiated).async {
            let rendered = Self.render(file, limit: limit)
            DispatchQueue.main.async {
                switch rendered {
                case let .failure(message):
                    shell.say(message.text)
                case let .success((sheets, total)):
                    self.createPage(file, sheets: sheets, total: total, sectionId: sectionId, session, shell)
                }
            }
        }
    }

    private func createPage(_ file: PickedFile, sheets: [Sheet], total: Int, sectionId: String, _ session: SessionModel, _ shell: Shell) {
        let title = Self.title(from: file.filename)
        session.changeTree({ core, _ in try core.createPage(sectionId: sectionId, title: title) }) { [weak self] result in
            guard let self else { return }
            switch result {
            case let .success(pageId):
                self.pending[pageId] = .uploading
                shell.expanded.insert(sectionId)
                shell.open(page: pageId)
                self.upload(file, sheets: sheets, total: total, pageId: pageId, session, shell)
            case let .failure(e):
                if !(e is CancellationError) { shell.say(SessionModel.plainMessage(e)) }
            }
        }
    }

    private func upload(_ file: PickedFile, sheets: [Sheet], total: Int, pageId: String, _ session: SessionModel, _ shell: Shell) {
        guard let workspaceId = session.workspaceOf(page: pageId) ?? session.workspaceId else { return }
        let count = sheets.count
        shell.say("Uploading \(file.filename)…")
        session.call({ core -> (String, [PrintoutSheet]) in
            let original = try core.uploadFile(workspaceId: workspaceId, pageId: pageId, filename: file.filename, data: file.data)
            var out: [PrintoutSheet] = []
            for (i, s) in sheets.enumerated() {
                let base = Self.title(from: file.filename)
                let up = try core.uploadFile(workspaceId: workspaceId, pageId: pageId, filename: "\(base) p\(i + 1).\(s.ext)", data: s.data)
                out.append(PrintoutSheet(src: up.url, pw: s.pw, ph: s.ph))
                let done = i + 1
                DispatchQueue.main.async { shell.say("Uploading \(file.filename): page \(done) of \(count)…") }
            }
            return (original.url, out)
        }) { [weak self] result in
            guard let self else { return }
            switch result {
            case let .success((url, uploaded)):
                let more = total > count ? " (the first \(count) of \(total) pages)" : ""
                self.pending[pageId] = .ready(file: url, name: file.filename, sheets: uploaded, more: more)
                // Already open and in sync: in it goes; otherwise when the page opens (`consume`).
                if let host = shell.openLive, host.pageId == pageId, host.state == .live, host.info != nil {
                    self.consume(pageId: pageId, host: host, shell)
                }
            case let .failure(e):
                self.pending[pageId] = nil
                if !(e is CancellationError) { shell.say(MediaHub.uploadMessage(e)) }
            }
        }
    }

    /// The page opened and is in sync: a printout uploaded for it goes on (once).
    /// BDD mode (no server): the queued PDF (`-bddPicks`) becomes a page in the section, named after the file, with its pages as
    /// a printout (the sheets drawn with the corpus picture, as nothing is uploaded).
    private func bddImport(sectionId: String, _ shell: Shell) {
        guard let url = Bdd.nextPick(), let data = try? Data(contentsOf: url) else {
            shell.say("No file was queued for the picker.")
            return
        }
        let file = PickedFile(data: data, filename: url.lastPathComponent)
        switch Self.render(file, limit: Int(maxPrintoutPages())) {
        case let .failure(problem):
            shell.say(problem.text)
        case let .success((sheets, total)):
            let pageId = BddStore.shared.addPage(section: sectionId, title: Self.title(from: file.filename))
            let shown = sheets.map { PrintoutSheet(src: "/uploads/look-sample.png", pw: $0.pw, ph: $0.ph) }
            pending[pageId] = .ready(file: "/uploads/bdd-printout.pdf", name: file.filename, sheets: shown,
                                     more: total > sheets.count ? " (the first \(sheets.count) of \(total) pages)" : "")
            shell.expanded.insert(sectionId)
            shell.open(page: pageId)
            consumeWhenOpen(pageId, shell, tries: 40)
        }
    }

    /// BDD mode: put the printout in once the new page is open on its live page (checked every quarter second, 10 s).
    private func consumeWhenOpen(_ pageId: String, _ shell: Shell, tries: Int) {
        guard tries > 0, pending[pageId] != nil else { return }
        if let host = shell.openLive, host.pageId == pageId, host.info != nil {
            consume(pageId: pageId, host: host, shell)
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in self?.consumeWhenOpen(pageId, shell, tries: tries - 1) }
    }

    func consume(pageId: String, host: LivePageModel, _ shell: Shell) {
        guard case let .ready(file, name, sheets, more)? = pending[pageId] else { return }
        pending[pageId] = nil
        host.boxCall({ live in _ = try live.insertPrintout(file: file, name: name, sheets: sheets, below: 0) }) { err in
            if let err {
                shell.say(SessionModel.plainMessage(err))
            } else {
                shell.say("Inserted \(name) as a printout\(more)")
            }
        }
    }

    // MARK: Rendering

    struct Problem: Error {
        let text: String
    }

    /// Every page (up to `limit`) as an image, and how many pages the PDF has.
    static func render(_ file: PickedFile, limit: Int) -> Result<([Sheet], Int), Problem> {
        guard let doc = PDFDocument(data: file.data) else { return .failure(Problem(text: "This file could not be read as a PDF.")) }
        if doc.isLocked { return .failure(Problem(text: "This PDF is password-protected. Remove the password, then insert it again.")) }
        let total = doc.pageCount
        guard total > 0 else { return .failure(Problem(text: "“\(file.filename)” has no pages")) }
        var sheets: [Sheet] = []
        for i in 0..<min(total, max(limit, 1)) {
            guard let page = doc.page(at: i) else { continue }
            let sheet: Sheet? = autoreleasepool { renderPage(page) }
            if let sheet { sheets.append(sheet) }
        }
        guard !sheets.isEmpty else { return .failure(Problem(text: "This file could not be read as a PDF.")) }
        return .success((sheets, total))
    }

    /// One page on white, as PNG (JPEG when the PNG would be big).
    static func renderPage(_ page: PDFPage) -> Sheet? {
        let box = page.bounds(for: .cropBox)
        let turned = abs(page.rotation) % 180 == 90
        let pw = (Double(turned ? box.height : box.width) * 100).rounded() / 100
        let ph = (Double(turned ? box.width : box.height) * 100).rounded() / 100
        guard pw > 0, ph > 0 else { return nil }
        // Page px are 96 per inch (PX_PER_PT), and the image has `renderScale` pixels per page px, at most `maxSide` a side.
        var scale = CGFloat(96.0 / 72.0) * renderScale
        let longest = CGFloat(max(pw, ph)) * scale
        if longest > maxSide { scale *= maxSide / longest }
        let w = max(Int((CGFloat(pw) * scale).rounded()), 1)
        let h = max(Int((CGFloat(ph) * scale).rounded()), 1)
        guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        let rect = CGRect(x: 0, y: 0, width: w, height: h)
        ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
        ctx.fill(rect)
        // PDFKit's thumbnail applies the page's rotation and crop box; it is drawn into our exact pixel size.
        let thumb = page.thumbnail(of: CGSize(width: w, height: h), for: .cropBox)
        #if canImport(UIKit)
        guard let cg = thumb.cgImage else { return nil }
        #else
        var proposed = rect
        guard let cg = thumb.cgImage(forProposedRect: &proposed, context: nil, hints: nil) else { return nil }
        #endif
        ctx.interpolationQuality = .high
        ctx.draw(cg, in: rect)
        guard let image = ctx.makeImage() else { return nil }
        if let png = encode(image, UTType.png), png.count <= pngLimit { return Sheet(data: png, ext: "png", pw: pw, ph: ph) }
        guard let jpg = encode(image, UTType.jpeg, quality: 0.85) else { return nil }
        return Sheet(data: jpg, ext: "jpg", pw: pw, ph: ph)
    }

    private static func encode(_ image: CGImage, _ type: UTType, quality: CGFloat? = nil) -> Data? {
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, type.identifier as CFString, 1, nil) else { return nil }
        let props = quality.map { [kCGImageDestinationLossyCompressionQuality: $0] as CFDictionary }
        CGImageDestinationAddImage(dest, image, props)
        return CGImageDestinationFinalize(dest) ? out as Data : nil
    }
}
