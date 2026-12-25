using N = Notivelo.Native;

namespace Notivelo.Windows.Text;

/// <summary>Enter in a task line's title field (BoxTextView.TitleEdit.cs), on the box's editing session: the engine's Enter on a task title, which makes
/// the next task line and names the pair whose settings are copied (the web's taskEnter.ts).</summary>
public static class TitleEnterRules
{
    /// <summary>Makes the task line that follows <paramref name="taskId"/> (whose title is now <paramref name="title"/>) and returns the new task's id; null
    /// when none was made (the task is not in this box, or the title is empty). The session is told the title first: it reads titles through the
    /// box's task callbacks, which don't hear of a title typed in the field, and with an empty title the engine turns the line into plain text.</summary>
    public static string? NextTask(N.EditorSession session, string taskId, string title)
    {
        if (title.Trim().Length == 0) return null;
        var known = session.BoxTaskIds();
        if (!known.Contains(taskId)) return null;
        session.Command("focusTitle", System.Text.Json.JsonSerializer.Serialize(new { id = taskId }));
        session.ReplaceRange(0, uint.MaxValue, title);
        if (!session.Key("Enter")) return null;
        return session.State().FocusTaskId is { } now && now != taskId && !known.Contains(now) ? now : null;
    }
}
