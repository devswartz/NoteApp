using System.Globalization;

namespace Notivelo.Windows.Text;

/// <summary>A workspace's icon and colour as the server keeps them (the core's <c>WorkspaceLook</c>): a preset id or "emoji:…" (null: the folder), and a
/// "#rrggbb" colour (null: no colour).</summary>
public sealed record WsLook(string? Icon, string? Color);

/// <summary>The XAML-free rules of the workspace icon (the web's shared/workspaceIcons.ts and WorkspaceIcon.css) and of Move up / Move down.</summary>
public static class WorkspaceLookRules
{
    /// <summary>The presets in the picker's order: the id the server keeps, the word people see, and the Lucide glyph drawn.</summary>
    public static readonly IReadOnlyList<(string Id, string Label, string Glyph)> Presets = new[]
    {
        ("folder", "Folder", "folder"), ("home", "Personal", "house"), ("briefcase", "Work", "briefcase"), ("church", "Church", "church"),
        ("school", "School", "school"), ("team", "Team", "users"), ("heart", "Heart", "heart"), ("star", "Star", "star"),
    };

    /// <summary>The picker's colours, after "No colour".</summary>
    public static readonly IReadOnlyList<string> Colors = new[] { "#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6", "#64748b" };

    public static readonly IReadOnlyDictionary<string, WsLook> None = new Dictionary<string, WsLook>();

    public const string EmojiPrefix = "emoji:";
    /// <summary>The tile's proportions: corner radius, glyph and emoji as a share of its edge; the colour's share in the fill and the border.</summary>
    public const double Corner = 0.28, GlyphShare = 0.62, EmojiShare = 0.66, Fill = 0.16, EmojiFill = 0.18, Edge = 0.30, Stroke = 2.1;

    public const string Title = "Icon";
    public const string Help = "Shown wherever this workspace is named, so it never looks like a notebook.";
    public const string HelpLocked = "Only owners and admins can change it.";
    public const string EmojiButton = "Emoji…";
    public const string EmojiPlaceholder = "Type or paste an emoji";
    public const string EmojiError = "One emoji, please";
    public const string EmojiHint = "Win + . opens the emoji picker";
    public const string NoColor = "No colour";

    /// <summary>The emoji of an "emoji:…" icon, null for a preset.</summary>
    public static string? Emoji(string? icon) =>
        icon is not null && icon.StartsWith(EmojiPrefix, StringComparison.Ordinal) && icon.Length > EmojiPrefix.Length ? icon[EmojiPrefix.Length..] : null;

    /// <summary>The preset an icon stands for: the folder for none, an emoji or one this version doesn't know.</summary>
    public static string PresetId(string? icon) => Presets.Any(p => p.Id == icon) ? icon! : "folder";

    /// <summary>The Lucide glyph of an icon (the folder unless it is a known preset).</summary>
    public static string Glyph(string? icon) => Presets.FirstOrDefault(p => p.Id == icon).Glyph ?? "folder";

    /// <summary>A "#rrggbb" colour in lower case, or null when the text isn't one (drawn as no colour).</summary>
    public static string? Color(string? color)
    {
        if (color is not { Length: 7 } || color[0] != '#') return null;
        for (var i = 1; i < 7; i++) if (!Uri.IsHexDigit(color[i])) return null;
        return color.ToLowerInvariant();
    }

    /// <summary>What is typed as an icon: "emoji:…" for one emoji, else null. The core has the same rule (<c>workspace_emoji_icon</c>) and the server the final word;
    /// this one serves the sample data and the tests.</summary>
    public static string? EmojiIcon(string typed)
    {
        var t = typed.Trim();
        if (t.Length == 0 || new StringInfo(t).LengthInTextElements != 1) return null;
        var first = char.ConvertToUtf32(t, 0);
        var keycap = t.EndsWith('\u20e3');
        if (first < 0x80 && !keycap) return null;
        if (first < 0x2000 && !keycap && first is not (0xa9 or 0xae)) return null;
        return EmojiPrefix + t;
    }

    /// <summary>Workspaces in the saved order; the ones it doesn't name follow in the order they came.</summary>
    public static IReadOnlyList<T> InOrder<T>(IEnumerable<T> list, Func<T, string> id, IReadOnlyList<string> order)
    {
        var at = new Dictionary<string, int>();
        for (var i = 0; i < order.Count; i++) at.TryAdd(order[i], i);
        return list.Select((w, i) => (w, i)).OrderBy(x => at.TryGetValue(id(x.w), out var o) ? o : int.MaxValue).ThenBy(x => x.i).Select(x => x.w).ToList();
    }

    /// <summary>"Move up" is offered: more than one workspace and this one isn't the first.</summary>
    public static bool CanMoveUp(IReadOnlyList<string> ids, string id) => ids.Count > 1 && ids.IndexOf(id) > 0;

    /// <summary>"Move down" is offered: more than one workspace and this one isn't the last.</summary>
    public static bool CanMoveDown(IReadOnlyList<string> ids, string id) => ids.Count > 1 && ids.IndexOf(id) is >= 0 and var i && i < ids.Count - 1;

    /// <summary>The list with one workspace moved a step up (-1) or down (+1); null when it can't move.</summary>
    public static IReadOnlyList<string>? Moved(IReadOnlyList<string> ids, string id, int delta)
    {
        var from = ids.IndexOf(id);
        var to = from + delta;
        if (from < 0 || delta == 0 || to < 0 || to >= ids.Count) return null;
        var next = ids.ToList();
        next.RemoveAt(from);
        next.Insert(to, id);
        return next;
    }

    private static int IndexOf(this IReadOnlyList<string> ids, string id)
    {
        for (var i = 0; i < ids.Count; i++) if (ids[i] == id) return i;
        return -1;
    }
}
