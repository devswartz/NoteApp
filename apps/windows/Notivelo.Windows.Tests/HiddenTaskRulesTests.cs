using Notivelo.Native;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>"Show completed tasks" off: the lines hidden, and an open task never among them.</summary>
public class HiddenTaskRulesTests
{
    private static ViewLine Task(string id, int depth = 0) => Lines.Obj(0, "taskRef", Enumerable.Repeat("taskRef", depth).ToArray(), id);
    private static ViewLine Note(int depth) => Lines.Ln(0, "note", containers: Enumerable.Repeat("taskRef", depth).ToArray());

    /// <summary>Ids starting with d are done, with o open; others aren't known here.</summary>
    private static (bool[] Hidden, string[] Tasks) Of(params ViewLine[] lines) =>
        HiddenTaskRules.Of(lines, id => id[0] == 'd' ? true : id[0] == 'o' ? false : null);

    [Fact]
    public void ACompletedTaskGoesWithItsNotesAndCompletedSubtasks()
    {
        var (hidden, tasks) = Of(Task("o1"), Task("d1"), Note(1), Task("d2", 1), Note(2), Note(0), Task("d3"), Task("d4"));
        Assert.Equal(new[] { false, true, true, true, true, false, true, true }, hidden);
        Assert.Equal(new[] { "d1", "d3", "d4" }, tasks);
    }

    [Fact]
    public void AnOpenTaskKeepsEveryTaskAboveItShown()
    {
        var (hidden, tasks) = Of(Task("d1"), Note(1), Task("d2", 1), Task("o1", 2), Task("d3", 1), Note(2), Task("o2"));
        Assert.Equal(new[] { false, false, false, false, true, true, false }, hidden);
        Assert.Equal(new[] { "d3" }, tasks);
    }

    [Fact]
    public void ATaskNotKnownHereNeitherHidesNorKeeps()
    {
        var (hidden, tasks) = Of(Task("x1"), Task("d1"), Task("x2", 1));
        Assert.Equal(new[] { false, true, true }, hidden);
        Assert.Equal(new[] { "d1" }, tasks);
    }
}
