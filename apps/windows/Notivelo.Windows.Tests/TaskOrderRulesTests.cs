using System.Text.Json;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>Manual order on the Tasks lists: the gap from the pointer's height, moves within a group, the saved query's order, the Manual sort.</summary>
public class TaskOrderRulesTests
{
    private static readonly (double, double)[] Rows = { (0, 40), (40, 40), (80, 40) };

    [Fact]
    public void GapFollowsTheHalfOfTheRowUnderThePointer()
    {
        Assert.Equal(0, TaskOrderRules.GapAt(Rows, -5));
        Assert.Equal(0, TaskOrderRules.GapAt(Rows, 10));
        Assert.Equal(1, TaskOrderRules.GapAt(Rows, 30));
        Assert.Equal(1, TaskOrderRules.GapAt(Rows, 45));
        Assert.Equal(3, TaskOrderRules.GapAt(Rows, 115));
        Assert.Equal(3, TaskOrderRules.GapAt(Rows, 500));
    }

    [Fact]
    public void DropInPlaceDoesNothing()
    {
        var g = new[] { "a", "b", "c" };
        Assert.True(TaskOrderRules.InPlace(g, "b", 1));
        Assert.True(TaskOrderRules.InPlace(g, "b", 2));
        Assert.False(TaskOrderRules.InPlace(g, "b", 0));
        Assert.False(TaskOrderRules.InPlace(g, "b", 3));
    }

    [Fact]
    public void MoveStaysInTheGroupAndKeepsHiddenIds()
    {
        var shown = new[] { "x1", "a", "b", "c", "y1" };   // a, b, c are one group
        var g = new[] { "a", "b", "c" };
        Assert.Equal(new[] { "x1", "b", "c", "a", "y1", "old" }, TaskOrderRules.Move(shown, g, "a", 3, new[] { "c", "old" }));
        Assert.Equal(new[] { "x1", "c", "a", "b", "y1" }, TaskOrderRules.Move(shown, g, "c", 0, null));
        Assert.Equal(1, TaskOrderRules.StepGap(g, "c", -1));
        Assert.Null(TaskOrderRules.StepGap(g, "a", -1));
        Assert.Null(TaskOrderRules.StepGap(g, "c", 1));
        Assert.Equal(new[] { "x1", "b", "a", "c", "y1" }, TaskOrderRules.Move(shown, g, "a", TaskOrderRules.StepGap(g, "a", 1)!.Value, null));
    }

    [Fact]
    public void SavedQueryKeepsUnknownFieldsAndTakesTheOrder()
    {
        var q = """{"filters":{"status":"open"},"sort":"due","group":"none","base":"all","layout":"list","showCompleted":true}""";
        var json = SavedViewRules.WithManualOrder(q, new[] { "t2", "t1", "t2" });
        using var doc = JsonDocument.Parse(json);
        var r = doc.RootElement;
        Assert.Equal("manual", r.GetProperty("sort").GetString());
        Assert.Equal("all", r.GetProperty("base").GetString());
        Assert.Equal("list", r.GetProperty("layout").GetString());
        Assert.True(r.GetProperty("showCompleted").GetBoolean());
        Assert.Equal(new List<string> { "t2", "t1" }, SavedViewRules.OrderOf(json));
        Assert.Equal(TaskSort.Manual, SavedViewRules.FromQueryJson(json).Sort);
        Assert.Null(SavedViewRules.OrderOf(q));
    }

    [Fact]
    public void ManualSortFollowsTheOrderThenDueDate()
    {
        TaskFact F(string id, string? due) => new(new TaskItem(id, id, false, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), 4, due, null, null, null, Array.Empty<string>(), null, "2026-01-01", null, "");
        var list = new[] { F("a", "2026-12-03"), F("b", "2026-12-01"), F("c", null), F("d", "2026-12-02") };
        var ids = TaskViewLogic.Sorted(list, TaskSort.Manual, new[] { "c", "a" }).Select(t => t.Item.Id).ToArray();
        Assert.Equal(new[] { "c", "a", "b", "d" }, ids);
        Assert.Equal("Manual", TaskViewState.SortLabel(TaskSort.Manual));
    }
}
