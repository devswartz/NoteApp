namespace Notivelo.Windows.Text;

// left13: the XAML-free rules of the batch (box keys, code copy, team order, assignee counts). Unit tested in Left13RulesTests.

/// <summary>Keys on a selected canvas box (the web's CanvasEditor onBoxKey and canvasGeom.ts).</summary>
internal static class BoxKeyRules
{
    /// <summary>Arrow keys move a selected box this far (Shift: the fine step).</summary>
    public const double Step = 10, FineStep = 1, MaxCoord = 20_000;

    private static double Clamp(double v) => Math.Round(Math.Min(Math.Max(v, 0), MaxCoord), MidpointRounding.AwayFromZero);

    /// <summary>Where a box goes when an arrow key (a VirtualKey name: Left, Right, Up, Down) nudges it; null for any other key.
    /// On a ruled page up and down move a whole rule-line unit on the grid (<c>nudgeOnGrid</c>).</summary>
    public static (double X, double Y)? Nudge(double x, double y, string key, bool fine, bool ruled)
    {
        var s = fine ? FineStep : Step;
        if (ruled && (key == "Up" || key == "Down")) return (Clamp(x), Clamp(PageSettingsRules.NudgeY(y, key == "Up")));
        return key switch
        {
            "Left" => (Clamp(x - s), Clamp(y)),
            "Right" => (Clamp(x + s), Clamp(y)),
            "Up" => (Clamp(x), Clamp(y - s)),
            "Down" => (Clamp(x), Clamp(y + s)),
            _ => null,
        };
    }

    /// <summary>The box after (dir 1) or before (dir -1) <paramref name="id"/> in reading order (top to bottom, then left to right, the id breaking ties);
    /// null at either end. With no current box, the first or the last (the web's adjacentBox).</summary>
    public static string? Adjacent(IEnumerable<(string Id, double X, double Y)> boxes, string? id, int dir)
    {
        var order = boxes.OrderBy(b => b.Y).ThenBy(b => b.X).ThenBy(b => b.Id, StringComparer.Ordinal).Select(b => b.Id).ToList();
        if (order.Count == 0) return null;
        var i = id is null ? -1 : order.IndexOf(id);
        if (i < 0) return dir == 1 ? order[0] : order[^1];
        var j = i + dir;
        return j >= 0 && j < order.Count ? order[j] : null;
    }
}

/// <summary>The code block's Copy button.</summary>
internal static class CodeCopyRules
{
    /// <summary>The text of the code block that holds line <paramref name="line"/>: its lines (they share the block's content start, <c>Pos</c>) joined with line feeds.
    /// Empty when the line isn't in a code block.</summary>
    public static string CodeBlockText(IReadOnlyList<(uint Pos, string Kind, uint Offset, uint Len)> lines, string text, int line)
    {
        if (line < 0 || line >= lines.Count || lines[line].Kind != "codeBlock") return "";
        var pos = lines[line].Pos;
        var a = line; while (a > 0 && lines[a - 1].Kind == "codeBlock" && lines[a - 1].Pos == pos) a--;
        var b = line; while (b + 1 < lines.Count && lines[b + 1].Kind == "codeBlock" && lines[b + 1].Pos == pos) b++;
        var parts = new List<string>();
        for (var i = a; i <= b; i++)
        {
            var (_, _, off, len) = lines[i];
            if (off > text.Length) continue;
            parts.Add(text.Substring((int)off, (int)Math.Min(len, text.Length - off)));
        }
        return string.Join("\n", parts);
    }
}

/// <summary>The Assignee filter menu's open-task counts (the web's FilterChips: a person's open tasks, a team heading's open tasks over all its people).</summary>
internal static class AssigneeCountRules
{
    /// <summary>Open (not done) tasks per assignee id; tasks without an assignee are not counted.</summary>
    public static Dictionary<string, int> OpenByAssignee(IEnumerable<(string? AssigneeId, bool Done)> tasks)
    {
        var d = new Dictionary<string, int>();
        foreach (var (id, done) in tasks)
            if (!done && id is not null) d[id] = d.GetValueOrDefault(id) + 1;
        return d;
    }

    /// <summary>The count a row shows: the open tasks of these people together (each person once), or null when there are none.</summary>
    public static string? Hint(IEnumerable<string> ids, IReadOnlyDictionary<string, int> open)
    {
        var n = ids.Distinct().Sum(i => open.GetValueOrDefault(i));
        return n > 0 ? n.ToString() : null;
    }
}

/// <summary>Import from OneNote (PARITY 232): the Microsoft sign-in and the notebook picker live on the web app's workspace Settings, so the native app links out to them.</summary>
internal static class OneNoteLinkRules
{
    /// <summary>The web page that holds the importer: the workspace's Settings (the importer is under General).</summary>
    public static string Url(string? server, string workspaceId) =>
        Left9Rules.LegalUrl(server, "w/" + Uri.EscapeDataString(workspaceId) + "/settings?scope=workspace");

    /// <summary>The importer is for people who can add notebooks (the web hides it from viewers).</summary>
    public static bool Offered(string? role) => role is "owner" or "admin" or "member";
}

/// <summary>"Copy link" in a page's menu (the web's notesRows.tsx): the page's web address, <c>{origin}/w/{workspace}/p/{page}</c>, on the server the app is signed in to.</summary>
internal static class PageLinkRules
{
    /// <summary>Null without a workspace or a page (sample data with nothing open): there is nothing to copy.</summary>
    public static string? Url(string? server, string? workspaceId, string? pageId) =>
        string.IsNullOrEmpty(workspaceId) || string.IsNullOrEmpty(pageId) ? null
        : Left9Rules.LegalUrl(server, "w/" + Uri.EscapeDataString(workspaceId) + "/p/" + Uri.EscapeDataString(pageId));
}
