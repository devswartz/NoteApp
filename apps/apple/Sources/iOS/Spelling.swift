import UIKit

/// A misspelled word in a box: its range in the view's text (UTF-16 units) and the word.
struct SpellIssue: Equatable {
    let range: NSRange
    let word: String
}

/// Spelling in the edited box. The box is a custom `UITextInput` view, so UIKit draws no spelling marks for it: the text goes
/// word by word to the system checker (`UITextChecker`, the dictionary the keyboard's own suggestions use), flagged words are
/// drawn with the system's red dotted underline (`BoxTextView.drawSpelling`), and a tap on one offers the suggestions in the
/// edit menu. The word rules are the web's browser rules, as on Windows and Android: links, code, addresses, words with digits
/// and ALL-CAPS words are not checked, and the word being typed (caret in or touching it) is not marked.
final class BoxSpeller {
    static let shared = BoxSpeller()
    static let maxSuggestions = 5
    static let maxCache = 20_000

    private let checker = UITextChecker()
    private lazy var language: String = Self.pickLanguage(Locale.preferredLanguages, available: UITextChecker.availableLanguages)
    private var cache: [String: Bool] = [:]

    /// The checker language for the user's preferred languages: the first one the device has a dictionary for, else en_US.
    static func pickLanguage(_ preferred: [String], available: [String]) -> String {
        let have = Dictionary(available.map { ($0.replacingOccurrences(of: "-", with: "_").lowercased(), $0) }, uniquingKeysWith: { a, _ in a })
        for p in preferred {
            let key = p.replacingOccurrences(of: "-", with: "_").lowercased()
            if let l = have[key] { return l }
            let lang = key.split(separator: "_").first.map(String.init) ?? key
            if let l = have[lang] ?? have.first(where: { $0.key.hasPrefix(lang + "_") })?.value { return l }
        }
        return "en_US"
    }

    // MARK: Words (pure)

    private static func inner(_ c: unichar) -> Bool {
        guard let u = Unicode.Scalar(c) else { return true } // a surrogate half: part of a letter outside the BMP
        return CharacterSet.letters.contains(u) || CharacterSet.decimalDigits.contains(u) || c == 0x5F
    }
    private static func apos(_ c: unichar) -> Bool { c == 0x27 || c == 0x2019 }
    private static func space(_ c: unichar) -> Bool {
        c == 0xFFFC || c == 0x2028 || (Unicode.Scalar(c).map { CharacterSet.whitespacesAndNewlines.contains($0) } ?? false)
    }

    /// A URL, an email address or a path: never checked.
    static func isAddress(_ t: String) -> Bool {
        let l = t.lowercased()
        return t.contains("://") || l.hasPrefix("www.") || t.contains("@") || l.hasPrefix("mailto:") || t.contains("\\")
            || (t.contains("/") && t.contains("."))
    }

    /// One letter, any digit or underscore, ALL-CAPS (two letters or more): not checked.
    static func skipped(_ word: String) -> Bool {
        var letters = 0, upper = 0
        for s in word.unicodeScalars {
            if CharacterSet.decimalDigits.contains(s) || s == "_" { return true }
            if CharacterSet.letters.contains(s) {
                letters += 1
                if CharacterSet.uppercaseLetters.contains(s) { upper += 1 }
            }
        }
        return letters < 2 || upper == letters
    }

    /// The words to check in `text` (UTF-16 ranges). `skip` says whether a range must not be checked (link, code).
    static func words(in text: NSString, skip: (NSRange) -> Bool) -> [NSRange] {
        var out: [NSRange] = []
        let n = text.length
        var i = 0
        while i < n {
            while i < n, space(text.character(at: i)) { i += 1 }
            if i >= n { break }
            let s = i
            while i < n, !space(text.character(at: i)) { i += 1 }
            if isAddress(text.substring(with: NSRange(location: s, length: i - s))) { continue }
            var j = s
            while j < i {
                while j < i, !inner(text.character(at: j)) { j += 1 }
                if j >= i { break }
                let ws = j
                while j < i, inner(text.character(at: j)) || (apos(text.character(at: j)) && j + 1 < i && inner(text.character(at: j + 1))) { j += 1 }
                let r = NSRange(location: ws, length: j - ws)
                if skipped(text.substring(with: r)) || skip(r) { continue }
                out.append(r)
            }
        }
        return out
    }

    /// The word as the checker sees it: a typographic apostrophe becomes a plain one.
    static func normalise(_ w: String) -> String { w.replacingOccurrences(of: "\u{2019}", with: "'") }

    // MARK: Checking

    private func misspelled(_ word: String) -> Bool {
        let w = Self.normalise(word)
        if let c = cache[w] { return c }
        let r = checker.rangeOfMisspelledWord(in: w, range: NSRange(location: 0, length: (w as NSString).length), startingAt: 0, wrap: false, language: language)
        let bad = r.location != NSNotFound
        if cache.count >= Self.maxCache { cache.removeAll() }
        cache[w] = bad
        return bad
    }

    /// The misspelled words of a box. Text that isn't prose is left alone: a link (`nvHref`) and code (a monospaced font).
    func issues(text: NSString, attributed: NSAttributedString) -> [SpellIssue] {
        guard text.length > 0, attributed.length == text.length else { return [] }
        let found = Self.words(in: text) { r in
            if attributed.attribute(.nvHref, at: r.location, effectiveRange: nil) != nil { return true }
            if let f = attributed.attribute(.font, at: r.location, effectiveRange: nil) as? UIFont,
               f.fontDescriptor.symbolicTraits.contains(.traitMonoSpace) { return true }
            return false
        }
        return found.compactMap { r in
            let w = text.substring(with: r)
            return misspelled(w) ? SpellIssue(range: r, word: w) : nil
        }
    }

    /// Up to five corrections for `word`, never the word itself.
    func suggestions(for word: String) -> [String] {
        let w = Self.normalise(word)
        let guesses = checker.guesses(forWordRange: NSRange(location: 0, length: (w as NSString).length), in: w, language: language) ?? []
        var seen = Set<String>()
        return guesses.filter { !$0.isEmpty && $0 != word && seen.insert($0).inserted }.prefix(Self.maxSuggestions).map { $0 }
    }

    /// "Ignore": the word isn't marked again while the app runs.
    func ignore(_ word: String) {
        checker.ignoreWord(Self.normalise(word))
        cache.removeAll()
    }

    /// "Learn Spelling": the word joins the device's dictionary (as the keyboard's own "Learn").
    func learn(_ word: String) {
        UITextChecker.learnWord(Self.normalise(word))
        cache.removeAll()
    }
}
