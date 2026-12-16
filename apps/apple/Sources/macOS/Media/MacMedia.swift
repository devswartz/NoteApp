import AppKit
import ImageIO
import Observation
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The Mac side of images and attachments: the open panel, what a paste or a drop carries, and opening a downloaded file.
/// The app is sandboxed: the open panel (`files.user-selected.read-write`) and dropped files give access to what was chosen.
enum PlatformMedia {
    /// Ask for pictures or files; `done` gets what was chosen (nothing if cancelled) on the main thread. A picture comes from
    /// `source`; with none, a small menu at the pointer offers Photos first, then a file (the iPad's Photo Library / Choose from Files).
    static func pick(_ kind: MediaKind, source: MediaSource? = nil, done: @escaping ([PickedFile]) -> Void) {
        if kind == .image {
            switch source {
            case .photos?:
                MacPhotos.shared.present(done)
                return
            case nil:
                chooseSource(done)
                return
            case .files?:
                break
            }
        }
        openPanel(kind, done: done)
    }

    /// Photos… or From File…: at the pointer after a click (the ribbon button, the slash menu's row clicked), under the caret
    /// after a key (the slash menu's Return).
    private static func chooseSource(_ done: @escaping ([PickedFile]) -> Void) {
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(MediaMenuItem("Photos…") { MacPhotos.shared.present(done) })
        menu.addItem(MediaMenuItem("From File…") { openPanel(.image, done: done) })
        let byKey = NSApp.currentEvent.map { $0.type == .keyDown || $0.type == .keyUp } ?? false
        let box = byKey ? NSApp.keyWindow?.firstResponder as? MacBoxView : nil
        // After the click or key that asked has finished (the menu tracks the mouse itself).
        DispatchQueue.main.async {
            if let box {
                let caret = box.caretNow
                menu.popUp(positioning: nil, at: CGPoint(x: caret.minX, y: caret.maxY + 4), in: box)
            } else {
                menu.popUp(positioning: nil, at: NSEvent.mouseLocation, in: nil)
            }
        }
    }

    /// The open panel: a sheet on the app's window, or a window of its own when there is no window it can hang from (a window
    /// with a sheet already up takes no second one, and the panel then never showed).
    private static func openPanel(_ kind: MediaKind, done: @escaping ([PickedFile]) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = kind != .pdf
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        switch kind {
        case .image:
            panel.prompt = "Insert"
            panel.message = "Choose pictures to put on the page"
            panel.allowedContentTypes = [.image]
        case .file:
            panel.prompt = "Attach"
            panel.message = "Choose files to attach to the page"
        case .pdf:
            panel.prompt = "Import"
            panel.message = "Choose a PDF to import as a new page"
            panel.allowedContentTypes = [.pdf]
        }
        let finish: (NSApplication.ModalResponse) -> Void = { response in
            guard response == .OK else { return }
            let urls = panel.urls
            DispatchQueue.global(qos: .userInitiated).async {
                let items = read(urls)
                DispatchQueue.main.async { if !items.isEmpty { done(items) } }
            }
        }
        let window = [NSApp.keyWindow, NSApp.mainWindow].compactMap { $0 }.first { w in
            w.isVisible && w.attachedSheet == nil && w.styleMask.contains(.titled) && !(w is NSPanel)
        }
        if let window { panel.beginSheetModal(for: window, completionHandler: finish) } else { panel.begin(completionHandler: finish) }
    }

    /// Open a downloaded file in the app the Mac prefers for it (an address opens in the browser).
    static func open(_ url: URL) { NSWorkspace.shared.open(url) }

    private static func read(_ urls: [URL]) -> [PickedFile] {
        urls.compactMap { url in
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            guard let data = try? Data(contentsOf: url) else { return nil }
            return PickedFile(data: data, filename: url.lastPathComponent)
        }
    }

    // MARK: Pasteboard (paste and drop)

    private static func fileURLs(_ board: NSPasteboard) -> [URL] {
        let found = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        return found.filter { url in
            var isDirectory: ObjCBool = false
            return FileManager.default.fileExists(atPath: url.path, isDirectory: &isDirectory) && !isDirectory.boolValue
        }
    }

    private static func imageData(_ board: NSPasteboard) -> (data: Data, type: String)? {
        if let png = board.data(forType: .png) { return (png, "png") }
        if let tiff = board.data(forType: .tiff), let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) { return (png, "png") }
        return nil
    }

    /// The pasteboard carries files (copied in Finder, dragged in) or a picture.
    static func hasMedia(_ board: NSPasteboard) -> Bool {
        !fileURLs(board).isEmpty || imageData(board) != nil
    }

    /// Files on the pasteboard (copied or dragged in Finder), else a picture's data (a screenshot, a copied image).
    static func pasteboardFiles(_ board: NSPasteboard) -> [PickedFile] {
        let urls = fileURLs(board)
        if !urls.isEmpty { return read(urls) }
        if let image = imageData(board) { return [PickedFile(data: image.data, filename: MediaPrep.name(forImageType: image.type))] }
        return []
    }

    /// Copied files (the file names are on the pasteboard as text too: a paste of files isn't a paste of their names).
    static func hasFiles(_ board: NSPasteboard) -> Bool { !fileURLs(board).isEmpty }
}

/// A menu item that runs a closure (the picture source menu).
private final class MediaMenuItem: NSMenuItem {
    private let run: () -> Void
    init(_ title: String, _ run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: "")
        target = self
    }
    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("not used") }
    @objc private func fire() { run() }
}

/// Pictures from the Photos library: SwiftUI's PhotosPicker (out of process, so the sandboxed app needs no Photos access),
/// presented from the root view (`MacRoot`) while `shown` is set.
@Observable
final class MacPhotos {
    static let shared = MacPhotos()
    var shown = false
    @ObservationIgnored private var done: (([PickedFile]) -> Void)?

    private init() {}

    func present(_ done: @escaping ([PickedFile]) -> Void) {
        self.done = done
        shown = true
    }

    /// The picker closed with `items` chosen (none: cancelled). Each is read as the most compatible image (JPEG rather
    /// than HEIC), then handed on in the order picked.
    func chose(_ items: [PhotosPickerItem]) {
        guard !items.isEmpty, let done else { return }
        self.done = nil
        Task { @MainActor in
            var files: [PickedFile] = []
            for item in items {
                guard let data = try? await item.loadTransferable(type: Data.self) else { continue }
                files.append(PickedFile(data: data, filename: Self.name(data, item.supportedContentTypes.first)))
            }
            if files.isEmpty {
                MediaHub.shared.shell?.say("Couldn’t read the picture from Photos.")
            } else {
                done(files)
            }
        }
    }

    /// "Image 2026-12-12 at 10.15.00.jpeg": the type read from the data (what Photos gave), else what the item said.
    static func name(_ data: Data, _ fallback: UTType?) -> String {
        let read = CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceGetType($0) }.flatMap { UTType($0 as String) }
        let ext = (read ?? fallback)?.preferredFilenameExtension ?? "jpg"
        return MediaPrep.name(forImageType: ext)
    }
}
