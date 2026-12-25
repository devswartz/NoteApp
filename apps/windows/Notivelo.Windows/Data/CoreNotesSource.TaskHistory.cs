using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Batch task changes on Undo/Redo. On a page they are ordered with its typing, ink and boxes by the core's page counter.</summary>
internal sealed partial class CoreNotesSource
{
    private readonly TaskHistory _taskSteps = new();

    public Action KeepTaskStep(string? pageId, Func<Task<string?>> back, Func<Task<string?>> again, Action<string> failed)
    {
        var live = pageId is null ? null : LivePageOf(pageId);
        // a page that is not loaded (yet) keeps its own steps: they are not the Tasks views' to undo
        var step = _taskSteps.Record(TaskHistory.ScopeOf(pageId), back, again, failed);
        if (live is not null) step.Stamp = Mark(live, true);
        Raise();   // Undo may be possible now
        return () =>
        {
            if (step.Undone) return;
            if (!ReferenceEquals(_taskSteps.Top(step.Scope, false), step)) { _ = _taskSteps.TakeOut(step); return; }
            // on top: it moves to Redo, so it can be made again
            if (step.Scope.Length > 0 && LivePageOf(step.Scope) is { } now) step.Stamp = Mark(now, false);
            _ = _taskSteps.Step(step.Scope, false);
            Raise();
        };
    }

    public bool StepTasks(bool undo) => _taskSteps.Step("", !undo) is not null;

    private static ulong Mark(N.LivePage live, bool newChange)
    {
        try { return live.MarkUndoStep(newChange); }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine("undo mark: " + e.Message); return 0; }
    }

    /// <summary>The task change on the page that undo (or redo) takes before anything of the page's own; null when the page's own step goes.</summary>
    private TaskStep? PageTaskStep(string pageId, N.LivePage live, bool undo)
    {
        if (_taskSteps.Top(pageId, !undo) is not { } step) return null;
        // a new change on the page since: it can't be made again
        if (!undo && !live.RedoStands(step.Stamp)) { _taskSteps.ClearRedo(pageId); return null; }
        return live.UndoStamp(!undo) is { } own && own > step.Stamp ? null : step;
    }
}
