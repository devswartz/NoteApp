using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The 2.0 blockers' rules (docs/rewrite/2.0-blockers.md, Windows 3 to 6): Upcoming's 14 days, My Tasks by workspace and page, the Completed section,
/// how a view opens and Reset, the saved view's query, and the Trash's task entries.</summary>
public class BlockersRulesTests
{
    private static readonly DateOnly Today = new(2026, 11, 24);
    private static readonly (string Id, string Name)[] Ws = { ("w2", "Home"), ("w1", "Work") };
    private static readonly TreeIndex Tree = new(new[]
    {
        new Notebook("nb1", "Plans", "P", "#6366f1", false, new[] { new Section("s1", "Q4", "#6366f1", new[] { new PageSummary("p1", "Roadmap", 0) }, Array.Empty<Section>()) }),
    });
    private static readonly TaskContext Ctx = new("u1", Today, Array.Empty<MemberInfo>(), Array.Empty<TeamInfo>(), id => id switch { "p1" => "Roadmap", "p3" => "Budget", _ => null }, Tree, Ws);

    private static TaskFact T(string id, string? due = null, string? who = "u1", int pri = 4, string? page = null, string ws = "w1", bool done = false, string? doneAt = null) =>
        new(new TaskItem(id, id, done, pri >= 4 ? 0 : pri, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), pri, due, null, who, null,
            Array.Empty<string>(), page, "2026-11-10T09:00:00Z", doneAt, "", null, ws);

    private static string[] Ids(IEnumerable<TaskFact> l) => l.Select(t => t.Item.Id).ToArray();

    [Fact]
    public void Upcoming_covers_tomorrow_through_fourteen_days_mine_only()
    {
        var all = new[] { T("today", "2026-11-24"), T("tomorrow", "2026-11-25"), T("d14", "2026-12-08"), T("d15", "2026-12-09"), T("theirs", "2026-11-26", who: "u2") };
        Assert.Equal(new[] { "tomorrow", "d14" }, Ids(TaskViewLogic.Base(TaskViewKind.Upcoming, all, Ctx)));
        var days = TaskViewLogic.UpcomingDays(Today);
        Assert.Equal(14, days.Count);
        Assert.Equal(new DateOnly(2026, 11, 25), days[0]);
        Assert.Equal(new DateOnly(2026, 12, 8), days[^1]);
        var g = TaskViewLogic.Grouped(TaskViewLogic.Base(TaskViewKind.Upcoming, all, Ctx), TaskGrouping.Due, TaskSort.Due, Ctx, perDay: true);
        Assert.Equal("Tomorrow", g[0].Title);
        Assert.Equal("2026-11-25", g[0].Key);                                       // the strip finds the day's group by its key
        Assert.Equal("2026-12-08", g[1].Key);
    }

    [Fact]
    public void My_Tasks_opens_grouped_by_workspace_then_notebook_and_page_with_Standalone_last()
    {
        Assert.Equal(TaskGrouping.Place, TaskViewState.Defaults(TaskViewKind.MyTasks).Group);
        Assert.Equal(TaskGrouping.Due, TaskViewState.Defaults(TaskViewKind.Upcoming).Group);
        var all = new[]
        {
            T("free", ws: "w1"), T("road", "2026-11-30", page: "p1", ws: "w1"), T("road-first", "2026-11-26", pri: 2, page: "p1", ws: "w1"), T("budget", page: "p3", ws: "w1"),
            T("lost", page: "gone", ws: "w1"), T("home", ws: "w2"),
        };
        var g = TaskViewLogic.Grouped(all, TaskGrouping.Place, TaskSort.Due, Ctx);
        Assert.Equal(new[] { "Standalone", "Budget", "Plans › Roadmap", "Other pages", "Standalone" }, g.Select(x => x.Title).ToArray());
        Assert.Equal(new[] { "Home", "Work", "Work", "Work", "Work" }, g.Select(x => x.Workspace).ToArray());   // in the user's workspace order
        Assert.Equal(new[] { "road-first", "road" }, g[2].Tasks.Select(t => t.Id).ToArray());               // by due date inside a group
    }

    [Fact]
    public void The_Completed_section_holds_the_views_finished_tasks_newest_first()
    {
        var all = new[]
        {
            T("done-today", "2026-11-20", done: true, doneAt: "2026-11-24T08:00:00Z"), T("done-old", "2026-11-30", done: true, doneAt: "2026-11-20T08:00:00Z"),
            T("theirs", done: true, who: "u2", doneAt: "2026-11-24T09:00:00Z"), T("open", "2026-11-24"),
        };
        var s = new TaskViewState();
        Assert.Equal(new[] { "done-old" }, Ids(TaskViewLogic.Completed(TaskViewKind.Upcoming, all, s, Ctx)));         // due in Upcoming's range
        Assert.Equal(new[] { "done-today", "done-old" }, Ids(TaskViewLogic.Completed(TaskViewKind.MyTasks, all, s, Ctx)));
        Assert.Equal(new[] { "theirs", "done-today", "done-old" }, Ids(TaskViewLogic.Completed(TaskViewKind.All, all, s, Ctx)));
        var groups = TaskViewLogic.CompletedGroups(TaskViewLogic.Completed(TaskViewKind.MyTasks, all, s, Ctx), new DateOnly(2026, 11, 24));
        Assert.Equal("Today", groups[0].Title);
        Assert.Equal(2, groups.Count);
    }

    [Fact]
    public void Reset_goes_back_to_how_the_view_opens_and_the_locked_Me_ignores_Assignee()
    {
        var s = TaskViewState.Defaults(TaskViewKind.MyTasks);
        Assert.True(s.IsDefaultFor(TaskViewKind.MyTasks));
        Assert.False(s.IsDefaultFor(TaskViewKind.Today));
        s.ShowCompleted = true;
        Assert.False(s.IsDefaultFor(TaskViewKind.MyTasks));                      // the Completed toggle counts as a change
        Assert.False(TaskViewState.Narrows(s, TaskViewState.Defaults(TaskViewKind.MyTasks)));   // but doesn't narrow the list
        s.Priority.Add(1);
        Assert.True(TaskViewState.Narrows(s, TaskViewState.Defaults(TaskViewKind.MyTasks)));
        s.Pages.Add("p1");                                                      // "Open in Tasks" narrows too, and Reset drops it
        s.ResetTo(TaskViewState.Defaults(TaskViewKind.MyTasks));
        Assert.True(s.IsDefaultFor(TaskViewKind.MyTasks));
        Assert.Empty(s.Pages);
        var page = TaskViewState.Defaults(TaskViewKind.All); page.Pages.Add("p1");
        Assert.True(TaskViewState.Narrows(page, TaskViewState.Defaults(TaskViewKind.All)));
        Assert.False(page.IsDefaultFor(TaskViewKind.All));
        Assert.False(s.ShowCompleted);

        Assert.True(TaskViewState.LockedMe(TaskViewKind.Upcoming));
        Assert.False(TaskViewState.LockedMe(TaskViewKind.All));
        var mine = new TaskViewState(); mine.Assignee.Add("u2");
        Assert.Empty(TaskViewLogic.LockedFilters(TaskViewKind.Today, mine).Assignee);
        Assert.Single(TaskViewLogic.LockedFilters(TaskViewKind.All, mine).Assignee);
    }

    [Fact]
    public void A_stored_view_state_opens_as_the_view_does()
    {
        Assert.Equal(TaskGrouping.Place, TaskViewState.Stored(TaskViewKind.MyTasks, null).Group);
        Assert.Equal(TaskGrouping.Place, TaskViewState.Stored(TaskViewKind.MyTasks, "{\"Group\":1}").Group);   // an older build's default
        var mine = new TaskViewState { Group = TaskGrouping.Due };
        Assert.Equal(TaskGrouping.Due, TaskViewState.Stored(TaskViewKind.MyTasks, mine.ToJson()).Group);          // chosen since: kept
        Assert.Equal(TaskGrouping.Due, TaskViewState.Stored(TaskViewKind.Upcoming, null).Group);
    }

    [Fact]
    public void A_saved_query_keeps_the_place_group_and_the_Completed_toggle()
    {
        var s = new TaskViewState { Group = TaskGrouping.Place, ShowCompleted = true };
        var json = SavedViewRules.ToQueryJson(s);
        Assert.Contains("\"group\":\"place\"", json);
        Assert.Contains("\"showCompleted\":true", json);
        var back = SavedViewRules.FromQueryJson(json);
        Assert.Equal(TaskGrouping.Place, back.Group);
        Assert.True(back.ShowCompleted);
        Assert.True(TaskViewState.SameSetup(s, back));
        back.ShowCompleted = false;
        Assert.False(TaskViewState.SameSetup(s, back));                           // a changed view reads "modified"
    }

    [Fact]
    public void Trash_lists_tasks_with_the_webs_words_newest_first()
    {
        var page = new TrashItem(TreeKind.Section, "s1", "Drafts", "Plans", "Ann", 58, DeletedAt: "2026-11-22T10:00:00Z", Pages: 3, Sections: 1);
        var task = new TrashItem(TreeKind.Page, "t1", "Call Ann", "Plans > Q4 > Roadmap", "", 60, IsTask: true, DeletedAt: "2026-11-24T09:00:00Z", Tasks: 2);
        var untitled = task with { Id = "t2", Name = " ", Tasks = 1, DaysLeft = 1, DeletedAt = null };
        Assert.Equal(new[] { "t1", "s1", "t2" }, TrashListRules.Newest(new[] { page, untitled, task }).Select(i => i.Id).ToArray());
        var now = new DateTimeOffset(2026, 11, 24, 12, 0, 0, TimeSpan.Zero);
        Assert.Equal("from Plans > Q4 > Roadmap · 2 subtasks · deleted today · removed in 60 days", TrashListRules.Describe(task, now));
        Assert.Equal("from Plans · 1 subsection, 3 pages · deleted 2 days ago by Ann · removed in 58 days", TrashListRules.Describe(page, now));
        Assert.Equal("Untitled task", TrashListRules.Name(untitled));
        Assert.Equal("from Plans > Q4 > Roadmap · 1 subtask · deleted · removed in 1 day", TrashListRules.Describe(untitled, now));
    }
}
