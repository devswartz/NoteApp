using System.Globalization;

namespace Notivelo.Windows.Data;

/// <summary>The Trash list's order and words (the web's TrashView.tsx <c>describe</c>): pages, sections, notebooks and tasks newest first, and the line under each name.
/// Pure, so the unit tests cover it.</summary>
public static class TrashListRules
{
    private static DateTimeOffset? When(string? iso) =>
        iso is not null && DateTimeOffset.TryParse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var d) ? d : null;

    /// <summary>Newest deletion first; entries without a time keep their order after the others.</summary>
    public static IReadOnlyList<TrashItem> Newest(IEnumerable<TrashItem> items) =>
        items.Select((t, i) => (t, i)).OrderByDescending(x => When(x.t.DeletedAt) ?? DateTimeOffset.MinValue).ThenBy(x => x.i).Select(x => x.t).ToList();

    private static string Plural(int n, string one) => $"{n} {one}{(n == 1 ? "" : "s")}";

    /// <summary>"from NB › Sec · 2 subtasks · deleted 3 days ago by Ann · removed in 57 days".</summary>
    public static string Describe(TrashItem i, DateTimeOffset now)
    {
        var parts = new List<string>();
        if (i.Path.Length > 0) parts.Add("from " + i.Path);
        if (i.IsTask)
        {
            if (i.Tasks > 0) parts.Add(Plural(i.Tasks, "subtask"));
        }
        else
        {
            var bits = new[] { i.Sections > 0 ? Plural(i.Sections, "subsection") : "", i.Pages > 0 ? Plural(i.Pages, "page") : "", i.Tasks > 0 ? Plural(i.Tasks, "task") : "" }.Where(b => b.Length > 0).ToList();
            if (bits.Count > 0) parts.Add(string.Join(", ", bits));
        }
        var deleted = "deleted";
        if (When(i.DeletedAt) is { } at)
        {
            var ago = Math.Max(0, (int)Math.Floor((now - at).TotalDays));
            deleted += ago == 0 ? " today" : $" {Plural(ago, "day")} ago";
        }
        if (i.DeletedBy.Length > 0) deleted += " by " + i.DeletedBy;
        parts.Add(deleted);
        parts.Add("removed in " + Plural(i.DaysLeft, "day"));
        return string.Join(" · ", parts);
    }

    /// <summary>The name shown: a task without a title reads "Untitled task", the others "Untitled".</summary>
    public static string Name(TrashItem i) => i.Name.Trim().Length > 0 ? i.Name : i.IsTask ? "Untitled task" : "Untitled";
}
