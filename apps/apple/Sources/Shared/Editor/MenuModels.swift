import Foundation
import CoreGraphics
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Which addresses a tap may open: the web only follows http, https and mailto links.
enum LinkURL {
    static func openable(_ href: String) -> URL? {
        let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed), let scheme = url.scheme?.lowercased(),
              ["http", "https", "mailto"].contains(scheme) else { return nil }
        return url
    }

    /// What Open launches: the address, or for one typed without a scheme ("example.com/notes") its https form.
    static func forOpen(_ href: String) -> URL? {
        let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = openable(trimmed) { return url }
        guard !trimmed.isEmpty, !trimmed.contains(":"), !trimmed.contains(" ") else { return nil }
        return openable("https://" + trimmed)
    }
}

/// What a link in a box points to: an address (the link mark) or a page of the app (a page-link pill).
enum LinkTarget: Equatable {
    case url(String)
    case page(String)

    /// The link under offset `i` of a box's rendered text.
    static func at(_ i: Int, in str: NSAttributedString) -> LinkTarget? {
        guard i >= 0, i < str.length else { return nil }
        if let id = str.attribute(.nvPageLink, at: i, effectiveRange: nil) as? String { return .page(id) }
        if let href = str.attribute(.nvHref, at: i, effectiveRange: nil) as? String { return .url(href) }
        return nil
    }
}

/// What the canvases do with a page link (set by the shell, which knows the open workspace): open the page in the app,
/// and its web address for "Copy link".
enum PageLinkActions {
    static var open: ((String) -> Void)?
    static var address: ((String) -> String?)?
    /// A link into the app (`notivelo://…`, or this server's own web address of a page, list or task): followed here (the
    /// shell's deep-link path) instead of the browser. False: not the app's.
    static var openInApp: ((URL) -> Bool)?

    /// Open a link: a link into the app here, an address in the system browser (mail app for mailto), a page here in the app.
    static func follow(_ target: LinkTarget) {
        switch target {
        case let .page(id): open?(id)
        case let .url(href):
            let trimmed = href.trimmingCharacters(in: .whitespacesAndNewlines)
            // notivelo://page/<id>, notivelo://w/<ws>/p/<id> (iPhone 1.99.615: these did nothing, the browser path takes only
            // http, https and mailto).
            if trimmed.lowercased().hasPrefix("notivelo:") {
                if let url = URL(string: trimmed) { _ = openInApp?(url) }
                return
            }
            guard let url = LinkURL.forOpen(href) else { return }
            if openInApp?(url) == true { return }
            #if canImport(UIKit)
            UIApplication.shared.open(url)
            #elseif canImport(AppKit)
            NSWorkspace.shared.open(url)
            #endif
        }
    }

    /// The text "Copy link" puts on the clipboard: the address, or the page's web address.
    static func copyText(_ target: LinkTarget) -> String {
        switch target {
        case let .url(href): return href
        case let .page(id): return address?(id) ?? "notivelo://page/\(id)"
        }
    }
}

/// One row of the `/`, `[[` and `@` menus (SlashMenu.tsx, PageLink.tsx, collabMentions.ts; LOOK.md 4.7).
struct MenuRow {
    let id: String
    let title: String
    var detail: String?
    /// A Lucide icon name (`lucide-<name>` in the asset catalog).
    var icon: String?
    /// A colour dot before the title (people).
    var dot: PlatformColor?
}

struct MenuContent {
    enum Kind { case slash, page, mention }
    let kind: Kind
    let rows: [MenuRow]
    let highlighted: Int?
    /// The trigger character's rect in the box's coordinates.
    let anchor: CGRect
    /// Shown when no row matches (`nil`: no row says anything).
    let emptyText: String?
}

/// Which Lucide icon the web uses (the engine says `check-square`, `code-2`; the bundled set has
/// the current names).
enum MenuIcons {
    static func name(_ engine: String) -> String {
        switch engine {
        case "check-square": return "square-check"
        case "code-2": return "code-xml"
        default: return engine
        }
    }
}
