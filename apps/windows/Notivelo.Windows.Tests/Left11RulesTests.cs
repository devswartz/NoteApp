using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;
using N = Notivelo.Native;

namespace Notivelo.Windows.Tests;

/// <summary>left11: the assignee groups, the notebook templates, the calendar drop, the custom repeat rule and the "From the note" lines.</summary>
public class Left11RulesTests
{
    private static TeamDetail T(string id, string name, string? parent, params string[] members) => new(id, name, "#000000", parent, members);
    private static readonly (string Id, string Name)[] People = { ("u1", "Demo User"), ("u2", "Sam Rivera"), ("u3", "Priya Nair") };

    [Fact]
    public void People_are_listed_under_their_teams_subteams_nested_and_loose_people_last()
    {
        var teams = new[] { T("staff", "Staff", null, "u2", "u1"), T("eng", "Engineering", null, "u1"), T("web", "Web", "eng", "u2"), T("empty", "Empty", null) };
        var g = Left11Rules.GroupAssignees(teams, People, out var teamsOf);
        Assert.Equal(new[] { "Staff", "Engineering", "Web", "No team" }, g.Select(x => x.Name));
        Assert.Equal(new[] { "u1", "u2" }, g[0].Direct);                       // by name
        Assert.Equal(new[] { 0, 0, 1, 0 }, g.Select(x => x.Depth));
        Assert.Equal(new[] { "u3" }, g[3].Direct);
        Assert.Equal(new[] { "Staff", "Engineering" }, teamsOf["u1"]);          // in two teams: under both
        Assert.Equal(new[] { "Staff", "Engineering › Web" }, teamsOf["u2"]);
        Assert.False(teamsOf.ContainsKey("u3"));
    }

    [Fact]
    public void A_workspace_with_no_teams_gets_one_group_without_a_heading()
    {
        var g = Left11Rules.GroupAssignees(Array.Empty<TeamDetail>(), People, out _);
        Assert.Single(g);
        Assert.Equal("", g[0].Name);
        Assert.Equal(3, g[0].Direct.Count);
    }

    [Fact]
    public void A_team_with_only_its_subteams_people_still_has_its_heading_and_the_tasks_team_comes_first()
    {
        var teams = new[] { T("a", "Alpha", null), T("b", "Beta", null, "u3"), T("b1", "Beta sub", "b", "u1") };
        var g = Left11Rules.GroupAssignees(teams, People, out _);
        Assert.Equal(new[] { "Beta", "Beta sub", "No team" }, g.Select(x => x.Name));   // Alpha: nobody under it or its subteams
        var two = new[] { T("a", "Alpha", null, "u2"), T("b", "Beta", null, "u3") };
        var first = Left11Rules.OwnTeamFirst(Left11Rules.GroupAssignees(two, People, out _), two, "b");
        Assert.Equal(new[] { "Beta", "Alpha", "No team" }, first.Select(x => x.Name));
    }

    [Fact]
    public void Notebook_templates_match_the_web_list()
    {
        Assert.Equal(new[] { "blank", "personal", "project", "meetings", "studies" }, Left11Rules.NotebookTemplates.Select(t => t.Id));
        Assert.Equal("Journal, Ideas, Reading", string.Join(", ", Left11Rules.NotebookTemplate("personal").Sections.Select(s => s.Name)));
        Assert.Equal(2, Left11Rules.NotebookTemplate("project").Sections[0].Pages.Count);
        Assert.Equal("blank", Left11Rules.NotebookTemplate("nope").Id);
        Assert.Null(Left11Rules.TemplateHint(Left11Rules.NotebookTemplate("blank")));
        Assert.StartsWith("Creates Lectures, Assignments, Exams.", Left11Rules.TemplateHint(Left11Rules.NotebookTemplate("studies")));
        Assert.All(Left11Rules.NotebookTemplates, t => Assert.All(t.Sections, s => Assert.NotEmpty(s.Pages)));
    }

    [Fact]
    public void A_drop_changes_nothing_on_the_same_day_and_clears_date_and_time_on_the_tray()
    {
        Assert.Null(Left11Rules.DropPatch("2026-12-01", "2026-12-01"));
        Assert.Null(Left11Rules.DropPatch(null, null));
        Assert.Equal("2026-12-03", Left11Rules.DropPatch("2026-12-01", "2026-12-03")!.DueDate);
        Assert.Equal("2026-12-03", Left11Rules.DropPatch(null, "2026-12-03")!.DueDate);
        var clear = Left11Rules.DropPatch("2026-12-01", null)!;
        Assert.True(clear.ClearDue); Assert.True(clear.ClearDueTime); Assert.Null(clear.DueDate);
    }

    [Fact]
    public void The_custom_repeat_starts_from_the_rule_or_the_due_dates_week()
    {
        var f = Left11Rules.StartRepeat(null, "2026-12-02");               // a Wednesday, the 2nd
        Assert.Equal("week", f.Unit); Assert.Equal(new[] { 3 }, f.Days); Assert.Equal(1, f.Nth); Assert.Equal("never", f.Ends); Assert.False(f.FromCompletion);
        var g = Left11Rules.StartRepeat(new N.TaskRecurrence("month", 2, null, null, new N.TaskNthWeekday(-1, 5), "2027-01-01", null, "completion"), "2026-12-02");
        Assert.Equal("month", g.Unit); Assert.Equal(2, g.Every); Assert.Equal("nth", g.MonthMode); Assert.Equal(-1, g.Nth); Assert.Equal(5, g.NthDay);
        Assert.Equal("until", g.Ends); Assert.Equal("2027-01-01", g.Until); Assert.True(g.FromCompletion);
        Assert.Equal("last", Left11Rules.StartRepeat(new N.TaskRecurrence("month", 1, null, -1), "2026-12-02").MonthMode);
    }

    [Fact]
    public void The_custom_repeat_builds_each_kind_of_rule()
    {
        const string anchor = "2026-12-02";                                  // Wednesday
        CustomRepeat F(string unit) => Left11Rules.StartRepeat(null, anchor) with { Unit = unit, Every = 3 };
        var day = Left11Rules.BuildRepeat(F("day"), anchor)!;
        Assert.Equal(("day", 3u), (day.Freq, day.Interval!.Value));
        var wd = Left11Rules.BuildRepeat(F("weekday"), anchor)!;
        Assert.Equal("weekday", wd.Freq); Assert.Null(wd.Interval);
        var wk = Left11Rules.BuildRepeat(F("week") with { Days = new[] { 0, 3, 1 } }, anchor)!;
        Assert.Equal(new uint[] { 1, 3, 0 }, wk.ByWeekday);                  // Monday first
        Assert.Equal(new uint[] { 3 }, Left11Rules.BuildRepeat(F("week") with { Days = Array.Empty<int>() }, anchor)!.ByWeekday);   // none ticked: the due date's weekday
        Assert.Equal(15, Left11Rules.BuildRepeat(F("month") with { MonthMode = "day", MonthDay = 15 }, anchor)!.ByMonthDay);
        Assert.Equal(-1, Left11Rules.BuildRepeat(F("month") with { MonthMode = "last" }, anchor)!.ByMonthDay);
        var nth = Left11Rules.BuildRepeat(F("month") with { MonthMode = "nth", Nth = 2, NthDay = 2 }, anchor)!;
        Assert.Equal((2, 2), ((int)nth.ByNthWeekday!.N, (int)nth.ByNthWeekday.Weekday));
        Assert.Equal(2, Left11Rules.BuildRepeat(F("year"), anchor)!.ByMonthDay);
        Assert.Equal(31, Left11Rules.BuildRepeat(F("month") with { MonthMode = "day", MonthDay = 99 }, anchor)!.ByMonthDay);
        Assert.Equal(365u, Left11Rules.BuildRepeat(F("day") with { Every = 9999 }, anchor)!.Interval);
    }

    [Fact]
    public void The_custom_repeat_end_and_basis()
    {
        const string anchor = "2026-12-02";
        var f = Left11Rules.StartRepeat(null, anchor);
        Assert.Null(Left11Rules.BuildRepeat(f with { Ends = "until", Until = null }, anchor));      // On date with no date yet: not saveable
        Assert.Null(Left11Rules.BuildRepeat(f with { Ends = "until", Until = "soon" }, anchor));
        Assert.Equal("2027-01-01", Left11Rules.BuildRepeat(f with { Ends = "until", Until = "2027-01-01" }, anchor)!.Until);
        var c = Left11Rules.BuildRepeat(f with { Ends = "count", Count = 5, FromCompletion = true }, anchor)!;
        Assert.Equal(5u, c.Count); Assert.Equal("completion", c.Basis); Assert.Null(c.Until);
        Assert.Null(Left11Rules.BuildRepeat(f, anchor)!.Basis);
        Assert.Equal("last", Left11Rules.NthLabel(-1)); Assert.Equal("3rd", Left11Rules.NthLabel(3));
    }

    [Fact]
    public void Note_lines_read_bullets_boxes_indents_gaps_and_plain_words()
    {
        var md = string.Join((char)10, "- First", "  - Nested **bold** and [a link](https://x.test)", "", "- [x] Done one", "* [ ] star box", "- [ ] Open one", "Plain `code`");
        var l = Left11Rules.NoteLines(md);
        Assert.Equal(7, l.Count);
        Assert.Equal(("•", "First", 0), (l[0].Marker, l[0].Text, l[0].Depth));
        Assert.Equal(("•", "Nested bold and a link", 1), (l[1].Marker, l[1].Text, l[1].Depth));
        Assert.True(l[2].Gap);
        Assert.Equal(("☑", "Done one", true), (l[3].Marker, l[3].Text, l[3].Done));
        Assert.Equal("•", l[4].Marker);                                         // only "- [ ]" is a box
        Assert.Equal(("☐", "Open one", false), (l[5].Marker, l[5].Text, l[5].Done));
        Assert.Equal(("", "Plain code"), (l[6].Marker, l[6].Text));
        Assert.Empty(Left11Rules.NoteLines("  " + (char)10 + " "));
        Assert.Empty(Left11Rules.NoteLines(""));
    }
}
