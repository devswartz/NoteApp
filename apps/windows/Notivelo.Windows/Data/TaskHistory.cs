namespace Notivelo.Windows.Data;

/// <summary>One batch task change on Undo/Redo: <c>back</c> takes it back, <c>again</c> makes it once more (each gives a sentence when it fails).
/// A step's calls run one after another.</summary>
public sealed class TaskStep
{
    private readonly Func<Task<string?>> _back, _again;
    private Task _last = Task.CompletedTask;

    internal TaskStep(string scope, Func<Task<string?>> back, Func<Task<string?>> again, Action<string> failed)
    {
        Scope = scope; _back = back; _again = again; Failed = failed;
    }

    /// <summary>The page it was made on ("": off a page).</summary>
    public string Scope { get; }
    /// <summary>The page counter's number (0 off a page), which orders it among the page's own steps.</summary>
    public ulong Stamp { get; set; }
    /// <summary>It was taken back (and not made again).</summary>
    public bool Undone { get; internal set; }
    private Action<string> Failed { get; }

    internal Task Run(bool redo, TaskHistory history) => _last = Next(_last, redo, history);

    private async Task Next(Task before, bool redo, TaskHistory history)
    {
        await before;
        string? error;
        try { error = await (redo ? _again() : _back()); }
        catch (Exception e) { error = e.Message; }
        if (error is null) return;
        history.Drop(this);
        Failed(error);
    }
}

/// <summary>The batch task changes that can be undone and redone, per page and for the Tasks views (the web's taskHistory).</summary>
public sealed class TaskHistory
{
    private const int Limit = 100;
    private sealed record Stacks(List<TaskStep> Undo, List<TaskStep> Redo);
    private readonly Dictionary<string, Stacks> _scopes = new();

    /// <summary>Where a change made with <paramref name="pageId"/> on screen is kept: that page's own steps, loaded or not ("": the Tasks views).</summary>
    public static string ScopeOf(string? pageId) => pageId ?? "";

    private Stacks Of(string scope)
    {
        if (!_scopes.TryGetValue(scope, out var s)) _scopes[scope] = s = new Stacks(new(), new());
        return s;
    }

    public TaskStep Record(string scope, Func<Task<string?>> back, Func<Task<string?>> again, Action<string> failed)
    {
        var step = new TaskStep(scope, back, again, failed);
        var s = Of(scope);
        s.Undo.Add(step);
        if (s.Undo.Count > Limit) s.Undo.RemoveAt(0);
        s.Redo.Clear();
        return step;
    }

    /// <summary>The step undo (or, <paramref name="redo"/>, redo) would take.</summary>
    public TaskStep? Top(string scope, bool redo)
    {
        if (!_scopes.TryGetValue(scope, out var s)) return null;
        var list = redo ? s.Redo : s.Undo;
        return list.Count == 0 ? null : list[^1];
    }

    /// <summary>Take the top step off one stack, onto the other, and run it. Null: there was none.</summary>
    public Task? Step(string scope, bool redo)
    {
        if (Top(scope, redo) is not { } step) return null;
        var s = _scopes[scope];
        var (from, to) = redo ? (s.Redo, s.Undo) : (s.Undo, s.Redo);
        from.RemoveAt(from.Count - 1);
        to.Add(step);
        step.Undone = !redo;
        return step.Run(redo, this);
    }

    /// <summary>A toast's Undo of a step that newer ones have been put on: take it back where it is (it can't be made again).</summary>
    public Task TakeOut(TaskStep step)
    {
        if (step.Undone) return Task.CompletedTask;
        Drop(step);
        step.Undone = true;
        return step.Run(false, this);
    }

    public void Drop(TaskStep step)
    {
        if (!_scopes.TryGetValue(step.Scope, out var s)) return;
        s.Undo.Remove(step);
        s.Redo.Remove(step);
    }

    /// <summary>A new change on the page: nothing there can be made again.</summary>
    public void ClearRedo(string scope) { if (_scopes.TryGetValue(scope, out var s)) s.Redo.Clear(); }

    /// <summary>The page is no longer open, so its steps go, as its own history does.</summary>
    public void Forget(string scope) => _scopes.Remove(scope);
}
