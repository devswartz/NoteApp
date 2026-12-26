using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class TaskModelRulesTests
{
    [Fact]
    public void A_pick_toggles_and_another_page_starts_over()
    {
        var picked = new List<string>();
        string? page = null;
        NoteTaskPicks.Toggle(picked, ref page, "a", "p1");
        NoteTaskPicks.Toggle(picked, ref page, "b", "p1");
        Assert.Equal(new[] { "a", "b" }, picked);
        NoteTaskPicks.Toggle(picked, ref page, "a", "p1");
        Assert.Equal(new[] { "b" }, picked);
        NoteTaskPicks.Toggle(picked, ref page, "c", "p2");
        Assert.Equal(new[] { "c" }, picked);
        Assert.Equal("p2", page);
    }

    [Theory]
    [InlineData("moved", 1, false, "Task moved")]
    [InlineData("moved", 3, true, "3 tasks moved · will sync when online")]
    [InlineData("detached", 1, false, "Task taken off its page")]
    [InlineData("detached", 2, false, "2 tasks taken off their pages")]
    [InlineData("duplicated", 2, false, "Pasted 2 copies")]
    [InlineData("duplicated", 1, false, "Pasted 1 copy")]
    [InlineData("recreated", 1, false, "Pasted a new task (the originals aren’t in this account)")]
    [InlineData("recreated", 3, true, "Pasted 3 new tasks (the originals aren’t in this account) · will sync when online")]
    public void Paste_toasts(string kind, int n, bool queued, string said) => Assert.Equal(said, NoteTaskPicks.PasteSaid(kind, n, queued, Array.Empty<string>()));

    [Fact]
    public void Server_notes_follow_the_toast() => Assert.Equal("Task moved · shared with Design", NoteTaskPicks.PasteSaid("moved", 1, false, new[] { "shared with Design" }));

    [Theory]
    [InlineData(null, false, false)]      // a top-level task
    [InlineData("p", false, true)]        // undated subtask, parent listed: folds under it
    [InlineData("p", true, false)]        // dated subtask: its own row too
    [InlineData("q", false, false)]       // parent not listed: shown on its own
    public void Subtasks_fold_under_listed_parents(string? parent, bool dated, bool hidden) =>
        Assert.Equal(hidden, NoteTaskPicks.HiddenUnderParent(parent, dated, new HashSet<string> { "p" }));
}
