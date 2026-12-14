import CoreGraphics
import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Launch arguments for taking screenshots of the real Mac app (docs/rewrite/mac-screenshots.md). Each one is read from
/// UserDefaults' argument domain (`-Key value` on the command line) and does nothing unless it is passed explicitly.
///   -NVSampleData YES        start offline on the bundled sample pages (the same corpus mode as `-previewSignedIn YES`)
///   -NVWindowSize 1280x800   the main window's content size (Mac)
///   -NVOpenURL notivelo://…  open that link once the app is up
///   -NVRuleLines lines|grid|none   force the page background's rule lines
///
/// Store screenshots (Debug builds only, `.github/workflows/store-screenshots.yml`): the real app signed in to a local demo server
/// (SEED_DEMO + scripts/store-assets/seed-extra.ts, made-up people only). Each is honoured only in Debug and only for a loopback
/// server, so TestFlight / App Store builds never have them and a real account is never typed by a script:
///   -NVServer http://127.0.0.1:4417   use this server instead of production (no keychain: the sign-in lasts this run only)
///   -NVEmail <email> -NVPassword <pw> sign in once with the password form's call when signed out
///   -NVShow share|inbox|drawer|calendar   after the -NVOpenURL link is followed: the page's Share sheet, the bell, the phone
///                                     drawer, or the task list shown as a calendar
///   -NVSnapshot <file.png>            Mac: write the window, drawn at 2x, to that PNG after -NVSnapshotDelay seconds (default 14),
///                                     then quit (the CI screen is smaller than a store window, and not Retina)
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

    // MARK: Store screenshots (Debug only)

    /// The loopback server of a store-screenshot run, or nil (always nil in Release).
    static var server: String? {
        #if DEBUG
        guard let text = defaults.string(forKey: "NVServer")?.trimmingCharacters(in: .whitespaces), let url = URL(string: text),
              url.scheme == "http" || url.scheme == "https", let host = url.host, ["127.0.0.1", "localhost", "::1"].contains(host) else { return nil }
        return text.hasSuffix("/") ? String(text.dropLast()) : text
        #else
        return nil
        #endif
    }

    /// A store-screenshot run: no keychain, no notification prompt, no mention or new-version notices.
    static var storeShots: Bool { server != nil }

    static var credentials: (email: String, password: String)? {
        guard storeShots, let e = defaults.string(forKey: "NVEmail"), let p = defaults.string(forKey: "NVPassword"), !e.isEmpty, !p.isEmpty else { return nil }
        return (e, p)
    }

    static var show: String? { storeShots ? defaults.string(forKey: "NVShow") : nil }

    static var snapshotPath: String? { storeShots ? defaults.string(forKey: "NVSnapshot") : nil }

    static var snapshotDelay: Double {
        let d = defaults.double(forKey: "NVSnapshotDelay")
        return d > 0 ? d : 14
    }

    private static var shown = false

    /// After the launch link is followed: open what -NVShow names, once.
    static func afterLink(_ shell: Shell, _ session: SessionModel) {
        guard let what = show, !shown else { return }
        shown = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
            switch what {
            case "share":
                if case let .page(id) = shell.route { shell.sheet = .sharePage(id) }
                #if canImport(UIKit)
                // The sheet focuses its name field: no software keyboard over the shot.
                // (Several times: on the iPad the field took the focus later than on the iPhone.)
                for t in [1.5, 3.0, 4.5, 6.0] {
                    DispatchQueue.main.asyncAfter(deadline: .now() + t) {
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    }
                }
                #endif
            case "inbox":
                shell.menu = .inbox
            case "drawer":
                shell.drawerOpen = true
            case "calendar":
                shell.tv.presentation = .calendar
            default: break
            }
        }
    }
}
