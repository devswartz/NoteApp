using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

public class Left16RulesTests
{
    private static readonly (string, string)[] Langs = { ("", "Auto-detect"), ("rust", "Rust"), ("xml", "HTML / XML") };

    [Fact]
    public void The_code_language_label_is_the_choices_label()
    {
        Assert.Equal("Auto-detect", CodeLanguageRules.Label(null, Langs));
        Assert.Equal("Auto-detect", CodeLanguageRules.Label("", Langs));
        Assert.Equal("Rust", CodeLanguageRules.Label("rust", Langs));
        Assert.Equal("HTML / XML", CodeLanguageRules.Label("xml", Langs));
        Assert.Equal("zig", CodeLanguageRules.Label("zig", Langs));
    }

    [Fact]
    public void The_menu_adds_an_unknown_language_first_and_the_args_are_json()
    {
        Assert.Equal(3, CodeLanguageRules.Menu(Langs, "rust").Count);
        var m = CodeLanguageRules.Menu(Langs, "zig");
        Assert.Equal(("zig", "zig"), m[0]);
        Assert.Equal(4, m.Count);
        Assert.Equal("{\"language\":\"rust\"}", CodeLanguageRules.Args("rust"));
        Assert.Equal("{\"language\":\"\"}", CodeLanguageRules.Args(""));
    }

    [Fact]
    public void Table_columns_are_equal_until_a_width_is_stored()
    {
        var e = TableColumnRules.Edges(null, 3, 300);
        Assert.Equal(new[] { 0.0, 100, 200, 300 }, e);
        // a stored width stays as it is; the others share the rest
        e = TableColumnRules.Edges(new double[] { 0, 150, 0 }, 3, 300);
        Assert.Equal(new[] { 0.0, 75, 225, 300 }, e);
        // narrow free columns keep their minimum, so the table can run wider than the box
        e = TableColumnRules.Edges(new double[] { 280, 0, 0 }, 3, 300);
        Assert.Equal(new[] { 0.0, 280, 305, 330 }, e);
        // every column stored: the table is their sum, wider or narrower than the box (last-column drag widens the table)
        e = TableColumnRules.Edges(new double[] { 100, 100, 220 }, 3, 300);
        Assert.Equal(new[] { 0.0, 100, 200, 420 }, e);
    }

    [Fact]
    public void A_dragged_column_is_whole_points_and_not_below_the_minimum()
    {
        Assert.Equal(130, TableColumnRules.Dragged(100, 29.6));
        Assert.Equal(25, TableColumnRules.Dragged(100, -400));
        Assert.Equal("{\"col\":1,\"width\":130}", TableColumnRules.Args(1, 130));
    }

    [Fact]
    public void Stored_widths_reach_the_table_map_per_grid_column()
    {
        var doc = DocInfo.Parse("{\"type\":\"doc\",\"content\":[{\"type\":\"table\",\"content\":[{\"type\":\"tableRow\",\"content\":[" +
            "{\"type\":\"tableCell\",\"attrs\":{\"colspan\":2,\"colwidth\":[100,0]},\"content\":[{\"type\":\"paragraph\"}]}," +
            "{\"type\":\"tableCell\",\"content\":[{\"type\":\"paragraph\"}]}]}," +
            "{\"type\":\"tableRow\",\"content\":[" +
            "{\"type\":\"tableCell\",\"content\":[{\"type\":\"paragraph\"}]},{\"type\":\"tableCell\",\"attrs\":{\"colwidth\":[60]},\"content\":[{\"type\":\"paragraph\"}]},{\"type\":\"tableCell\",\"content\":[{\"type\":\"paragraph\"}]}]}]}]}");
        Assert.Equal(100, doc.TableSpans[0][0][0].ColWidth![0]);
        Assert.Null(doc.TableSpans[0][0][1].ColWidth);
    }

    [Fact]
    public void A_y_is_on_the_grid_within_half_a_point()
    {
        Assert.True(PageSettingsRules.OnGrid(0));
        Assert.True(PageSettingsRules.OnGrid(56.3));
        Assert.True(PageSettingsRules.OnGrid(83.8));
        Assert.False(PageSettingsRules.OnGrid(40));
    }

    private static readonly TaskContext Ctx = new("me", new DateOnly(2026, 11, 30), new[] { new MemberInfo("ann", "Ann", "ann@x.io", "#000", "member") }, Array.Empty<TeamInfo>(), _ => null);

    private static TaskFact Fact(string id, string? by) =>
        new(new TaskItem(id, id, false, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), 4, null, null, null, null,
            Array.Empty<string>(), null, "2026-01-01T00:00:00Z", null, "", by);

    [Fact]
    public void Assigned_by_keeps_the_tasks_someone_assigned_and_is_not_inverts_it()
    {
        var tasks = new[] { Fact("a", "me"), Fact("b", "ann"), Fact("c", null) };
        var s = new TaskViewState();
        s.AssignedBy.Add("me");
        Assert.Equal("a", TaskViewLogic.Filter(tasks, s, Ctx).Single().Item.Id);
        s.AssignedBy.Add("ann");
        Assert.Equal(new[] { "a", "b" }, TaskViewLogic.Filter(tasks, s, Ctx).Select(t => t.Item.Id));
        s.AssignedByNot = true;
        Assert.Equal("c", TaskViewLogic.Filter(tasks, s, Ctx).Single().Item.Id);
        Assert.True(s.IsOn("assignedby"));
        Assert.Equal("Assigned by is not Ann, Me", s.Summary("assignedby", Ctx, Array.Empty<TagInfo>()));
        s.Clear("assignedby");
        Assert.False(s.IsOn("assignedby"));
        Assert.False(s.AssignedByNot);
    }

    [Fact]
    public void Assigned_by_round_trips_through_a_saved_view()
    {
        var s = new TaskViewState();
        s.AssignedBy.Add("ann"); s.AssignedByNot = true;
        var back = SavedViewRules.FromQueryJson(SavedViewRules.ToQueryJson(s));
        Assert.Equal(new[] { "ann" }, back.AssignedBy);
        Assert.True(back.AssignedByNot);
    }

    [Fact]
    public void Following_scrolls_only_when_the_caret_is_out_of_comfortable_view()
    {
        Assert.Null(FollowRules.ScrollTarget(500, 28, 300, 600));          // 200 from the top, in view
        Assert.Equal(900 + 14 - 300.0, FollowRules.ScrollTarget(900, 28, 300, 600));   // below the view: centred
        Assert.NotNull(FollowRules.ScrollTarget(330, 28, 300, 600));       // 30 from the top: inside the margin
        Assert.Equal(0, FollowRules.ScrollTarget(10, 28, 400, 600));      // near the top of the page: no negative offset
    }

    [Fact]
    public void Esc_and_plain_keys_stop_following_but_shortcuts_do_not()
    {
        Assert.True(FollowRules.KeyStops("A", false));
        Assert.True(FollowRules.KeyStops("Escape", true));
        Assert.False(FollowRules.KeyStops("C", true));
        Assert.Equal("Following Sam", FollowRules.Label("Sam"));
        Assert.True(FollowRules.Here("u2", new[] { "u1", "u2" }));
        Assert.False(FollowRules.Here("u3", new[] { "u1", "u2" }));
    }

    [Fact]
    public void Assigned_by_is_not_keeps_unassigned_tasks()
    {
        var tasks = new[] { Fact("a", "me"), Fact("c", null) };
        var s = new TaskViewState { AssignedByNot = true };
        s.AssignedBy.Add("me");
        Assert.Equal("c", TaskViewLogic.Filter(tasks, s, Ctx).Single().Item.Id);
    }

    [Fact]
    public void Error_reports_are_throttled_scrubbed_and_skip_noise()
    {
        var now = new DateTime(2026, 12, 1, 10, 0, 0, DateTimeKind.Utc);
        var gate = new ErrorReportRules.Throttle(() => now);
        Assert.True(gate.Allow("boom", "at A"));
        Assert.False(gate.Allow("boom", "at A"));
        for (var i = 0; i < 4; i++) Assert.True(gate.Allow("m" + i, null));
        Assert.False(gate.Allow("another", null));
        now = now.AddSeconds(61);
        Assert.True(gate.Allow("another", null));
        Assert.True(ErrorReportRules.Ignore("  "));
        Assert.True(ErrorReportRules.Ignore("The operation was canceled.", new OperationCanceledException()));
        Assert.False(ErrorReportRules.Ignore("NullReferenceException: x"));
        Assert.Equal(@"at ~\app", ErrorReportRules.Scrub(@"at C:\Users\Ann\app", @"C:\Users\Ann"));
        Assert.Equal(@"at ...\F.cs:line 5", ErrorReportRules.Scrub(@"at D:\build\src\F.cs:line 5", @"C:\Users\Ann"));
        Assert.Equal(500, ErrorReportRules.Cut(new string('x', 900), 500)!.Length);
    }

    [Fact]
    public void A_workspace_import_is_checked_before_it_is_sent()
    {
        Assert.Null(WorkspaceDataRules.ImportProblem("a.zip", 10));
        Assert.NotNull(WorkspaceDataRules.ImportProblem("a.txt", 10));
        Assert.NotNull(WorkspaceDataRules.ImportProblem("a.zip", 0));
        Assert.NotNull(WorkspaceDataRules.ImportProblem("a.zip", 101L * 1024 * 1024));
    }
}
