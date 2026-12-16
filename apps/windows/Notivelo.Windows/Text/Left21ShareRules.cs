using Notivelo.Windows.Data;
using System.Text;
using System.Text.Json;

namespace Notivelo.Windows.Text;

/// <summary>What another app shared with Notivelo (Windows' Share target): the text, the web link and the title the sender gave, each as it came.</summary>
public sealed record SharedItem(string Text, string? Url, string? Title);

/// <summary>What a shared item becomes (the web's <c>shareContent</c> in capacitor.ts, as Apple's <c>ShareContent</c> does): a quick-add line, or a note's title and paragraphs.</summary>
public sealed record ShareContent(string QuickAdd, string Title, IReadOnlyList<string> Paragraphs, string? Url);

/// <summary>left21: the share target's rules, with no WinUI (the unit tests compile this file). The iOS Share Extension accepts text and web links only (no images or files), so does the
/// manifest declaration; "Add as task" fills quick add, "Save as note" makes a page in the Inbox section (or the first section) with the same wording as iOS.</summary>
public static class ShareRules
{
    public const int MaxText = 20_000, MaxTitle = 300;

    private static bool IsWebUrl(string s) => s.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || s.StartsWith("https://", StringComparison.OrdinalIgnoreCase);

    /// <summary>Clean what arrived (the extension's <c>load</c>): only http(s) links count; a text that is just a link is the link; a text equal to the link is dropped; sizes are capped.</summary>
    public static SharedItem Normalise(string? text, string? url, string? title)
    {
        var t = (text ?? "").Trim();
        var u = url?.Trim();
        if (string.IsNullOrEmpty(u) || !IsWebUrl(u) || u.Any(char.IsWhiteSpace)) u = null;
        if (u is null && IsWebUrl(t) && !t.Any(char.IsWhiteSpace)) { u = t; t = ""; }
        if (u is not null && t == u) t = "";
        var h = (title ?? "").Trim();
        if (t.Length > MaxText) t = t[..MaxText];
        if (h.Length > MaxTitle) h = h[..MaxTitle];
        return new SharedItem(t, u, h.Length == 0 ? null : h);
    }

    /// <summary>Whether there is anything to save.</summary>
    public static bool CanSave(SharedItem i) => i.Text.Length > 0 || i.Url is not null || i.Title is not null;

    /// <summary>The grey preview in the dialog: the title, the text and the link, one per line.</summary>
    public static string Preview(SharedItem i)
    {
        var parts = new[] { i.Title, i.Text.Length > 0 ? i.Text : null, i.Url }.Where(p => !string.IsNullOrEmpty(p));
        var s = string.Join("\n", parts);
        return s.Length == 0 ? "Nothing to share" : s;
    }

    private static string Cut(string s, int n) => s.Length <= n ? s : s[..n];

    public static ShareContent Content(SharedItem i)
    {
        var url = i.Url is { } u && IsWebUrl(u) ? u : null;
        var lines = i.Text.Split(new[] { "\r\n", "\n", "\r" }, StringSplitOptions.None).Select(l => l.Trim()).Where(l => l.Length > 0).ToList();
        var explicitTitle = (i.Title ?? "").Trim();
        var host = "";
        if (url is not null && Uri.TryCreate(url, UriKind.Absolute, out var parsed)) host = parsed.Host.StartsWith("www.", StringComparison.OrdinalIgnoreCase) ? parsed.Host[4..] : parsed.Host;
        var first = lines.Count > 0 ? lines[0] : "";
        var pick = explicitTitle.Length > 0 ? explicitTitle : first.Length > 0 ? first : host.Length > 0 ? host : "Shared note";
        var paragraphs = explicitTitle.Length > 0 ? lines : lines.Skip(1).ToList();
        if (explicitTitle.Length == 0 && first.Length > 120) paragraphs.Insert(0, first);
        var head = explicitTitle.Length > 0 ? explicitTitle : first;
        var quick = string.Join(" ", new[] { Cut(head, 200), url }.Where(p => !string.IsNullOrEmpty(p)));
        return new ShareContent(quick, Cut(pick, 120), paragraphs, url);
    }

    /// <summary>The note's body as Markdown (the core's importer reads it): each paragraph, then the link; null when there is nothing but the title.</summary>
    public static string? BodyMarkdown(ShareContent c)
    {
        var blocks = c.Paragraphs.Select(EscapeLine).ToList();
        if (c.Url is { } u) blocks.Add("[" + EscapeLine(u) + "](" + u.Replace(" ", "%20").Replace("(", "%28").Replace(")", "%29") + ")");
        return blocks.Count == 0 ? null : string.Join("\n\n", blocks);
    }

    /// <summary>Shared text is plain: keep Markdown from reading it as formatting.</summary>
    public static string EscapeLine(string line)
    {
        var sb = new StringBuilder();
        foreach (var ch in line)
        {
            if (ch is '\\' or '`' or '*' or '_' or '[' or ']' or '<' or '>') sb.Append('\\');
            sb.Append(ch);
        }
        var s = sb.ToString();
        if (s.Length > 0 && (s[0] is '#' or '-' or '+' or '=' or '|' or '~')) s = "\\" + s;
        var d = 0;
        while (d < s.Length && char.IsAsciiDigit(s[d])) d++;
        if (d > 0 && d < s.Length && s[d] is '.' or ')') s = s[..d] + "\\" + s[d..];
        return s;
    }

    /// <summary>"Inbox" if a section has that name, else the first section (the web's <c>inboxSection</c>): notebooks in order, sections in order, nested ones after their parent. Null with no section.</summary>
    public static string? InboxSection(IReadOnlyList<Notebook> notebooks)
    {
        var all = new List<Section>();
        void Walk(IReadOnlyList<Section> list) { foreach (var s in list) { all.Add(s); Walk(s.Children); } }
        foreach (var n in notebooks) Walk(n.Sections);
        return (all.FirstOrDefault(s => s.Name.Trim().Equals("inbox", StringComparison.OrdinalIgnoreCase)) ?? all.FirstOrDefault())?.Id;
    }

    /// <summary>The toast after "Save as note": the section's name (Inbox, or the first section when there is no Inbox).</summary>
    public static string SavedTo(IReadOnlyList<Notebook> notebooks, string sectionId)
    {
        string? Find(IReadOnlyList<Section> list) { foreach (var s in list) { if (s.Id == sectionId) return s.Name; if (Find(s.Children) is { } n) return n; } return null; }
        foreach (var n in notebooks) if (Find(n.Sections) is { } name && name.Trim().Length > 0) return "Saved to " + name.Trim();
        return "Saved";
    }

    // ---- the second launch hands its item to the running app (the way a notivelo:// link goes: WM_COPYDATA), as JSON ----

    public static string ToWire(SharedItem i) => JsonSerializer.Serialize(new Dictionary<string, string?> { ["t"] = i.Text, ["u"] = i.Url, ["h"] = i.Title });

    public static SharedItem? FromWire(string? wire)
    {
        if (string.IsNullOrEmpty(wire)) return null;
        try
        {
            var d = JsonSerializer.Deserialize<Dictionary<string, string?>>(wire);
            if (d is null) return null;
            d.TryGetValue("t", out var t); d.TryGetValue("u", out var u); d.TryGetValue("h", out var h);
            var item = Normalise(t, u, h);
            return CanSave(item) ? item : null;
        }
        catch (JsonException) { return null; }
    }
}
