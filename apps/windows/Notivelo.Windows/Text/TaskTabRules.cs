namespace Notivelo.Windows.Text;

/// <summary>Tab on the Tasks lists (the web's indentUnderAbove, taskActions.ts): the picked rows, or the row the keyboard is on, become subtasks of the
/// top-level task right above the first of them.</summary>
public static class TaskTabRules
{
    public const string NothingAbove = "No task above to put it under";

    /// <summary>The task the <paramref name="targets"/> go under: among the top-level rows on screen (<paramref name="order"/>; <paramref name="parentOf"/> answers
    /// a row's parent, null at the top level), the nearest one above the first target that is not a target itself. Null: there is none (a hint is shown).</summary>
    public static string? ParentAbove(IReadOnlyList<string> order, IReadOnlyCollection<string> targets, Func<string, string?> parentOf)
    {
        var set = new HashSet<string>(targets);
        string? above = null;
        foreach (var id in order)
        {
            if (parentOf(id) is not null) continue;   // subtask rows neither count as the first target nor take subtasks here
            if (set.Contains(id)) return above;
            above = id;
        }
        return null;
    }

    /// <summary>The toast after the move.</summary>
    public static string Said(int count, string parentTitle) =>
        count == 1 ? $"Made a subtask of “{parentTitle}”" : $"{count} tasks made subtasks of “{parentTitle}”";
}
