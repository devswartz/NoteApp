#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// TEMPORARY (rule-lines investigation): how TextKit 2 places lines, drawn on the page with `-NVRuleProbe YES`.
enum TextKitProbe {
    static var enabled: Bool { UserDefaults.standard.bool(forKey: "NVRuleProbe") }

    struct Para {
        var text = "Hg"
        var size: CGFloat = 16
        var bold = false
        var lineSpacing: CGFloat = 0
        var before: CGFloat = 0
        var minH: CGFloat = 0
        var maxH: CGFloat = 0
        var offset: CGFloat = 0
    }

    /// Baselines (and line tops/heights) of every line, from the container top.
    static func lay(_ paras: [Para], width: CGFloat = 2000) -> String {
        let storage = NSTextContentStorage()
        let layout = NSTextLayoutManager()
        storage.addTextLayoutManager(layout)
        let container = NSTextContainer(size: CGSize(width: width, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        layout.textContainer = container
        let s = NSMutableAttributedString()
        for (i, p) in paras.enumerated() {
            let style = NSMutableParagraphStyle()
            style.lineSpacing = p.lineSpacing
            style.paragraphSpacingBefore = p.before
            if p.minH > 0 { style.minimumLineHeight = p.minH }
            if p.maxH > 0 { style.maximumLineHeight = p.maxH }
            let font = PlatformFont.systemFont(ofSize: p.size, weight: p.bold ? .bold : .regular)
            var attrs: [NSAttributedString.Key: Any] = [.font: font, .paragraphStyle: style]
            if p.offset != 0 { attrs[.baselineOffset] = p.offset }
            s.append(NSAttributedString(string: p.text + (i < paras.count - 1 ? "\n" : ""), attributes: attrs))
        }
        storage.attributedString = s
        layout.ensureLayout(for: layout.documentRange)
        var out: [String] = []
        layout.enumerateTextLayoutFragments(from: layout.documentRange.location, options: [.ensuresLayout]) { fragment in
            let f = fragment.layoutFragmentFrame
            for line in fragment.textLineFragments {
                let b = line.typographicBounds
                out.append(String(format: "fy%.2f fh%.2f ly%.2f lh%.2f g%.2f", f.minY, f.height, b.minY, b.height, line.glyphOrigin.y))
            }
            return true
        }
        return out.joined(separator: " | ")
    }

    static let report: String = {
        let body = PlatformFont.systemFont(ofSize: 16)
        let h2 = PlatformFont.systemFont(ofSize: 24, weight: .bold)
        var lines: [String] = []
        lines.append(String(format: "body asc%.3f desc%.3f lead%.3f   h2 asc%.3f desc%.3f lead%.3f", body.ascender, body.descender, body.leading, h2.ascender, h2.descender, h2.leading))
        let p = Para()
        func row(_ name: String, _ paras: [Para], width: CGFloat = 2000) { lines.append(name + ": " + lay(paras, width: width)) }
        row("E1 plain", [p, p])
        var a = p; a.lineSpacing = 10
        row("E2 ls10 first", [a, p])
        row("E3 ls10 second", [p, a])
        row("E3b ls10 both", [a, a, a])
        var nb = p; nb.before = -5
        row("E4 before-5 second", [p, nb])
        var pb = p; pb.before = 10
        row("E4b before10 second", [p, pb])
        var nl = p; nl.lineSpacing = -5
        row("E5 ls-5 both", [nl, nl])
        var fx = p; fx.minH = 28; fx.maxH = 28
        row("E6 min=max28", [fx, fx, fx])
        var fo = fx; fo.offset = 4
        row("E7 min=max28 off4", [fo, fo, fo])
        var mn = p; mn.minH = 28
        row("E7b min28 only", [mn, mn])
        var h = p; h.size = 24; h.bold = true
        row("E8 h2,body", [h, p, p])
        var hm = h; hm.maxH = 20
        row("E10 h2 max20,body", [hm, p])
        var hl = h; hl.lineSpacing = 0
        var bl = p; bl.lineSpacing = 9
        row("E11 h2 ls0, body ls9", [hl, bl, bl])
        var w = p; w.text = "Hg Hg Hg Hg Hg Hg"; w.lineSpacing = 10
        row("E12 wrap ls10", [w], width: 40)
        var off = p; off.offset = 4
        row("E13 off4 only", [off, off])
        var g1 = p; g1.lineSpacing = 10; g1.before = -3
        var g2 = p; g2.lineSpacing = 10
        row("F1 ls10 before-3", [p, g1, g2])
        var hh = p; hh.size = 21.6; hh.bold = true; hh.lineSpacing = 2
        var g3 = p; g3.lineSpacing = 10; g3.before = -2
        row("F2 h2ls2, -2", [hh, g3, g2])
        var w2 = p; w2.text = "Hg Hg Hg"; w2.lineSpacing = 10; w2.before = -3
        row("F3 wrap -3", [p, w2, g2], width: 40)
        return lines.joined(separator: "\n")
    }()
}
