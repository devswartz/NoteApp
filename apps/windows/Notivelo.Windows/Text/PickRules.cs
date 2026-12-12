namespace Notivelo.Windows.Text;

/// <summary>Picked lines and block drags (left10): the pure parts. The engine owns the picks (<c>pick*</c> calls on a box's session); these are the rules around them
/// that need no session: which half of a line a drop lands in, whether a picked range touches a block, how the clipboard text of several boxes is joined, and what a drop does.</summary>
public static class PickRules
{
    /// <summary>What a drop does.</summary>
    public enum Drop { None, Within, Across }

    /// <summary>A drop below the middle of a line goes after that line's block, above it goes before (the web's drop cursor).</summary>
    public static bool After(double top, double height, double y) => y > top + height / 2;

    /// <summary>Whether any picked range (view offsets, from less than to) shares a character, or an edge of an empty block, with a block's range.</summary>
    public static bool Touches(IEnumerable<(int From, int To)> picks, int blockFrom, int blockTo) =>
        picks.Any(p => p.To > p.From && (blockFrom == blockTo ? p.From <= blockFrom && p.To >= blockFrom : p.From < blockTo && p.To > blockFrom));

    /// <summary>The same box and a target inside the block that is taken: nothing happens; the same box otherwise moves within itself; another box takes and inserts.</summary>
    public static Drop Plan(bool sameBox, int targetLine, int firstLine, int lastLine) =>
        sameBox ? (targetLine >= firstLine && targetLine <= lastLine ? Drop.None : Drop.Within) : Drop.Across;

    /// <summary>The clipboard text and HTML of several boxes' picks, in the order given (the page's reading order): text one box per line, HTML end to end. Boxes with nothing are left out.</summary>
    public static (string Text, string Html) Join(IEnumerable<(string Text, string Html)> parts)
    {
        var kept = parts.Where(p => p.Text.Length > 0 || p.Html.Length > 0).ToList();
        return (string.Join("\n", kept.Select(p => p.Text)), string.Concat(kept.Select(p => p.Html)));
    }

    /// <summary>The boxes of a page in reading order: top to bottom (rows 20 px apart count as one), then left to right.</summary>
    public static IEnumerable<T> ReadingOrder<T>(IEnumerable<T> boxes, Func<T, (double X, double Y)> at) =>
        boxes.OrderBy(b => Math.Round(at(b).Y / 20)).ThenBy(b => at(b).X);

    /// <summary>The next or previous box in reading order (for "Move to next box"); null at either end.</summary>
    public static T? Neighbour<T>(IReadOnlyList<T> ordered, T from, bool next) where T : class
    {
        var i = ordered.ToList().IndexOf(from);
        if (i < 0) return null;
        var j = next ? i + 1 : i - 1;
        return j >= 0 && j < ordered.Count ? ordered[j] : null;
    }
}
