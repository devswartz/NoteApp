import Foundation

/// Find in page (`PageFind`): where a query is in a box's text, and which match is the current one. Pure, so the unit tests run
/// it on its own. Windows and Android have the same rules (`FindRules.cs`, `PageFindRules` in PageFind.kt).
enum FindRules {
    /// Every match of `query` in `text` (case and accents ignored), left to right and not overlapping, as UTF-16 ranges of
    /// `text`. Nothing for an empty query or one of spaces only.
    static func ranges(of query: String, in text: String) -> [NSRange] {
        guard !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        let text = text as NSString
        var out: [NSRange] = []
        var from = 0
        while from < text.length {
            let r = text.range(of: query, options: [.caseInsensitive, .diacriticInsensitive], range: NSRange(location: from, length: text.length - from))
            guard r.location != NSNotFound, r.length > 0 else { break }
            out.append(r)
            from = r.location + r.length
        }
        return out
    }

    /// The match `by` steps on from `index` among `count` (1 next, -1 previous), wrapping round at either end; 0 with no matches.
    static func step(_ index: Int, by: Int, count: Int) -> Int {
        guard count > 0 else { return 0 }
        return (((index + by) % count) + count) % count
    }

    /// The current match after the matches were found again: the same place, or the last match when there are fewer now.
    static func kept(_ index: Int, count: Int) -> Int {
        count > 0 ? min(max(index, 0), count - 1) : 0
    }
}
