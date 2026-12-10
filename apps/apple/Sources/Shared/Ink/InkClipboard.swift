import CoreGraphics
import Foundation
import ImageIO
import NotiveloCore
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Copied ink on the system clipboard: core's clipboard bytes (`InkPageModel.copy`) under a private type, so the strokes
/// paste on any page (and on the Mac and iPad alike through Universal Clipboard), and a PNG of them for other apps.
enum InkClipboard {
    /// The private pasteboard type of core's ink clipboard bytes.
    static let type = "com.notivelo.ink"

    /// Put `clip` (core's bytes) on the clipboard with a picture of it.
    static func put(_ clip: Data) {
        let png = image(clip)
        #if canImport(UIKit)
        var item: [String: Any] = [type: clip]
        if let png { item[UTType.png.identifier] = png }
        UIPasteboard.general.setItems([item])
        #else
        let board = NSPasteboard.general
        _ = board.clearContents()
        let mine = NSPasteboard.PasteboardType(type)
        _ = board.declareTypes(png == nil ? [mine] : [mine, .png], owner: nil)
        _ = board.setData(clip, forType: mine)
        if let png { _ = board.setData(png, forType: .png) }
        #endif
    }

    /// The clipboard holds our ink.
    static var hasInk: Bool {
        #if canImport(UIKit)
        UIPasteboard.general.contains(pasteboardTypes: [type])
        #else
        NSPasteboard.general.availableType(from: [NSPasteboard.PasteboardType(type)]) != nil
        #endif
    }

    /// Our ink on the clipboard, if any.
    static var ink: Data? {
        #if canImport(UIKit)
        UIPasteboard.general.data(forPasteboardType: type)
        #else
        NSPasteboard.general.data(forType: NSPasteboard.PasteboardType(type))
        #endif
    }

    /// The clipboard holds a picture (from another app; checking doesn't read it).
    static var hasImage: Bool {
        #if canImport(UIKit)
        UIPasteboard.general.hasImages
        #else
        NSPasteboard.general.canReadObject(forClasses: [NSImage.self], options: nil)
        #endif
    }

    /// A PNG of the strokes in `clip` at 2x on a clear background, 8 points of margin.
    static func image(_ clip: Data) -> Data? {
        guard let b = inkClipBounds(clip: clip) else { return nil }
        let items = inkClipDrawItems(clip: clip, dark: false)
        guard !items.isEmpty else { return nil }
        let pad: CGFloat = 8, scale: CGFloat = 2
        let w = (CGFloat(b.maxX - b.minX) + pad * 2), h = (CGFloat(b.maxY - b.minY) + pad * 2)
        let pw = Int((w * scale).rounded(.up)), ph = Int((h * scale).rounded(.up))
        guard pw > 0, ph > 0, pw * ph < 64_000_000,
              let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: pw, height: ph, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        // Page points run down; the bitmap's y runs up.
        ctx.translateBy(x: 0, y: CGFloat(ph))
        ctx.scaleBy(x: scale, y: -scale)
        ctx.translateBy(x: pad - CGFloat(b.minX), y: pad - CGFloat(b.minY))
        // Highlighters under the pens, as on the page.
        for item in items.filter({ $0.layer == 0 }) + items.filter({ $0.layer != 0 }) {
            ctx.addPath(InkGeometry.path(item.ops))
            ctx.setFillColor(InkGeometry.color(item.color, dark: false))
            ctx.fillPath(using: .winding)
        }
        guard let cg = ctx.makeImage() else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out as CFMutableData, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, cg, nil)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }
}
