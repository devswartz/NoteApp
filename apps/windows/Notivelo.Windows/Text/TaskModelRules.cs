namespace Notivelo.Windows.Text;

/// <summary>The pure rules of the note's picks and the task-model toasts (unit tested).</summary>
public static class NoteTaskPicks
{
    /// <summary>Pick or unpick <paramref name="id"/>; a pick on another page starts over there.</summary>
    public static void Toggle(List<string> picked, ref string? pickPage, string id, string page)
    {
        if (pickPage != page) { picked.Clear(); pickPage = page; }
        if (!picked.Remove(id)) picked.Add(id);
    }

    /// <summary>"Task" or "3 tasks".</summary>
    public static string What(int n) => n == 1 ? "Task" : n + " tasks";

    /// <summary>The toast after a paste of the task clipboard (Apple's SessionModel.pasteTasks).</summary>
    public static string PasteSaid(string kind, int n, bool queued, IReadOnlyList<string> changes)
    {
        var text = kind switch
        {
            "moved" => What(n) + " moved",
            "detached" => What(n) + " taken off " + (n == 1 ? "its page" : "their pages"),
            "duplicated" => "Pasted " + (n == 1 ? "1 copy" : n + " copies"),   // the web's words (taskPlacement.ts)
            // cut or copied in another account: new tasks from what was copied (the web's recreate)
            "recreated" => "Pasted " + (n == 1 ? "a new task" : n + " new tasks") + " (the originals aren’t in this account)",
            _ => "",
        };
        return WithNotes(text, queued, changes);
    }

    /// <summary>"· will sync when online" and the server's notes after a task change.</summary>
    public static string WithNotes(string text, bool queued, IReadOnlyList<string> changes)
    {
        if (queued) text += " · will sync when online";
        if (changes.Count > 0) text += " · " + string.Join(", ", changes);
        return text;
    }

    /// <summary>Task-model rule for the task list (docs/design/task-model.md §2): an undated subtask whose parent is listed shows only under its
    /// parent ("▸ N subtasks"); a dated one keeps its own row in its date group too, with "↳ Parent".</summary>
    public static bool HiddenUnderParent(string? parentId, bool dated, ISet<string> listed) => parentId is not null && !dated && listed.Contains(parentId);
}
