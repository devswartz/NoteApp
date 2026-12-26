using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>The task model over the core (docs/rewrite/status/notes/task-model-native.md): move, detach, bulk, Trash with Undo, the task clipboard.
/// Each call runs on the core's queue; the task list is read again from the store afterwards (the core writes the changed tasks there), with the
/// call's own answer laid over it.</summary>
internal sealed partial class CoreNotesSource
{
    private bool _taskModelAsked;

    public async void CheckTaskModel()
    {
        if (_taskModelAsked && NoteTasks.Supported) return;
        try
        {
            var on = await _session.CallAsync(c => c.TaskModelSupported());
            _taskModelAsked = true;
            if (on != NoteTasks.Supported) { NoteTasks.Supported = on; _tasksVersion++; Raise(); NoteTasks.Raise(); }
        }
        catch (Exception) { }
    }

    public N.TaskClipData? ClipTasks(N.TaskClipOp op, IReadOnlyList<string> ids, string? fromPageId, string? fragmentJson)
    {
        if (ids.Count == 0) return null;
        try { return _session.Core.TaskClipboard(op, ids.ToArray(), fromPageId, fragmentJson); }
        catch (Exception) { return null; }
    }

    public void CancelTaskCut()
    {
        try { _session.Core.CancelTaskCut(); } catch (Exception) { }
    }

    public async Task<TaskOutcome> PasteTasks(N.TaskClip clip, N.TaskPlace? to)
    {
        try
        {
            // the workspace in hand: where tasks copied in another account are made anew when there is no page (the Tasks view)
            var ws = _wsId;
            var r = await _session.CallAsync(c => c.PasteTaskClipIn(clip, to, ws));
            await AfterTaskChange(r.Result, null);
            var kind = r.Kind switch { N.TaskPasteKind.Moved => "moved", N.TaskPasteKind.Duplicated => "duplicated", N.TaskPasteKind.Detached => "detached", N.TaskPasteKind.Recreated => "recreated", _ => "linked" };
            return new TaskOutcome(null, r.Result.Undo, r.Result.Queued, r.Result.Changes, kind, r.TaskIds);
        }
        catch (Exception e) { return Failed(e); }
    }

    public Task<TaskOutcome> MoveTasks(IReadOnlyList<string> ids, N.TaskPlace to) => Change(c => c.MoveTasks(ids.ToArray(), to));

    public Task<TaskOutcome> DetachTasks(IReadOnlyList<string> ids) => Change(c => c.DetachTasks(ids.ToArray()));

    public async Task<TaskOutcome> MoveTasksToWorkspace(IReadOnlyList<string> ids, string workspaceId)
    {
        try
        {
            var r = await _session.CallAsync(c => c.MoveTasksToWorkspace(ids.ToArray(), workspaceId));
            await AfterTaskChange(r, null);
            return new TaskOutcome(null, r.Undo, r.Queued, r.Changes, Ids: BulkRules.MovedTops(ids, r.Tasks.Select(t => (t.Id, t.ParentId))));
        }
        catch (Exception e)
        {
            await AfterTaskChange(null, null);
            return Failed(e);
        }
    }

    public Task<TaskOutcome> BulkTasks(IReadOnlyList<string> ids, N.TaskBulkAction action) => Change(c => c.BulkTasks(ids.ToArray(), action));

    public Task<TaskOutcome> TrashTasks(IReadOnlyList<string> ids)
    {
        // gone from the list at once (subtasks with their parents), before the answer comes back
        var gone = ids.ToHashSet();
        _tasks = _tasks.Where(t => !gone.Contains(t.Id) && !(t.ParentId is { } p && gone.Contains(p))).ToArray(); _tasksVersion++;
        Raise();
        return Change(c => c.TrashTasks(ids.ToArray()), gone);
    }

    public async Task<string?> UndoTasks(N.TaskUndo undo)
    {
        try
        {
            await _session.CallAsync(c => { c.UndoTasks(undo); return 0; });
            await AfterTaskChange(null, null);
            return null;
        }
        catch (Exception e) { return Failed(e).Error; }
    }

    public IReadOnlyList<TaskItem> OpenSubtasks(string parentId)
    {
        var today = Today();
        // the web's subtasksUnder: every subtask, finished ones too; dated first, then undated, finished last; by due date, then oldest first
        return _tasks.Where(t => t.ParentId == parentId)
            .OrderBy(t => t.Done ? 2 : t.DueDate is not null ? 0 : 1).ThenBy(t => t.DueDate ?? "", StringComparer.Ordinal).ThenBy(t => t.CreatedAt, StringComparer.Ordinal)
            .Select(t => ToItem(t, today)).ToList();
    }

    private async Task<TaskOutcome> Change(Func<N.Core, N.TaskChangeResult> work, ISet<string>? gone = null)
    {
        try
        {
            var r = await _session.CallAsync(work);
            await AfterTaskChange(r, gone);
            return new TaskOutcome(null, r.Undo, r.Queued, r.Changes);
        }
        catch (Exception e)
        {
            await AfterTaskChange(null, null);
            return Failed(e);
        }
    }

    private TaskOutcome Failed(Exception e)
    {
        if (e is OperationCanceledException) return TaskOutcome.Fail("You were signed out. Sign in again.");
        NoteNetwork(e);
        return TaskOutcome.Fail(ErrorText.Message(e));
    }

    /// <summary>The list as the store has it now, with the call's answer over it; then the server's list of the workspace in hand.</summary>
    private async Task AfterTaskChange(N.TaskChangeResult? r, ISet<string>? gone)
    {
        if (_disposed) return;
        await LoadAllStored(true);
        if (r is not null && r.Tasks.Length > 0)
        {
            var fresh = r.Tasks.ToDictionary(t => t.Id);
            _tasks = _tasks.Where(t => !fresh.ContainsKey(t.Id)).Concat(r.Tasks).ToArray();
        }
        if (gone is not null) _tasks = _tasks.Where(t => !gone.Contains(t.Id) && !(t.ParentId is { } p && gone.Contains(p))).ToArray();
        _tasksVersion++;
        Raise();
        if (gone is null) await RefreshTasksNow();
    }
}
