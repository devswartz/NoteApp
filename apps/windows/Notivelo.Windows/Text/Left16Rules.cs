using System.Text.Json;

namespace Notivelo.Windows.Text;

// left16: the XAML-free rules of the batch (code block language, table column widths, the rule-line grid, Assigned by, Follow). Unit tested in Left16RulesTests.

/// <summary>The code block language select (the web's <c>.code-lang</c> in <c>CodeBlockView</c>): the label a block shows and the argument of the core's <c>setCodeLanguage</c>.</summary>
internal static class CodeLanguageRules
{
    /// <summary>What the select shows for a block's <c>language</c> attribute: the choice's label, "Auto-detect" for none, the raw name for one the list doesn't know (the web adds it as an option).</summary>
    public static string Label(string? id, IEnumerable<(string Id, string Label)> choices)
    {
        var want = id ?? "";
        foreach (var c in choices) if (c.Id == want) return c.Label;
        return want;
    }

    /// <summary>The choices of the menu: the core's list, plus the block's own language when the list lacks it (as the web does).</summary>
    public static IReadOnlyList<(string Id, string Label)> Menu(IEnumerable<(string Id, string Label)> choices, string? current)
    {
        var list = choices.ToList();
        var cur = current ?? "";
        if (cur.Length > 0 && !list.Any(c => c.Id == cur)) list.Insert(0, (cur, cur));
        return list;
    }

    public static string Args(string id) => JsonSerializer.Serialize(new { language = id });
}

/// <summary>Table column widths (the web's TipTap table with <c>resizable</c>: a cell's <c>colwidth</c> is one width in points per column it spans, written by dragging a column edge).</summary>
internal static class TableColumnRules
{
    /// <summary>The narrowest a drag makes a column (prosemirror-tables' cellMinWidth, also the core's limit).</summary>
    public const double MinWidth = 25;
    /// <summary>The narrowest a column with no stored width is laid out (the web counts 25 per column without one).</summary>
    public const double AutoMin = 25;

    /// <summary>The x of every column edge (cols + 1 values, the first 0): stored widths as they are, the others share what is left of <paramref name="total"/> (none less than <see cref="AutoMin"/>).
    /// With no stored width the columns are equal; when every column has one the table is exactly their sum, so dragging the last column's edge widens (or narrows) the table, as the web does (prosemirror-tables sets the table's width when all columns have a colwidth, else a min-width with the table at 100 %).</summary>
    public static double[] Edges(IReadOnlyList<double>? widths, int cols, double total)
    {
        cols = Math.Max(1, cols);
        var w = new double[cols];
        var set = 0.0; var autos = 0;
        for (var c = 0; c < cols; c++)
        {
            var s = widths is not null && c < widths.Count ? widths[c] : 0;
            if (s > 0) { w[c] = Math.Max(MinWidth, s); set += w[c]; } else autos++;
        }
        var auto = autos == 0 ? 0 : Math.Max(AutoMin, (total - set) / autos);
        var edges = new double[cols + 1];
        for (var c = 0; c < cols; c++) edges[c + 1] = edges[c] + (w[c] > 0 ? w[c] : auto);
        return edges;
    }

    /// <summary>The width a dragged edge gives column <paramref name="col"/>: its width at the start plus the drag, whole points, not below <see cref="MinWidth"/>.</summary>
    public static double Dragged(double start, double dx) => Math.Max(MinWidth, Math.Round(start + dx));

    public static string Args(int col, double width) => JsonSerializer.Serialize(new { col, width });
}

/// <summary>Follow a collaborator (the web's <c>useFollow</c>, collabFollow.ts): the page keeps their caret in view while they move, until you scroll, click or type, or they leave.</summary>
internal static class FollowRules
{
    /// <summary>A caret nearer than this to the top or bottom of the view counts as not in view (the web's 80 px margin).</summary>
    public const double Margin = 80;

    /// <summary>The scroll offset that puts the caret in the middle of the view, or null when it is comfortably in view already.</summary>
    public static double? ScrollTarget(double caretY, double caretH, double offset, double viewport)
    {
        var top = caretY - offset;
        if (top >= Margin && top + caretH <= viewport - Margin) return null;
        return Math.Max(0, caretY + caretH / 2 - viewport / 2);
    }

    /// <summary>Whether a key you press stops following: Esc and anything but a Ctrl shortcut (the web lets shortcuts through).</summary>
    public static bool KeyStops(string key, bool ctrl) => key == "Escape" || !ctrl;

    public static string Label(string name) => "Following " + name;

    /// <summary>Whether the person is still on the page (carets or presence name them): following ends when they leave.</summary>
    public static bool Here(string id, IEnumerable<string> peopleIds) => peopleIds.Contains(id);
}

/// <summary>Error reports (the web's errorReporting.ts and errorFilter.ts, <c>POST /client-errors</c>, which only logs): what is worth sending, how often, and how a caught exception is
/// written down. Nothing personal goes: the message and stack of the exception with the user's profile folder made "~".</summary>
internal static class ErrorReportRules
{
    public const int MaxMessage = 500, MaxStack = 4000, MaxPending = 5;

    /// <summary>True for what is not worth a report: nothing to say, a cancelled operation, a lost connection (the web's shouldIgnore).</summary>
    public static bool Ignore(string? message, Exception? e = null)
    {
        if (string.IsNullOrWhiteSpace(message)) return true;
        if (e is OperationCanceledException or TaskCanceledException) return true;
        if (System.Text.RegularExpressions.Regex.IsMatch(message, @"\babort(ed)?\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase) && System.Text.RegularExpressions.Regex.IsMatch(message, "operation|request|signal", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) return true;
        return false;
    }

    public static string? Cut(string? s, int n) => string.IsNullOrEmpty(s) ? null : s.Length <= n ? s : s[..n];

    /// <summary>The text with the profile folder (and the user name in it) replaced by "~".</summary>
    public static string Scrub(string text, string profile)
    {
        if (profile.Length > 3) text = text.Replace(profile, "~", StringComparison.OrdinalIgnoreCase);
        // other absolute Windows paths lose their folders and keep the file name (a stack line then reads "in ...File.cs:line 5")
        return System.Text.RegularExpressions.Regex.Replace(text, @"[A-Za-z]:\\(?:[^\\/:*?""<>|\r\n]+\\)+", @"...\");
    }

    /// <summary>message, stack for a caught exception: the type and message, and the stack of it and its inner exceptions, cut to the server's limits.</summary>
    public static (string Message, string? Stack) Describe(Exception e, string profile)
    {
        var message = Cut(Scrub(e.GetType().Name + ": " + e.Message, profile), MaxMessage) ?? e.GetType().Name;
        return (message, Cut(Scrub(e.ToString(), profile), MaxStack));
    }

    /// <summary>The same error at most once a minute and at most five a minute in all (the web's throttle); a repeat uses no budget.</summary>
    public sealed class Throttle
    {
        private readonly List<DateTime> _sent = new();
        private readonly Dictionary<string, DateTime> _seen = new();
        private readonly Func<DateTime> _now;
        public Throttle(Func<DateTime>? now = null) { _now = now ?? (() => DateTime.UtcNow); }

        public bool Allow(string message, string? stack)
        {
            var t = _now();
            var window = TimeSpan.FromSeconds(60);
            _sent.RemoveAll(s => t - s >= window);
            foreach (var k in _seen.Where(p => t - p.Value >= window).Select(p => p.Key).ToList()) _seen.Remove(k);
            var key = message + "\n" + string.Join("\n", (stack ?? "").Split('\n').Take(6));
            if (key.Length > 1000) key = key[..1000];
            if (_seen.ContainsKey(key) || _sent.Count >= 5) return false;
            _seen[key] = t; _sent.Add(t);
            return true;
        }
    }
}

/// <summary>Export and import a workspace (the web's WorkspaceData; the server takes a zip of up to 100 MB).</summary>
internal static class WorkspaceDataRules
{
    public const long MaxImportBytes = 100L * 1024 * 1024;
    public const string ExportWords = "A .zip of this workspace: its notebooks, pages, files, tasks and people. Owners and admins can export it.";
    public const string ImportWords = "Make a new workspace from a .zip that Export workspace made. You become its owner.";

    public static string? ImportProblem(string name, long size) =>
        !name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase) ? "Pick the .zip that Export workspace made."
        : size <= 0 ? "That file is empty."
        : size > MaxImportBytes ? "That file is over the 100 MB the server takes."
        : null;

    public static string Imported(string name) => "Imported as \u201C" + name + "\u201D";
}
