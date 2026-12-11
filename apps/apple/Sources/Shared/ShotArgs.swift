import CoreGraphics
import Foundation

/// Launch arguments for taking screenshots of the real Mac app (docs/rewrite/mac-screenshots.md). Each one is read from
/// UserDefaults' argument domain (`-Key value` on the command line) and does nothing unless it is passed explicitly.
///   -NVSampleData YES        start offline on the bundled sample pages (the same corpus mode as `-previewSignedIn YES`)
///   -NVWindowSize 1280x800   the main window's content size (Mac)
///   -NVOpenURL notivelo://…  open that link once the app is up
///   -NVRuleLines lines|grid|none   force the page background's rule lines
enum ShotArgs {
    private static var defaults: UserDefaults { .standard }

    /// Called first thing at launch, before anything reads `previewSignedIn`: sample data is corpus mode.
    static func apply() {
        guard defaults.bool(forKey: "NVSampleData") else { return }
        var args = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        args["previewSignedIn"] = "YES"
        defaults.setVolatileDomain(args, forName: UserDefaults.argumentDomain)
    }

    /// "WxH" (also "W×H", "W,H") in points; nil when absent or not two positive numbers.
    static var windowSize: CGSize? {
        guard let text = defaults.string(forKey: "NVWindowSize") else { return nil }
        let parts = text.lowercased().split(whereSeparator: { "x×,".contains($0) }).compactMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard parts.count == 2, parts[0] >= 100, parts[1] >= 100, parts[0] <= 10000, parts[1] <= 10000 else { return nil }
        return CGSize(width: parts[0], height: parts[1])
    }

    static var openURL: URL? {
        guard let text = defaults.string(forKey: "NVOpenURL"), let url = URL(string: text), url.scheme == "notivelo" else { return nil }
        return url
    }

    /// "lines", "grid" or "none"; nil for anything else (the page's own setting stays).
    static var ruleLines: String? {
        guard let text = defaults.string(forKey: "NVRuleLines")?.lowercased(), ["lines", "grid", "none"].contains(text) else { return nil }
        return text
    }
}
