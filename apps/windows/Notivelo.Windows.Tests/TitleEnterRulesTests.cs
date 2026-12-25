using Xunit;
using Notivelo.Native;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Tests;

/// <summary>Enter in a task line's title field (the field a click on the title opens): on the real core, the next task line is made and the pair
/// whose settings are copied is named, as Enter on a task title does on the web (taskEnter.ts) and the Mac.</summary>
public class TitleEnterRulesTests
{
    /// <summary>The page's task callbacks as the app has them: titles the session made or set; a title typed in the field isn't among them.</summary>
    private sealed class Tasks : TaskCallbacks
    {
        public readonly Dictionary<string, string> Titles = new();
        private int _n;
        public string NewId() => "t" + (++_n);
        public void Create(string id, string title, bool done) => Titles[id] = title;
        public void Delete(string id) => Titles.Remove(id);
        public bool Restore(string id) => false;
        public string? Title(string id) => Titles.TryGetValue(id, out var t) ? t : null;
        public void SetTitle(string id, string title) => Titles[id] = title;
    }

    private static (EditorSession S, Tasks T, string First) OpenWithTask(string title)
    {
        var t = new Tasks();
        var s = EditorSession.Open(new byte[] { 0, 0 }, "default", t);
        Assert.True(s.Command("insertTask", System.Text.Json.JsonSerializer.Serialize(new { title })));
        var first = Assert.Single(s.BoxTaskIds());
        s.TakeTaskCopies();
        return (s, t, first);
    }

    [Fact]
    public void Enter_makes_the_next_task_and_names_the_settings_copy()
    {
        var (s, t, first) = OpenWithTask("Call the bank");
        var made = TitleEnterRules.NextTask(s, first, "Call the bank today");
        Assert.NotNull(made);
        Assert.Equal(new[] { first, made! }, s.BoxTaskIds());
        Assert.Equal("", t.Titles[made!]);
        var copy = Assert.Single(s.TakeTaskCopies());
        Assert.Equal((first, made), (copy.From, copy.To));
        Assert.Equal(made, s.State().FocusTaskId);
    }

    [Fact]
    public void A_title_only_the_field_knows_still_makes_a_task()
    {
        // a task Enter made has an empty title in the session's eyes; its title was typed in the field. The line must stay a task.
        var (s, t, first) = OpenWithTask("");
        var made = TitleEnterRules.NextTask(s, first, "Typed in the field");
        Assert.NotNull(made);
        Assert.Equal(new[] { first, made! }, s.BoxTaskIds());
        Assert.Equal("Typed in the field", t.Titles[first]);
    }

    [Fact]
    public void Enter_twice_makes_a_run_of_tasks()
    {
        var (s, _, first) = OpenWithTask("One");
        var second = TitleEnterRules.NextTask(s, first, "One");
        var third = TitleEnterRules.NextTask(s, second!, "Two");
        Assert.Equal(new[] { first, second!, third! }, s.BoxTaskIds());
        Assert.Equal(new[] { (first, second!), (second!, third!) }, s.TakeTaskCopies().Select(c => (c.From, c.To)).ToArray());
    }

    [Fact]
    public void An_empty_title_or_a_task_of_another_box_makes_nothing()
    {
        var (s, _, first) = OpenWithTask("One");
        Assert.Null(TitleEnterRules.NextTask(s, first, "   "));
        Assert.Null(TitleEnterRules.NextTask(s, "not-here", "Title"));
        Assert.Equal(new[] { first }, s.BoxTaskIds());
        Assert.Empty(s.TakeTaskCopies());
    }
}
