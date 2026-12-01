namespace Notivelo.Windows.Text;

/// <summary>One row of the spelling part of the right-click menu: a suggestion, "Ignore" or "Add to dictionary".</summary>
public sealed record SpellEntry(string Kind, string Text, string Id);

/// <summary>left22: spellcheck (PARITY 125), the XAML-free half. Splits a line into the words a browser's contenteditable would check (offsets in UTF-16 units
/// of the line), applies its skip rules (links, code, URLs, emails, digits, ALL-CAPS), the "caret is inside the word" rule and the menu's rows.</summary>
public static class SpellRules
{
    public const int MaxSuggestions = 5;
    public const int MaxCache = 20000;

    /// <summary>A word to check: <see cref="Start"/> and <see cref="Len"/> are line-relative.</summary>
    public readonly record struct Word(int Start, int Len)
    {
        public int End => Start + Len;
    }

    private static bool Inner(char c) => char.IsLetter(c) || char.IsDigit(c) || c == '_';
    private static bool Apos(char c) => c == '\'' || c == '’';

    /// <summary>The words to check in <paramref name="text"/>. <paramref name="skip"/> are line-relative [Start, End) ranges that are never checked (code, links);
    /// a word touching one is dropped whole.</summary>
    public static List<Word> Words(string text, IReadOnlyList<(int Start, int End)>? skip)
    {
        var res = new List<Word>();
        var n = text.Length;
        var i = 0;
        while (i < n)
        {
            while (i < n && char.IsWhiteSpace(text[i])) i++;
            if (i >= n) break;
            var s = i;
            while (i < n && !char.IsWhiteSpace(text[i])) i++;
            if (IsAddress(text.Substring(s, i - s))) continue;
            // inside a whitespace-delimited token, words are runs of letters/digits/underscore with apostrophes between them
            var j = s;
            while (j < i)
            {
                while (j < i && !Inner(text[j])) j++;
                if (j >= i) break;
                var ws = j;
                while (j < i && (Inner(text[j]) || (Apos(text[j]) && j + 1 < i && Inner(text[j + 1])))) j++;
                var we = j;
                if (Skipped(text.AsSpan(ws, we - ws))) continue;
                if (skip is not null && skip.Any(r => r.Start < we && r.End > ws)) continue;
                res.Add(new Word(ws, we - ws));
            }
        }
        return res;
    }

    /// <summary>A URL, an email address or a path: never checked.</summary>
    public static bool IsAddress(string t) =>
        t.Contains("://", StringComparison.Ordinal) || t.StartsWith("www.", StringComparison.OrdinalIgnoreCase) || t.Contains('@') ||
        t.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase) || t.Contains('\\') || (t.Contains('/') && t.Contains('.'));

    /// <summary>Words that are not checked: one letter, any digit or underscore, ALL-CAPS (two letters or more).</summary>
    public static bool Skipped(ReadOnlySpan<char> word)
    {
        var letters = 0; var upper = 0;
        foreach (var c in word)
        {
            if (char.IsDigit(c) || c == '_') return true;
            if (char.IsLetter(c)) { letters++; if (char.IsUpper(c)) upper++; }
        }
        return letters < 2 || upper == letters;
    }

    /// <summary>A browser leaves the word alone while the caret is in it or touches either end.</summary>
    public static bool CaretInside(int start, int len, int caret) => caret >= start && caret <= start + len;

    /// <summary>The word as the checker should see it: a typographic apostrophe becomes a plain one.</summary>
    public static string Normalise(string word) => word.Replace('’', '\'');

    /// <summary>The menu rows for a misspelled word: up to five distinct suggestions, then Ignore and Add to dictionary.</summary>
    public static List<SpellEntry> Entries(string word, IEnumerable<string> suggestions)
    {
        var res = new List<SpellEntry>();
        foreach (var s in suggestions.Where(s => !string.IsNullOrWhiteSpace(s) && !string.Equals(s, word, StringComparison.Ordinal)).Distinct().Take(MaxSuggestions))
            res.Add(new SpellEntry("suggest", s, "spell-suggestion-" + res.Count));
        res.Add(new SpellEntry("ignore", "Ignore", "spell-ignore"));
        res.Add(new SpellEntry("add", "Add to dictionary", "spell-add"));
        return res;
    }

    /// <summary>The suggestion with the original's capital letter kept ("Teh" suggested as "the" is offered as "The").</summary>
    public static string MatchCase(string original, string suggestion) =>
        original.Length > 0 && suggestion.Length > 0 && char.IsUpper(original[0]) && char.IsLower(suggestion[0]) && !original.Skip(1).Any(char.IsUpper)
            ? char.ToUpperInvariant(suggestion[0]) + suggestion[1..]
            : suggestion;

    /// <summary>The languages to try, in order: the user's, then en-US.</summary>
    public static IEnumerable<string> Languages(string? ui)
    {
        if (!string.IsNullOrWhiteSpace(ui)) yield return ui!;
        if (!string.Equals(ui, "en-US", StringComparison.OrdinalIgnoreCase)) yield return "en-US";
    }
}
