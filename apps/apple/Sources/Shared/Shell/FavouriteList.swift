import Foundation

/// The favourite pages kept on this device: one list per account, across every workspace (the web's `favs` in
/// `sidebarState.ts`). They are stored under the account's id. Older versions kept one list per workspace, under
/// `"<user>|<workspace>"`; those are read into the one list and dropped at the next change.
enum FavouriteList {
    /// The account's favourites: its own list first, then what older versions kept per workspace (in key order), each id once.
    static func ids(_ stored: [String: [String]], user: String) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        let old = stored.keys.filter { $0.hasPrefix(user + "|") }.sorted()
        for key in [user] + old {
            for id in stored[key] ?? [] where seen.insert(id).inserted { out.append(id) }
        }
        return out
    }

    /// `stored` with the account's list set to `list`; the per-workspace lists of older versions are gone (they are in `list`).
    static func setting(_ stored: [String: [String]], user: String, to list: [String]) -> [String: [String]] {
        var out = stored.filter { !$0.key.hasPrefix(user + "|") }
        out[user] = list
        return out
    }
}
