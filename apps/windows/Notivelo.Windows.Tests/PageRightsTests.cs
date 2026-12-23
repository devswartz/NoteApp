using Notivelo.Windows.Text;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

/// <summary>Who may edit a page, and that tasks on locked pages are listed: both as on the web.</summary>
public class PageRightsTests
{
    [Theory]
    [InlineData(false, true, true, null, true)]     // a page of a notebook they can edit
    [InlineData(false, true, true, false, true)]    // the notebook decides, not the share
    [InlineData(false, true, false, true, false)]   // View on the notebook: an edit share doesn't raise it
    [InlineData(false, true, false, null, false)]
    [InlineData(false, false, false, true, true)]   // only shared with them: the share decides
    [InlineData(false, false, false, false, false)]
    [InlineData(false, false, false, null, false)]  // neither: not theirs to edit
    [InlineData(true, true, true, true, false)]     // in the Trash
    public void A_page_goes_by_its_notebook_and_only_without_one_by_its_share(bool trashed, bool inTree, bool notebook, bool? share, bool can) =>
        Assert.Equal(can, PageRights.CanEdit(trashed, inTree, notebook, share));

    private static N.Task Task(string id, string ws = "w1", string? parent = null, bool locked = false) => new(
        Id: id, WorkspaceId: ws, Title: locked ? "Locked task" : id, Description: "", Done: false, Priority: 4, DueDate: null, DueTime: null, AssigneeId: null, PageId: "p1",
        ParentId: parent, TagIds: Array.Empty<string>(), ChecklistDone: null, ChecklistTotal: null, CompletedAt: null, CreatedAt: "2026-12-01T10:00:00Z", UpdatedAt: "2026-12-01T10:00:00Z", Locked: locked);

    [Fact]
    public void A_task_on_a_locked_page_is_listed_and_counted()
    {
        var tasks = new[] { Task("a"), Task("locked", locked: true), Task("sub", parent: "locked", locked: true), Task("other", ws: "w2", locked: true) };
        Assert.Equal(new[] { "a", "locked", "sub", "other" }, ListedTasks.Of(tasks, true, Array.Empty<string>()).Select(t => t.Id));
        Assert.Equal(new[] { "a", "locked" }, ListedTasks.Of(tasks, false, new[] { "w1" }).Select(t => t.Id));
    }
}
