using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>A task ticked on a Tasks list keeps its row for a moment, as the web's lingering (store/tasks.ts toggleTask, lib/taskViews.ts visibleOpen).</summary>
public class LingerRulesTests
{
    private static TaskFact Fact(string id, bool done) =>
        new(new TaskItem(id, "Task " + id, done, 4, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), 4, null, null, "me", null, Array.Empty<string>(), null,
            "2026-12-01T00:00:00Z", done ? "2026-12-02T00:00:00Z" : null, "");

    private static readonly TaskContext Ctx = new("me", new DateOnly(2026, 12, 26), Array.Empty<MemberInfo>(), Array.Empty<TeamInfo>(), _ => null);

    [Fact]
    public void The_web_values()
    {
        Assert.Equal(1400, LingerRules.Milliseconds);
        Assert.Equal(0.55, LingerRules.Opacity);
    }

    [Fact]
    public void A_ticked_task_that_lingers_stays_in_the_open_list_in_its_place()
    {
        var facts = new[] { Fact("a", false), Fact("b", true), Fact("c", false) };
        Assert.Equal(new[] { "a", "c" }, TaskViewLogic.Base(TaskViewKind.MyTasks, facts, Ctx).Select(t => t.Item.Id));
        var open = TaskViewLogic.Base(TaskViewKind.MyTasks, LingerRules.AsOpen(facts, new HashSet<string> { "b" }), Ctx);
        Assert.Equal(new[] { "a", "b", "c" }, open.Select(t => t.Item.Id));
    }

    [Fact]
    public void A_finished_task_that_does_not_linger_is_left_out()
    {
        var facts = new[] { Fact("a", false), Fact("b", true), Fact("d", true) };
        var open = TaskViewLogic.Base(TaskViewKind.MyTasks, LingerRules.AsOpen(facts, new HashSet<string> { "b" }), Ctx);
        Assert.Equal(new[] { "a", "b" }, open.Select(t => t.Item.Id));
    }

    [Fact]
    public void Nothing_lingering_gives_the_same_list()
    {
        var facts = new[] { Fact("a", false), Fact("b", true) };
        Assert.Same(facts, LingerRules.AsOpen(facts, new HashSet<string>()));
        Assert.Same(facts, LingerRules.AsOpen(facts, new HashSet<string> { "gone" }));
        Assert.Same(facts, LingerRules.AsOpen(facts, new HashSet<string> { "a" }));   // reopened meanwhile: open anyway
    }

    [Fact]
    public void The_lingering_row_is_drawn_finished_and_the_others_as_they_are()
    {
        var lingering = new HashSet<string> { "b" };
        var listed = LingerRules.AsOpen(new[] { Fact("a", false), Fact("b", true) }, lingering);
        Assert.False(LingerRules.Drawn(listed[0].Item, lingering).Done);
        Assert.True(LingerRules.Drawn(listed[1].Item, lingering).Done);
    }
}
