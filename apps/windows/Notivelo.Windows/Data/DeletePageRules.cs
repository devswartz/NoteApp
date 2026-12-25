namespace Notivelo.Windows.Data;

/// <summary>The words of deleting a page that has open tasks (the web's trash.ts <c>moveToTrash</c>): the count in the question and the toast afterwards.
/// The sentences come from the string catalog (deletePage.*) and are passed in, so this is pure and the unit tests cover it.</summary>
public static class DeletePageRules
{
    /// <summary>The catalog's deletePage.* strings.</summary>
    public sealed record Words(string OpenTaskOne, Func<int, string> OpenTasks, string TaskOne, Func<int, string> Tasks,
        string Moved, Func<string, string> MovedWith, Func<string, string> WithTasks, Func<string, string> Kept);

    /// <summary>"1 open task" / "3 open tasks".</summary>
    public static string Count(int n, string one, Func<int, string> many) => n == 1 ? one : many(n);

    /// <summary>The toast: "Moved to Trash." with what went along (<paramref name="tasks"/>) and what stayed (<paramref name="kept"/>), joined as the web does.</summary>
    public static string Toast(int tasks, int kept, Words w)
    {
        var bits = new List<string>();
        if (tasks > 0) bits.Add(w.WithTasks(Count(tasks, w.TaskOne, w.Tasks)));
        if (kept > 0) bits.Add(w.Kept(Count(kept, w.OpenTaskOne, w.OpenTasks)));
        return bits.Count == 0 ? w.Moved : w.MovedWith(string.Join("; ", bits));
    }
}
