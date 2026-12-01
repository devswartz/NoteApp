using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>left14: toggles, filter popover rules, locked reset, quiet hours.</summary>
public class Left14RulesTests
{
    [Fact]
    public void A_line_belongs_to_the_toggle_of_its_summary()
    {
        var lines = new (bool, bool)[] { (false, false), (true, false), (false, true), (false, true), (false, false), (true, false), (false, true) };
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 0));
        Assert.Equal(0, ToggleRules.IndexOfLine(lines, 1));
        Assert.Equal(0, ToggleRules.IndexOfLine(lines, 3));
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 4));
        Assert.Equal(1, ToggleRules.IndexOfLine(lines, 5));
        Assert.Equal(1, ToggleRules.IndexOfLine(lines, 6));
        Assert.Equal(-1, ToggleRules.IndexOfLine(lines, 9));
    }

    [Fact]
    public void A_flip_turns_the_documents_state_over_and_goes_when_toggles_come_or_go()
    {
        Assert.True(ToggleRules.IsOpen(false, true));
        Assert.False(ToggleRules.IsOpen(false, false));
        Assert.False(ToggleRules.IsOpen(true, true));
        var flips = new HashSet<int> { 1 };
        Assert.Same(flips, ToggleRules.KeepFlips(flips, 2, 2));
        Assert.Empty(ToggleRules.KeepFlips(flips, 2, 3));
        Assert.Equal("Collapse toggle", ToggleRules.MenuText(true));
        Assert.Equal("Expand toggle", ToggleRules.MenuText(false));
    }

    [Fact]
    public void Quiet_hours_rows_name_the_workspace_only_when_there_are_several()
    {
        Assert.Equal("Quiet hours", NotificationExtrasRules.QuietTitle("Home", 1));
        Assert.Equal("Quiet hours \u00B7 Home", NotificationExtrasRules.QuietTitle("Home", 2));
    }

    [Fact]
    public void Setting_and_clearing_quiet_hours_keeps_one_window_per_workspace()
    {
        var list = new[] { new QuietWindow("a", "22:00", "07:00") };
        var set = NotificationExtrasRules.With(list, new QuietWindow("a", "23:00", "06:30"));
        Assert.Single(set);
        Assert.Equal("23:00", NotificationExtrasRules.Find(set, "a")!.Start);
        var two = NotificationExtrasRules.With(set, new QuietWindow("b", "20:00", "08:00"));
        Assert.Equal(2, two.Count);
        Assert.Null(NotificationExtrasRules.Find(NotificationExtrasRules.Without(two, "a"), "a"));
        Assert.Single(NotificationExtrasRules.Without(two, "a"));
    }

    [Fact]
    public void The_feed_row_and_the_test_result_use_the_webs_words()
    {
        Assert.StartsWith("Copy this private link", NotificationExtrasRules.FeedHint(true, true));
        Assert.StartsWith("On. Reset the link", NotificationExtrasRules.FeedHint(true, false));
        Assert.StartsWith("Subscribe to your tasks", NotificationExtrasRules.FeedHint(false, false));
        Assert.Equal("webcal://x.test/a.ics", NotificationExtrasRules.WebcalUrl("https://x.test/a.ics"));
        Assert.Equal("webcal://x.test/a.ics", NotificationExtrasRules.WebcalUrl("http://x.test/a.ics"));
        Assert.Equal("Test sent to 1 destination", NotificationExtrasRules.TestResult(1));
        Assert.Equal("Test sent to 3 destinations", NotificationExtrasRules.TestResult(3));
        Assert.StartsWith("Nothing to send to", NotificationExtrasRules.TestResult(0));
    }

    [Fact]
    public void The_reset_code_is_six_digits_and_spaces_are_forgiven()
    {
        Assert.Null(LockResetRules.CodeProblem("123456"));
        Assert.Null(LockResetRules.CodeProblem(" 123 456 "));
        Assert.NotNull(LockResetRules.CodeProblem("12345"));
        Assert.NotNull(LockResetRules.CodeProblem("12345a"));
        Assert.Equal("123456", LockResetRules.Clean(" 123 456\n"));
        Assert.Contains("a@b.c", LockResetRules.AskLine("a@b.c"));
    }

    private static readonly PopOption[] Opts =
    {
        new("a", "Alice"), new("team:x", "Staff", Group: new[] { "a", "b" }), new("a", "Alice", Depth: 1), new("b", "Bob", Depth: 1), new("c", "Cy", Heading: true),
    };

    [Fact]
    public void The_popover_counts_selects_all_and_clears()
    {
        Assert.Equal(new[] { "a", "b" }, FilterPopoverRules.Pickable(Opts).Select(o => o.Value));
        Assert.Equal("None selected", FilterPopoverRules.Count(0, false));
        Assert.Equal("2 selected", FilterPopoverRules.Count(2, false));
        Assert.Equal("2 left out", FilterPopoverRules.Count(2, true));
        Assert.Equal(new[] { "z", "a", "b" }, FilterPopoverRules.SelectAll(new[] { "z" }, Opts));
        Assert.True(FilterPopoverRules.CanSelectAll(new[] { "a" }, Opts));
        Assert.False(FilterPopoverRules.CanSelectAll(new[] { "a", "b" }, Opts));
        Assert.False(FilterPopoverRules.CanSelectAll(new string[0], Array.Empty<PopOption>()));
    }

    [Fact]
    public void Include_subteams_is_offered_once_a_ticked_team_has_subteams()
    {
        var teams = new[] { ("t1", (string?)null), ("t2", "t1") };
        Assert.True(FilterPopoverRules.OffersSubteams(new[] { "t1" }, teams));
        Assert.False(FilterPopoverRules.OffersSubteams(new[] { "t2" }, teams));
        Assert.False(FilterPopoverRules.OffersSubteams(new string[0], teams));
    }

    [Fact]
    public void The_popover_search_shows_past_seven_values_and_flattens_to_matches()
    {
        var many = Enumerable.Range(1, 8).Select(i => new PopOption("v" + i, "Item " + i)).ToList();
        Assert.True(FilterPopoverRules.OffersSearch(many));
        Assert.False(FilterPopoverRules.OffersSearch(many.Take(7)));
        var opts = new List<PopOption> { new("team:s", "Staff", Group: new[] { "u1" }), new("u1", "Ann Lee", Sub: "Staff, Engineering", Depth: 1), new("u1", "Ann Lee", Sub: "Staff, Engineering", Depth: 2), new("u2", "Bob", Depth: 1) };
        Assert.Same(opts, FilterPopoverRules.Visible(opts, "  "));
        var hits = FilterPopoverRules.Visible(opts, "eng");              // matches the teams written under a person
        Assert.Single(hits);
        Assert.Equal(0, hits[0].Depth);
        Assert.Empty(FilterPopoverRules.Visible(opts, "zzz"));
        Assert.Single(FilterPopoverRules.Visible(opts, "BOB"));
    }

    private static Notivelo.Windows.Data.TaskFact Fact(string id, string? assignee, int priority = 4) =>
        new(new Notivelo.Windows.Data.TaskItem(id, id, false, 0, null, Notivelo.Windows.Data.DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), priority, null, null, assignee, null,
            Array.Empty<string>(), null, "2026-01-01T00:00:00Z", null, "");

    [Fact]
    public void Is_not_keeps_the_tasks_that_match_none_of_the_ticked_values()
    {
        var ctx = new Notivelo.Windows.Data.TaskContext("me", new DateOnly(2026, 11, 30), Array.Empty<Notivelo.Windows.Data.MemberInfo>(), Array.Empty<Notivelo.Windows.Data.TeamInfo>(), _ => null);
        var tasks = new[] { Fact("a", "me"), Fact("b", "sam"), Fact("c", null) };
        var s = new Notivelo.Windows.Data.TaskViewState();
        s.Assignee.Add("sam");
        Assert.Single(Notivelo.Windows.Data.TaskViewLogic.Filter(tasks, s, ctx));
        s.AssigneeNot = true;
        Assert.Equal(2, Notivelo.Windows.Data.TaskViewLogic.Filter(tasks, s, ctx).Count);
        Assert.Contains("Assignee is not ", s.Summary("assignee", ctx, Array.Empty<Notivelo.Windows.Data.TagInfo>()));
        var p = new Notivelo.Windows.Data.TaskViewState { PriorityNot = true };
        p.Priority.Add(1);
        Assert.Equal(3, Notivelo.Windows.Data.TaskViewLogic.Filter(tasks, p, ctx).Count);
        s.Clear("assignee");
        Assert.False(s.AssigneeNot);
    }

    [Fact]
    public void Is_not_goes_into_and_out_of_a_saved_view()
    {
        var s = new Notivelo.Windows.Data.TaskViewState { AssigneeNot = true, TeamNot = true };
        s.Assignee.Add("u1"); s.Teams.Add("t1");
        var back = Notivelo.Windows.Data.SavedViewRules.FromQueryJson(Notivelo.Windows.Data.SavedViewRules.ToQueryJson(s));
        Assert.True(back.AssigneeNot); Assert.True(back.TeamNot); Assert.False(back.PriorityNot);
        var empty = new Notivelo.Windows.Data.TaskViewState { PriorityNot = true };
        Assert.False(Notivelo.Windows.Data.SavedViewRules.FromQueryJson(Notivelo.Windows.Data.SavedViewRules.ToQueryJson(empty)).PriorityNot);
    }
}
