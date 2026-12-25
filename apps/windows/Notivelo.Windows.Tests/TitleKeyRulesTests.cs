using Xunit;
using Notivelo.Native;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Tests;

/// <summary>Tab, Shift+Tab, Backspace at the start and Enter in an empty title, in a task line's title field, on the real core: what the web's
/// TaskRef.tsx onKeyDown does (parity gap 8).</summary>
public class TitleKeyRulesTests
{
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

    // EnclosingTasks: the tasks the focused title's line is nested under, outermost first (empty at the top level).

    /// <summary>A box with two task lines, one under the other.</summary>
    private static (EditorSession S, Tasks T, string First, string Second) OpenWithTwo()
    {
        var t = new Tasks();
        var s = EditorSession.Open(new byte[] { 0, 0 }, "default", t);
        Assert.True(s.Command("insertTask", System.Text.Json.JsonSerializer.Serialize(new { title = "One" })));
        var first = Assert.Single(s.BoxTaskIds());
        var second = TitleEnterRules.NextTask(s, first, "One");
        Assert.NotNull(second);
        return (s, t, first, second!);
    }

    [Fact]
    public void Tab_nests_under_the_task_above_and_Shift_Tab_takes_it_out()
    {
        var (s, t, first, second) = OpenWithTwo();
        Assert.True(TitleKeyRules.Nest(s, second, "Two", outdent: false));
        Assert.Equal(new[] { first }, s.EnclosingTasks());
        Assert.Equal(second, s.State().FocusTaskId);
        Assert.Equal("Two", t.Titles[second]);
        Assert.True(TitleKeyRules.Nest(s, second, "Two", outdent: true));
        Assert.Empty(s.EnclosingTasks());
        Assert.Equal(second, s.State().FocusTaskId);
    }

    [Fact]
    public void Tab_on_the_first_task_keeps_it_and_the_title_focus()
    {
        var (s, _, first, second) = OpenWithTwo();
        Assert.True(TitleKeyRules.Nest(s, first, "One", outdent: false));
        Assert.Empty(s.EnclosingTasks());
        Assert.Equal(first, s.State().FocusTaskId);
        Assert.Equal(new[] { first, second }, s.BoxTaskIds());
        Assert.False(TitleKeyRules.Nest(s, "not-here", "x", outdent: false));
    }

    [Fact]
    public void Backspace_at_the_start_of_a_nested_title_takes_it_one_level_out()
    {
        var (s, t, first, second) = OpenWithTwo();
        TitleKeyRules.Nest(s, second, "Two", outdent: false);
        Assert.Equal(TitleKeyOutcome.Moved, TitleKeyRules.BackspaceAtStart(s, second, "Two"));
        Assert.Empty(s.EnclosingTasks());
        Assert.Equal(new[] { first, second }, s.BoxTaskIds());
        Assert.Equal("Two", t.Titles[second]);
    }

    [Fact]
    public void Backspace_at_the_start_of_a_named_top_level_title_does_nothing()
    {
        var (s, _, first, second) = OpenWithTwo();
        Assert.Equal(TitleKeyOutcome.Nothing, TitleKeyRules.BackspaceAtStart(s, second, "Two"));
        Assert.Equal(new[] { first, second }, s.BoxTaskIds());
    }

    [Fact]
    public void Backspace_in_an_empty_top_level_title_makes_a_plain_line()
    {
        var (s, t, first, second) = OpenWithTwo();
        Assert.Equal(TitleKeyOutcome.PlainLine, TitleKeyRules.BackspaceAtStart(s, second, ""));
        Assert.Equal(new[] { first }, s.BoxTaskIds());
        Assert.False(t.Titles.ContainsKey(second));
        Assert.Null(s.State().FocusTaskId);
    }

    [Fact]
    public void Enter_in_an_empty_title_makes_a_plain_line()
    {
        var (s, t, first, second) = OpenWithTwo();
        Assert.Equal(TitleKeyOutcome.PlainLine, TitleKeyRules.EnterEmpty(s, second, "  "));
        Assert.Equal(new[] { first }, s.BoxTaskIds());
        Assert.False(t.Titles.ContainsKey(second));
        Assert.Null(s.State().FocusTaskId);
    }

    [Fact]
    public void Enter_with_a_title_is_not_the_empty_rule()
    {
        var (s, _, first, second) = OpenWithTwo();
        Assert.Equal(TitleKeyOutcome.Nothing, TitleKeyRules.EnterEmpty(s, second, "Two"));
        Assert.Equal(new[] { first, second }, s.BoxTaskIds());
    }
}
