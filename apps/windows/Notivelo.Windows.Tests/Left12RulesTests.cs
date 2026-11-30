using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

/// <summary>left12: the assignee filter's team headings, the custom repeat's date preview and deep link parsing.</summary>
public class Left12RulesTests
{
    private static TeamDetail T(string id, string name, string? parent, params string[] members) => new(id, name, "#000000", parent, members);
    private static readonly (string Id, string Name)[] People = { ("u1", "Demo User"), ("u2", "Sam Rivera"), ("u3", "Priya Nair") };
    private static DateOnly D(string s) => TaskLogic.ParseDay(s)!.Value;
    private static string[] Days(IEnumerable<DateOnly> d) => d.Select(TaskLogic.Day).ToArray();

    [Fact]
    public void A_team_heading_covers_its_subteams_people()
    {
        var teams = new[] { T("eng", "Engineering", null, "u1"), T("web", "Web", "eng", "u2") };
        var g = Left12Rules.FilterGroups(teams, People);
        Assert.Equal(new[] { "Engineering", "Web", "No team" }, g.Select(x => x.Group.Name));
        Assert.Equal(new[] { "u1" }, g[0].Group.Direct);
        Assert.Equal(new[] { "u1", "u2" }, g[0].All);
        Assert.Equal(new[] { "u2" }, g[1].All);
    }

    [Fact]
    public void Ticking_a_heading_ticks_all_its_people_and_ticking_it_again_clears_them()
    {
        var ticked = new HashSet<string> { "u1" };
        var all = new[] { "u1", "u2" };
        Assert.Equal("some", Left12Rules.TickState(all, ticked));
        Left12Rules.ToggleGroup(all, ticked);
        Assert.Equal("all", Left12Rules.TickState(all, ticked));
        Left12Rules.ToggleGroup(all, ticked);
        Assert.Equal("none", Left12Rules.TickState(all, ticked));
        Assert.Empty(ticked);
    }

    [Fact]
    public void Preview_steps_along_the_rule()
    {
        Assert.Equal(new[] { "2026-12-01", "2026-12-04", "2026-12-07", "2026-12-10" }, Days(Left12Rules.Preview(new N.TaskRecurrence("day", 3), D("2026-12-01"))));
        // 2026-12-04 is a Friday: weekdays skip the weekend
        Assert.Equal(new[] { "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09" }, Days(Left12Rules.Preview(new N.TaskRecurrence("weekday"), D("2026-12-04"))));
        // every 2 weeks on Mon and Thu, from a Monday
        Assert.Equal(new[] { "2026-11-30", "2026-12-03", "2026-12-14", "2026-12-17" }, Days(Left12Rules.Preview(new N.TaskRecurrence("week", 2, new uint[] { 1, 4 }), D("2026-11-30"))));
    }

    [Fact]
    public void Preview_handles_months_years_and_the_end_of_the_series()
    {
        Assert.Equal(new[] { "2026-01-31", "2026-02-28", "2026-03-31" }, Days(Left12Rules.Preview(new N.TaskRecurrence("month", 1, null, -1), D("2026-01-31"), 3)));
        Assert.Equal(new[] { "2026-12-15", "2027-01-15" }, Days(Left12Rules.Preview(new N.TaskRecurrence("month", 1, null, 15), D("2026-12-15"), 2)));
        // the 2nd Tuesday
        Assert.Equal(new[] { "2026-12-08", "2027-01-12" }, Days(Left12Rules.Preview(new N.TaskRecurrence("month", 1, null, null, new N.TaskNthWeekday(2, 2)), D("2026-12-08"), 2)));
        Assert.Equal(new[] { "2028-02-29", "2029-02-28" }, Days(Left12Rules.Preview(new N.TaskRecurrence("year", 1, null, 29), D("2028-02-29"), 2)));
        Assert.Equal(2, Left12Rules.Preview(new N.TaskRecurrence("day", 1, null, null, null, null, 2u), D("2026-12-01")).Count);
        Assert.Equal(new[] { "2026-12-01", "2026-12-02" }, Days(Left12Rules.Preview(new N.TaskRecurrence("day", 1, null, null, null, "2026-12-02"), D("2026-12-01"))));
        Assert.Equal("Next: 2026-12-01, 2026-12-02", Left12Rules.PreviewText(new[] { D("2026-12-01"), D("2026-12-02") }));
        Assert.Equal("Next: —", Left12Rules.PreviewText(Array.Empty<DateOnly>()));
    }

    [Theory]
    [InlineData("notivelo://page/p1", null, DeepLinkKind.Page, "p1")]
    [InlineData("notivelo://w/ws1/p/p2", "ws1", DeepLinkKind.Page, "p2")]
    [InlineData("https://app.notiveloapp.com/w/ws1/p/p3", "ws1", DeepLinkKind.Page, "p3")]
    [InlineData("notivelo://w/ws1/tasks/upcoming", "ws1", DeepLinkKind.Tasks, "upcoming")]
    [InlineData("notivelo://w/ws1/tasks", "ws1", DeepLinkKind.Tasks, "today")]
    [InlineData("https://app.notiveloapp.com/w/ws1/tasks/today?task=t9", "ws1", DeepLinkKind.Task, "t9")]
    [InlineData("notivelo://w/ws1/settings", "ws1", DeepLinkKind.Settings, null)]
    [InlineData("notivelo://w/ws1/trash", "ws1", DeepLinkKind.Trash, null)]
    [InlineData("notivelo://w/ws1/notes", "ws1", DeepLinkKind.Notes, null)]
    [InlineData("notivelo://w/ws1", "ws1", DeepLinkKind.Notes, null)]
    public void Links_are_read_into_where_they_point(string link, string? ws, DeepLinkKind kind, string? id)
    {
        Assert.Equal(new DeepLink(ws, kind, id), Left12Rules.ParseLink(link));
    }

    [Theory]
    [InlineData("")]
    [InlineData("hello")]
    [InlineData("ftp://x/w/ws1")]
    [InlineData("notivelo://")]
    [InlineData("notivelo://unknown/x")]
    [InlineData("notivelo://w")]
    public void Anything_else_is_not_a_link(string link) => Assert.Null(Left12Rules.ParseLink(link));

    [Fact]
    public void A_task_list_link_picks_its_key_and_the_launch_link_is_found_among_arguments()
    {
        Assert.Equal(ShellKey.MyTasks, Left12Rules.TasksKey("my"));
        Assert.Equal(ShellKey.Calendar, Left12Rules.TasksKey("calendar"));
        Assert.Equal(ShellKey.Today, Left12Rules.TasksKey("whatever"));
        Assert.Equal("notivelo://page/p1", Left12Rules.LinkFromArgs(new[] { "--x", "notivelo://page/p1" }));
        Assert.Null(Left12Rules.LinkFromArgs(new[] { "--x" }));
    }

    [Fact]
    public void The_calendar_filters_by_any_tag_and_by_team_including_subteams()
    {
        var teams = new[] { new TeamInfo("eng", "Engineering", "Engineering", "#000", null), new TeamInfo("web", "Web", "Engineering › Web", "#000", "eng") };
        var none = Array.Empty<string>();
        Assert.True(Left12Rules.CalendarPasses(new[] { "a" }, null, none, null, teams));
        Assert.True(Left12Rules.CalendarPasses(new[] { "a", "b" }, null, new[] { "b", "c" }, null, teams));
        Assert.False(Left12Rules.CalendarPasses(new[] { "a" }, null, new[] { "b" }, null, teams));
        Assert.True(Left12Rules.CalendarPasses(none, "web", none, "eng", teams));          // a subteam's task shows under its team
        Assert.False(Left12Rules.CalendarPasses(none, "eng", none, "web", teams));
        Assert.True(Left12Rules.CalendarPasses(none, null, none, "none", teams));
        Assert.False(Left12Rules.CalendarPasses(none, "eng", none, "none", teams));
        Assert.False(Left12Rules.CalendarPasses(none, null, none, "eng", teams));
    }
}
