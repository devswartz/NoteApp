using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>The task store behind a page's task lines, as the editor sessions of its boxes see it (Apple's PageTaskStore, Android's Backend.openEditor):
/// the core's own store for the page (<c>Core.PageTasks</c>), so a task line made, renamed, deleted or brought back in a box is written by the core, in
/// order, on its own thread (queued offline), Enter gives the new task the settings of the one above it, and Tab and Shift+Tab send the parent task.
/// Here it only says when the page changed a task, so the app reads its task list again. The core calls it on the session's thread with the session
/// locked: <paramref name="changed"/> must hand its work on (never call back into the session).</summary>
public sealed class PageTaskStore : N.TaskCallbacks
{
    private readonly N.TaskCallbacks _inner;
    private readonly Action _changed;

    public PageTaskStore(N.TaskCallbacks inner, Action changed) { _inner = inner; _changed = changed; }

    public string NewId() => _inner.NewId();

    public void Create(string id, string title, bool done) { _inner.Create(id, title, done); Changed(); }

    public void Delete(string id) { _inner.Delete(id); Changed(); }

    public bool Restore(string id)
    {
        var ok = _inner.Restore(id);
        Changed();
        return ok;
    }

    public string? Title(string id) => _inner.Title(id);

    public void SetTitle(string id, string title) { _inner.SetTitle(id, title); Changed(); }

    // a listener that fails must not fail the edit that told it
    private void Changed() { try { _changed(); } catch (Exception) { } }
}

/// <summary>When the task list is read again after a page's task store changed a task: once from the device's store shortly after the last change (the
/// core writes there first, so the new line shows its task), then a sync a little later (Apple waits 1.5 s too), which brings what the server made of it.</summary>
public static class PageTaskRefresh
{
    public const int StoredAfterMs = 250;
    public const int SyncAfterMs = 1500;
}
