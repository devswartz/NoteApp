import Foundation
import NotiveloCore
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// PDF printouts on a canvas page (docs/design/pdf-printout.md): each printed page of a PDF is an image (`src`, an upload
/// rendered once when the PDF was inserted) under the text boxes and the ink, at its canvas rectangle, with a chip over each
/// printout's first page naming the original (a tap or click opens it). The pages ignore the pointer and the Pencil, so
/// typing and ink go on top of them as on the web. Images load lazily: only pages near the visible area are fetched and
/// kept; the others are dropped from their views (the cache keeps the bytes on disk).
final class PrintoutLayer {
    /// Room above a printout's first page for its chip (page px), as on the web (`PRINTOUT_HEADER_H`).
    static let headerH: CGFloat = 32
    /// Pages this far (in visible heights) above or below the visible area are loaded too.
    private static let lookAhead: CGFloat = 1

    private(set) var pages: [PagePrintout] = []
    private var views: [String: PrintoutPageView] = [:]
    /// Chips by set id.
    private var chips: [String: PrintoutChip] = [:]
    private var frames: [String: CGRect] = [:]
    private var chipFrames: [String: CGRect] = [:]
    private var lastVisible: CGRect = .null
    private var observer: NSObjectProtocol?
    var palette: Palette = .light {
        didSet { chips.values.forEach { $0.apply(palette) } }
    }

    init() {
        observer = NotificationCenter.default.addObserver(forName: MediaCache.loaded, object: nil, queue: .main) { [weak self] note in
            guard let self, let src = note.userInfo?["src"] as? String, self.pages.contains(where: { $0.src == src }) else { return }
            self.load(visible: self.lastVisible)
        }
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    var isEmpty: Bool { pages.isEmpty }

    /// The first page of each printout, in page order within a set.
    private var firstPages: [PagePrintout] {
        var seen = Set<String>()
        return pages.sorted { $0.page < $1.page }.filter { seen.insert($0.set).inserted }
    }

    /// Show these pages on `surface` (views for new pages are made, views of removed ones go).
    func set(_ next: [PagePrintout], on surface: PlatformView) {
        guard next != pages || views.count != next.count else { return }
        pages = next
        let ids = Set(next.map(\.id))
        for (id, view) in views where !ids.contains(id) {
            view.removeFromSuperview()
            views[id] = nil
            frames[id] = nil
        }
        for p in next where views[p.id] == nil {
            let view = PrintoutPageView()
            views[p.id] = view
            #if canImport(UIKit)
            surface.insertSubview(view, at: 0)
            #else
            surface.addSubview(view, positioned: .below, relativeTo: nil)
            #endif
        }
        let sets = Set(next.map(\.set))
        for (set, chip) in chips where !sets.contains(set) {
            chip.removeFromSuperview()
            chips[set] = nil
            chipFrames[set] = nil
        }
        for first in firstPages {
            let chip = chips[first.set] ?? {
                let c = PrintoutChip()
                chips[first.set] = c
                surface.addSubview(c)
                return c
            }()
            let count = next.filter { $0.set == first.set }.count
            chip.show(name: first.name, pages: count, of: Int(first.pages), palette: palette)
        }
    }

    /// Placed layout: each page at its canvas rectangle from `origin` (the canvas's page-px origin on the surface). Returns the
    /// bottom-right corner of everything printed (surface coordinates), or nil without printouts.
    @discardableResult
    func layout(origin: CGPoint) -> CGPoint? {
        guard !pages.isEmpty else { return nil }
        var maxX: CGFloat = 0, maxY: CGFloat = 0
        for p in pages {
            let f = CGRect(x: origin.x + CGFloat(p.x), y: origin.y + CGFloat(p.y), width: CGFloat(p.w), height: CGFloat(p.h))
            frames[p.id] = f
            views[p.id]?.frame = f
            maxX = max(maxX, f.maxX)
            maxY = max(maxY, f.maxY)
        }
        placeChips()
        return CGPoint(x: maxX, y: maxY)
    }

    /// Phones: the pages one under the other at `width`, from `top`, each with its chip; returns the bottom.
    func layoutStacked(top: CGFloat, left: CGFloat, width: CGFloat) -> CGFloat {
        var y = top
        var lastSet: String?
        for p in pages.sorted(by: { ($0.y, $0.set, $0.page) < ($1.y, $1.set, $1.page) }) {
            if p.set != lastSet {
                lastSet = p.set
                y += Self.headerH
            }
            let h = width * CGFloat(p.h) / max(CGFloat(p.w), 1)
            let f = CGRect(x: left, y: y, width: width, height: h)
            frames[p.id] = f
            views[p.id]?.frame = f
            y = f.maxY + 10
        }
        placeChips()
        return y
    }

    private func placeChips() {
        for first in firstPages {
            guard let chip = chips[first.set], let f = frames[first.id] else { continue }
            let size = chip.fittingSize(maxWidth: max(f.width, 120))
            let r = CGRect(x: f.minX, y: max(0, f.minY - Self.headerH + (Self.headerH - size.height) / 2 - 2), width: size.width, height: size.height)
            chip.frame = r
            chipFrames[first.set] = r
        }
    }

    /// While printing: every page keeps its picture, wherever it is.
    private var holdAll = false

    /// Print and Save as PDF: fetch every page's picture (not just those near the visible area), then `body` (at once when
    /// there are no printouts, or every picture is here). A page that doesn't load within 15 s prints as its white sheet.
    /// `images`: the boxes' pictures, waited for too (a page that was never on screen has not fetched them yet).
    func loadAll(images: [String] = [], then body: @escaping () -> Void) {
        let images = images.filter { !$0.isEmpty }
        guard !pages.isEmpty || !images.isEmpty else { body(); return }
        holdAll = true
        var waited: TimeInterval = 0
        func step() {
            var waiting = images.contains { if case .loading = MediaCache.shared.state($0) { return true } else { return false } }
            for p in pages {
                guard let view = views[p.id] else { continue }
                switch MediaCache.shared.state(p.src) {
                case let .ready(image, _): if view.image == nil { view.image = image }
                case .loading: waiting = true
                case .failed: break
                }
            }
            if !waiting || waited >= 15 {
                body()
                holdAll = false
                load(visible: lastVisible)
                return
            }
            waited += 0.25
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { step() }
        }
        step()
    }

    /// Load the pages near `visible` (surface coordinates) and let go of the others' pictures.
    func load(visible: CGRect) {
        guard !visible.isNull, !visible.isEmpty else { return }
        lastVisible = visible
        let near = visible.insetBy(dx: 0, dy: -visible.height * Self.lookAhead)
        for p in pages {
            guard let view = views[p.id], let f = frames[p.id] else { continue }
            guard holdAll || f.intersects(near) else {
                if view.image != nil { view.image = nil }
                continue
            }
            if view.image != nil { continue }
            if case let .ready(image, _) = MediaCache.shared.state(p.src) { view.image = image }
        }
    }

    /// The printout whose chip is at `p` (surface coordinates): its first page.
    func chip(at p: CGPoint) -> PagePrintout? {
        guard let set = chipFrames.first(where: { $0.value.insetBy(dx: -4, dy: -6).contains(p) })?.key else { return nil }
        return firstPages.first { $0.set == set }
    }

    /// Open a printout's original PDF (a chip was tapped or clicked).
    static func openOriginal(_ p: PagePrintout) {
        MediaHub.shared.openFile(url: p.file, name: p.name)
    }

    /// Remove every view (the page closes or changes).
    func clear() {
        views.values.forEach { $0.removeFromSuperview() }
        chips.values.forEach { $0.removeFromSuperview() }
        views = [:]
        chips = [:]
        frames = [:]
        chipFrames = [:]
        pages = []
    }
}

/// The chip's words: "📄 name · Printout · N pages".
private func chipText(name: String, pages: Int, of total: Int, palette: Palette) -> NSAttributedString {
    let font = PlatformFont.systemFont(ofSize: 12.5)
    let bold = PlatformFont.systemFont(ofSize: 12.5, weight: .medium)
    let s = NSMutableAttributedString(string: "📄 ", attributes: [.font: font, .foregroundColor: palette.textMuted])
    s.append(NSAttributedString(string: name, attributes: [.font: bold, .foregroundColor: palette.text]))
    let meta = pages == 1 ? "  Printout" : "  Printout · \(pages) pages"
    s.append(NSAttributedString(string: meta + (total > pages ? " of \(total)" : ""), attributes: [.font: font, .foregroundColor: palette.textMuted]))
    return s
}

#if canImport(UIKit)
typealias PlatformView = UIView

/// A printed page: a white sheet with a hairline edge; the pointer and the Pencil go through it.
final class PrintoutPageView: UIImageView {
    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        contentMode = .scaleToFill
        backgroundColor = .white
        layer.borderWidth = 0.5
        layer.borderColor = UIColor(white: 0, alpha: 0.12).cgColor
        accessibilityLabel = "PDF page"
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }
}

/// The chip over a printout's first page. Not interactive itself: the canvas's tap finds it (`PrintoutLayer.chip(at:)`).
final class PrintoutChip: UILabel {
    private static let inset = UIEdgeInsets(top: 4, left: 9, bottom: 4, right: 10)

    init() {
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        layer.cornerRadius = 13
        layer.borderWidth = 1
        clipsToBounds = true
        numberOfLines = 1
        lineBreakMode = .byTruncatingMiddle
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(name: String, pages: Int, of total: Int, palette: Palette) {
        attributedText = chipText(name: name, pages: pages, of: total, palette: palette)
        accessibilityLabel = "\(name), printout, \(pages) pages. Opens the original."
        apply(palette)
    }

    func apply(_ palette: Palette) {
        backgroundColor = palette.bg
        layer.borderColor = palette.border.cgColor
    }

    func fittingSize(maxWidth: CGFloat) -> CGSize {
        let s = sizeThatFits(CGSize(width: maxWidth, height: 40))
        return CGSize(width: min(s.width, maxWidth) + Self.inset.left + Self.inset.right, height: 26)
    }

    override func drawText(in rect: CGRect) { super.drawText(in: rect.inset(by: Self.inset)) }
}
#else
typealias PlatformView = NSView

/// A printed page: a white sheet with a hairline edge, behind everything; clicks and the pen go through it.
final class PrintoutPageView: NSImageView {
    /// Behind the ink and every box (`MacCanvasView.relayout` sorts the surface's subviews by this).
    let sortKey: Double = -1_000_000

    init() {
        super.init(frame: .zero)
        imageScaling = .scaleAxesIndependently
        wantsLayer = true
        layer?.backgroundColor = NSColor.white.cgColor
        layer?.borderWidth = 1
        layer?.borderColor = NSColor(white: 0, alpha: 0.12).cgColor
        setAccessibilityLabel("PDF page")
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

/// The chip over a printout's first page. Clicks go to the canvas, which finds it (`PrintoutLayer.chip(at:)`).
final class PrintoutChip: NSTextField {
    let sortKey: Double = -999_999

    init() {
        super.init(frame: .zero)
        isEditable = false
        isSelectable = false
        isBordered = false
        drawsBackground = false
        lineBreakMode = .byTruncatingMiddle
        maximumNumberOfLines = 1
        wantsLayer = true
        layer?.cornerRadius = 13
        layer?.borderWidth = 1
        alignment = .center
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    func show(name: String, pages: Int, of total: Int, palette: Palette) {
        attributedStringValue = chipText(name: name, pages: pages, of: total, palette: palette)
        setAccessibilityLabel("\(name), printout, \(pages) pages. Opens the original.")
        apply(palette)
    }

    func apply(_ palette: Palette) {
        layer?.backgroundColor = palette.bg.cgColor
        layer?.borderColor = palette.border.cgColor
    }

    func fittingSize(maxWidth: CGFloat) -> CGSize {
        let s = attributedStringValue.size()
        return CGSize(width: min(ceil(s.width) + 22, maxWidth), height: 26)
    }
}
#endif
