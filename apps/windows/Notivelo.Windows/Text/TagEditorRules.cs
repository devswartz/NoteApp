using Notivelo.Windows.Data;

namespace Notivelo.Windows.Text;

/// <summary>Why a typed name can't be a tag's name (the core's <c>TagNameProblem</c>; web: src/lib/tagEditor.ts).</summary>
internal enum TagNameProblem { None, Empty, TooLong, Duplicate }

/// <summary>The rules of Settings → Workspaces → Tags (docs/design/tag-editor.md), XAML-free so they are unit tested (TagEditorRulesTests).</summary>
internal static class TagEditorRules
{
    public const int NameMax = 40;

    /// <summary>The nine colours of a tag (the web's tag editor palette).</summary>
    public static readonly IReadOnlyList<string> Colours = new[] { "#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6", "#64748b" };

    /// <summary>The name as the server stores it: leading <c>#</c> dropped, trimmed.</summary>
    public static string Clean(string raw) => (raw ?? "").Trim().TrimStart('#').Trim();

    /// <summary>Why <paramref name="raw"/> can't name a tag. <paramref name="exceptId"/>: the tag being renamed (its own name is fine). Case-insensitive, like the server.</summary>
    public static TagNameProblem Problem(string raw, IEnumerable<TagInfo> tags, string? exceptId = null)
    {
        var name = Clean(raw);
        if (name.Length == 0) return TagNameProblem.Empty;
        if (name.Length > NameMax) return TagNameProblem.TooLong;
        return tags.Any(t => t.Id != exceptId && string.Equals(t.Name, name, StringComparison.OrdinalIgnoreCase)) ? TagNameProblem.Duplicate : TagNameProblem.None;
    }

    /// <summary>Anyone who can edit adds tags; viewers only look.</summary>
    public static bool CanAdd(string? role) => role is not (null or "viewer");

    /// <summary>Owners and admins rename, recolour and delete.</summary>
    public static bool CanManage(string? role) => role is "owner" or "admin";

    /// <summary>The colour a new tag starts with: the next of the nine in the cycle.</summary>
    public static string NextColour(int tagCount, IReadOnlyList<string> colours) => colours[tagCount % colours.Count];
}
