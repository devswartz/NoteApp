using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>Where the app reopens and what a notebook opens to (Settings › Opening), and the Tasks lists' sticky "Select tasks" mode and bulk tags.</summary>
public class OpeningRulesTests
{
    private static PageSummary P(string id) => new(id, id, 0);

    // notebook: section A (a1, a2) with subsection A1 (s1), then section B (b1)
    private static readonly Notebook Nb = new("nb", "Work", "W", "#000000", false, new[]
    {
        new Section("A", "A", "#000000", new[] { P("a1"), P("a2") }, new[] { new Section("A1", "A1", "#000000", new[] { P("s1") }, Array.Empty<Section>()) }),
        new Section("B", "B", "#000000", new[] { P("b1") }, Array.Empty<Section>()),
    });

    private static readonly Notebook Empty = new("empty", "Empty", "E", "#000000", false, Array.Empty<Section>());

    [Fact]
    public void SettingKeysRoundTripAndDefaultToLastPage()
    {
        Assert.Equal(NotebookOpening.LastPage, OpeningRules.Parse(null));
        Assert.Equal(NotebookOpening.LastPage, OpeningRules.Parse("nonsense"));
        foreach (var o in new[] { NotebookOpening.LastPage, NotebookOpening.Overview, NotebookOpening.FirstPage })
            Assert.Equal(o, OpeningRules.Parse(OpeningRules.Key(o)));
        Assert.Equal("Last page I had open", OpeningRules.Label(NotebookOpening.LastPage));
    }

    [Fact]
    public void PagesAreInTreeOrderAndTheFirstIsTheFirstSectionsFirst()
    {
        Assert.Equal(new[] { "a1", "a2", "s1", "b1" }, OpeningRules.Pages(Nb));
        Assert.Equal("a1", OpeningRules.FirstPage(Nb));
        Assert.Null(OpeningRules.FirstPage(Empty));
    }

    [Fact]
    public void ANotebookOpensToItsLastPageWhileItIsThereElseItsFirst()
    {
        Assert.Equal("s1", OpeningRules.Target(NotebookOpening.LastPage, Nb, "s1"));
        Assert.Equal("a1", OpeningRules.Target(NotebookOpening.LastPage, Nb, "gone"));
        Assert.Equal("a1", OpeningRules.Target(NotebookOpening.LastPage, Nb, null));
        Assert.Equal("a1", OpeningRules.Target(NotebookOpening.FirstPage, Nb, "b1"));
        Assert.Null(OpeningRules.Target(NotebookOpening.Overview, Nb, "b1"));
        Assert.Null(OpeningRules.Target(NotebookOpening.LastPage, Empty, null));
    }

    [Fact]
    public void ThePageFindsItsNotebook()
    {
        Assert.Equal("nb", OpeningRules.NotebookOf(new[] { Empty, Nb }, "b1")?.Id);
        Assert.Null(OpeningRules.NotebookOf(new[] { Empty, Nb }, "x"));
        Assert.Null(OpeningRules.NotebookOf(new[] { Nb }, null));
    }

    [Fact]
    public void AreasAndTaskViewsComeBackOrFallBack()
    {
        Assert.Equal("tasks", OpeningRules.Area("tasks"));
        Assert.Null(OpeningRules.Area("settings"));
        Assert.Null(OpeningRules.Area(null));
        Assert.Equal(TaskViewKind.Upcoming, OpeningRules.TaskView("Upcoming", TaskViewKind.Today));
        Assert.Equal(TaskViewKind.Today, OpeningRules.TaskView("7", TaskViewKind.Today));
        Assert.Equal(TaskViewKind.Today, OpeningRules.TaskView(null, TaskViewKind.Today));
    }

    [Fact]
    public void StickySelectingStaysAfterAnActionOtherSelectingEnds()
    {
        var sel = new TaskSelection();
        sel.BeginSticky();
        sel.Toggle("a"); sel.Toggle("b");
        sel.AfterAction();
        Assert.True(sel.Active);
        Assert.True(sel.Sticky);
        Assert.Equal(0, sel.Count);
        sel.Clear();
        Assert.False(sel.Sticky);

        var plain = new TaskSelection();
        plain.Toggle("a");
        plain.AfterAction();
        Assert.False(plain.Active);
    }

    [Fact]
    public void BulkTagsStartFromTheCommonOnesAndChangeOnlyWhatWasTicked()
    {
        var each = new List<IReadOnlyList<string>> { new[] { "x", "y" }, new[] { "y", "z" } };
        Assert.Equal(new[] { "y" }, BulkRules.CommonTags(each));
        Assert.Empty(BulkRules.CommonTags(new List<IReadOnlyList<string>>()));
        Assert.Equal(new[] { "x", "w" }, BulkRules.ChangeTags(new[] { "x", "y" }, new[] { "w" }, new[] { "y" }));
        Assert.Equal(new[] { "x" }, BulkRules.ChangeTags(new[] { "x" }, new[] { "x" }, Array.Empty<string>()));
        Assert.Equal("1 task", BulkRules.Count(1));
        Assert.Equal("3 tasks", BulkRules.Count(3));
    }
}
