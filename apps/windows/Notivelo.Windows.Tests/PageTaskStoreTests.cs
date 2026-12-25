using Xunit;
using Notivelo.Native;
using Notivelo.Windows.Data;

namespace Notivelo.Windows.Tests;

/// <summary>The task store a live page's boxes are opened with (parity gap 7): the core's own page store (<c>Core.PageTasks</c>, as on Apple and Android)
/// behind <see cref="PageTaskStore"/>, which only tells the app when the page changed a task.</summary>
public class PageTaskStoreTests
{
    /// <summary>A stand-in for the core's store that writes down what it was asked.</summary>
    private sealed class Inner : TaskCallbacks
    {
        public readonly List<string> Log = new();
        public readonly Dictionary<string, string> Titles = new();
        private readonly Dictionary<string, string> _deleted = new();
        private int _n;
        public string NewId() => "t" + (++_n);
        public void Create(string id, string title, bool done) { Titles[id] = title; Log.Add($"create {id} \"{title}\" {done}"); }
        public void Delete(string id) { if (Titles.Remove(id, out var t)) _deleted[id] = t; Log.Add("delete " + id); }
        public bool Restore(string id)
        {
            Log.Add("restore " + id);
            if (!_deleted.Remove(id, out var t)) return false;
            Titles[id] = t;
            return true;
        }
        public string? Title(string id) => Titles.TryGetValue(id, out var t) ? t : null;
        public void SetTitle(string id, string title) { Titles[id] = title; Log.Add($"title {id} \"{title}\""); }
    }

    [Fact]
    public void Every_call_goes_to_the_cores_store()
    {
        var inner = new Inner();
        var store = new PageTaskStore(inner, () => { });
        Assert.Equal("t1", store.NewId());
        store.Create("t1", "Buy milk", false);
        store.SetTitle("t1", "Buy oat milk");
        Assert.Equal("Buy oat milk", store.Title("t1"));
        store.Delete("t1");
        Assert.Null(store.Title("t1"));
        Assert.True(store.Restore("t1"));
        Assert.False(store.Restore("t1"));
        Assert.Equal("Buy oat milk", store.Title("t1"));
        Assert.Equal(new[] { "create t1 \"Buy milk\" False", "title t1 \"Buy oat milk\"", "delete t1", "restore t1", "restore t1" }, inner.Log);
    }

    [Fact]
    public void The_app_hears_of_each_change_and_of_nothing_else()
    {
        var changes = 0;
        var store = new PageTaskStore(new Inner(), () => changes++);
        store.NewId();
        store.Title("t1");
        Assert.Equal(0, changes);
        store.Create("t1", "A", false);
        Assert.Equal(1, changes);
        store.SetTitle("t1", "B");
        Assert.Equal(2, changes);
        store.Delete("t1");
        Assert.Equal(3, changes);
        store.Restore("t1");
        Assert.Equal(4, changes);
        // a restore the store refuses is told too: the list is read again either way (Apple's PageTaskStore)
        store.Restore("never-there");
        Assert.Equal(5, changes);
    }

    [Fact]
    public void A_listener_that_fails_does_not_fail_the_edit()
    {
        var inner = new Inner();
        var store = new PageTaskStore(inner, () => throw new InvalidOperationException("no window"));
        store.Create("t1", "A", false);
        store.SetTitle("t1", "B");
        store.Delete("t1");
        Assert.True(store.Restore("t1"));
        Assert.Equal("B", inner.Titles["t1"]);
    }

    [Fact]
    public void A_box_session_makes_its_tasks_through_the_store()
    {
        var inner = new Inner();
        var changes = 0;
        var store = new PageTaskStore(inner, () => changes++);
        var s = EditorSession.Open(new byte[] { 0, 0 }, "default", store);
        Assert.True(s.Command("insertTask", System.Text.Json.JsonSerializer.Serialize(new { title = "Call the bank" })));
        var first = Assert.Single(s.BoxTaskIds());
        Assert.Equal("Call the bank", inner.Titles[first]);
        Assert.True(changes >= 1);
        var before = changes;
        // Enter on the task: the next task line, made through the store too
        Assert.True(s.Key("Enter"));
        Assert.Equal(2, s.BoxTaskIds().Length);
        Assert.Equal(2, inner.Titles.Count);
        Assert.True(changes > before);
    }

    /// <summary>The real store of the core, with no server to reach (the port is closed) and nothing kept on disk: it answers at once from this page's own
    /// changes, and a deleted task comes back once, by undo. Its writes go out behind, on the core's thread.</summary>
    [Fact]
    public void The_cores_page_store_answers_at_once()
    {
        using var core = new Core("http://127.0.0.1:9");
        var store = new PageTaskStore(core.PageTasks("w1", "p1"), () => { });
        var id = store.NewId();
        Assert.Equal(36, id.Length);
        Assert.NotEqual(id, store.NewId());
        Assert.Null(store.Title(id));
        store.Create(id, "", false);
        store.SetTitle(id, "Plan the week");
        Assert.Equal("Plan the week", store.Title(id));
        store.Delete(id);
        Assert.Null(store.Title(id));
        Assert.True(store.Restore(id));
        Assert.False(store.Restore(id));
        Assert.False(store.Restore("not-deleted-here"));
        Assert.Equal("Plan the week", store.Title(id));
    }

    /// <summary>A box opened with the core's store: the task line is a task of the store at once, and Enter makes the next one.</summary>
    [Fact]
    public void A_box_session_over_the_cores_page_store()
    {
        using var core = new Core("http://127.0.0.1:9");
        var changes = 0;
        var store = new PageTaskStore(core.PageTasks("w1", "p1"), () => Interlocked.Increment(ref changes));
        var s = EditorSession.Open(new byte[] { 0, 0 }, "default", store);
        Assert.True(s.Command("insertTask", System.Text.Json.JsonSerializer.Serialize(new { title = "Call the bank" })));
        var first = Assert.Single(s.BoxTaskIds());
        Assert.Equal("Call the bank", store.Title(first));
        Assert.True(s.Key("Enter"));
        var ids = s.BoxTaskIds();
        Assert.Equal(2, ids.Length);
        Assert.Equal("", store.Title(ids.Single(i => i != first)));
        Assert.True(changes >= 2);
    }

    [Fact]
    public void The_list_is_read_from_the_store_before_the_sync()
    {
        Assert.True(PageTaskRefresh.StoredAfterMs > 0);
        Assert.True(PageTaskRefresh.StoredAfterMs < PageTaskRefresh.SyncAfterMs);
        Assert.Equal(1500, PageTaskRefresh.SyncAfterMs);   // Apple's scheduleTaskRefresh
    }
}
