using Notivelo.Windows.Data;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

public class TaskPeopleTests
{
    private static readonly N.TaskPerson Bo = new("u2", "Bo Ray", "#112233");

    private static TaskPeopleBook Book(Func<long>? now = null, params N.TaskPerson[] stored) =>
        new(a => a.Workspace == "w1" ? stored.FirstOrDefault(p => p.Id == a.User) : null, now ?? (() => 0));

    [Fact]
    public void AnAssigneeOfTheTasksWorkspaceIsNamedAtOnce()
    {
        var name = Book(null, Bo).Find("w1", "p1", "u2")?.Name;
        Assert.Equal("Bo Ray", name);
        Assert.Equal(AssigneeState.Named, TaskPeopleRules.State("u2", name));
        Assert.Equal("Bo Ray", TaskPeopleRules.PanelLabel("u2", name));
    }

    [Fact]
    public void SomeoneWhoCannotBeNamedIsSomeoneElseNotUnassigned()
    {
        // known in w1, but the task is in w2: nothing is borrowed from another workspace
        var name = Book(null, Bo).Find("w2", null, "u2")?.Name;
        Assert.Null(name);
        Assert.Equal(AssigneeState.SomeoneElse, TaskPeopleRules.State("u2", name));
        Assert.Equal("Someone else", TaskPeopleRules.PanelLabel("u2", name));
        var item = new TaskItem("t", "T", false, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0, AssigneeUnnamed: true);
        Assert.True(item.Assigned);
    }

    [Fact]
    public void NobodyIsUnassigned()
    {
        Assert.Equal(AssigneeState.Unassigned, TaskPeopleRules.State(null, null));
        Assert.Equal("Unassigned", TaskPeopleRules.PanelLabel(null, null));
        var item = new TaskItem("t", "T", false, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0);
        Assert.False(item.Assigned);
    }

    [Fact]
    public void TheServersAnswerNamesThemAndARefusedListForgetsThem()
    {
        var now = 0L;
        var book = Book(() => now);
        Assert.Null(book.Find("w2", "p1", "u2"));
        var asked = Assert.Single(book.TakePending());
        Assert.Equal(new PersonAsk("w2", "p1", "u2"), Assert.Single(asked));
        Assert.True(book.Learn(asked, new[] { Bo }));
        Assert.False(book.Learn(asked, new[] { Bo }));
        Assert.Equal("Bo Ray", book.Find("w2", "p1", "u2")?.Name);
        Assert.False(book.HasPending);
        now = TaskPeopleBook.FreshFor;
        book.Find("w2", "p1", "u2");
        Assert.True(book.Learn(Assert.Single(book.TakePending()), Array.Empty<N.TaskPerson>()));
        Assert.Null(book.Find("w2", "p1", "u2"));
    }

    [Fact]
    public void PeopleAreAskedForByWorkspaceAndPage()
    {
        var book = Book();
        book.Find("w1", "p1", "u2");
        book.Find("w1", "p1", "u3");
        book.Find("w1", "", "u2");
        book.Find("w2", "p1", "u2");
        Assert.Equal(new[] { 1, 1, 2 }, book.TakePending().Select(g => g.Length).Order());
    }
}
