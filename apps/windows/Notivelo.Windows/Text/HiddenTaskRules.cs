using N = Notivelo.Native;

namespace Notivelo.Windows.Text;

/// <summary>"Show completed tasks" off: which lines of a box are hidden. A completed task's line goes with everything under it, unless an
/// open task is somewhere under it: an open task is never hidden (the web's hideDoneTasks.ts, the same on every app).</summary>
public static class HiddenTaskRules
{
    /// <summary>For each line whether it is hidden, and the ids of the hidden completed tasks (for <c>EditorSession.SetHiddenTasks</c>).
    /// <paramref name="done"/>: a task's state, null when it isn't known here (another workspace's, deleted): never a reason to hide or keep.</summary>
    public static (bool[] Hidden, string[] Tasks) Of(IReadOnlyList<N.ViewLine> lines, Func<string, bool?> done)
    {
        var hidden = new bool[lines.Count];
        var tasks = new List<string>();
        var depths = lines.Select(l => l.Containers.Count(c => c == "taskRef")).ToArray();
        for (var i = 0; i < lines.Count; i++)
        {
            if (lines[i].Kind != "taskRef" || lines[i].TaskId is not { } id || done(id) != true) continue;
            var end = i + 1;
            var open = false;
            for (; end < lines.Count && depths[end] > depths[i]; end++)
                if (lines[end].Kind == "taskRef" && lines[end].TaskId is { } under && done(under) == false) open = true;
            if (open) continue;
            tasks.Add(id);
            for (; i < end; i++) hidden[i] = true;
            i--;
        }
        return (hidden, tasks.ToArray());
    }
}
