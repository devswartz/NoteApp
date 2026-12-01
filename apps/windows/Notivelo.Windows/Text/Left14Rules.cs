namespace Notivelo.Windows.Text;

// left14: the XAML-free rules of the batch. Unit tested in Left14RulesTests.

/// <summary>Toggle blocks open and close on the reader's side only (the web's Toggle is <c>persist: false</c>: the open state is not part of the page).</summary>
internal static class ToggleRules
{
    /// <summary>Which toggle (in document order, as <c>DocInfo.DetailsOpen</c> counts them) a line belongs to: the summary line itself, or a line of its content.
    /// -1 for any other line. A summary counts once per line, as the layout does.</summary>
    public static int IndexOfLine(IReadOnlyList<(bool Summary, bool Content)> lines, int line)
    {
        if (line < 0 || line >= lines.Count) return -1;
        if (!lines[line].Summary && !lines[line].Content) return -1;
        var idx = -1;
        for (var i = 0; i <= line; i++) if (lines[i].Summary) idx++;
        return idx;
    }

    /// <summary>Whether a toggle shows its content: what the document says, turned over once per click.</summary>
    public static bool IsOpen(bool inDocument, bool flipped) => inDocument != flipped;

    /// <summary>The flips that still mean something after the document's toggles changed in number (a toggle was added or removed): none, so no toggle shows the wrong state.</summary>
    public static HashSet<int> KeepFlips(HashSet<int> flips, int oldCount, int newCount) => oldCount == newCount ? flips : new HashSet<int>();

    public static string MenuText(bool open) => open ? "Collapse toggle" : "Expand toggle";
}
