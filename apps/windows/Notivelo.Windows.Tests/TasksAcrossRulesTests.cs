using System.Text.Json;
using Notivelo.Windows.Data;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>Tasks across workspaces and Calendar inside Tasks (docs/rewrite/tasks-workspaces-calendar.md §4-5): saved views above workspaces, shared views listed only
/// while their workspace is in the filter, a view whose workspaces are gone, tags and teams matched by name, quick add's targets, bulk skips, list | calendar.</summary>
public class TasksAcrossRulesTests
{
    private static readonly IReadOnlyList<WorkspaceInfo> Ws = new[] { new WorkspaceInfo("a", "Acme", "owner"), new WorkspaceInfo("b", "Beta", "member"), new WorkspaceInfo("c", "Club", "viewer") };

    private static SavedView View(string id, string? shared = null, IReadOnlyList<string>? picks = null, bool gone = false, bool calendar = false, string? mode = null, string owner = "me") =>
        new(id, id, "{}", shared is not null, owner, 1, picks, shared, gone, calendar, mode);

    // ---- saved views above workspaces ----

    [Fact]
    public void Shared_views_are_listed_only_while_their_workspace_is_in_the_filter()
    {
        var mine = View("mine");
        var sharedB = View("sb", shared: "b", owner: "u2");
        Assert.True(TasksAcrossRules.Listed(mine, new[] { "a" }));
        Assert.True(TasksAcrossRules.Listed(sharedB, Array.Empty<string>()));   // All counts
        Assert.True(TasksAcrossRules.Listed(sharedB, new[] { "a", "b" }));
        Assert.False(TasksAcrossRules.Listed(sharedB, new[] { "a" }));
    }

    [Fact]
    public void Sections_are_my_views_then_shared_in_each_workspace_in_the_users_order()
    {
        var views = new[] { View("sb", shared: "b", owner: "u2"), View("mine"), View("sa", shared: "a", owner: "u3") };
        var secs = TasksAcrossRules.Sections(views, Array.Empty<string>(), Ws, "me");
        Assert.Equal(new string?[] { null, "a", "b" }, secs.Select(s => s.WorkspaceId).ToArray());
        Assert.Equal("mine", secs[0].Views.Single().Id);
        Assert.Equal("Beta", secs[2].WorkspaceName);
        // only Acme picked: Beta's shared view goes, My views stays (even empty it is there)
        var only = TasksAcrossRules.Sections(new[] { View("sb", shared: "b", owner: "u2") }, new[] { "a" }, Ws, "me");
        Assert.Single(only);
        Assert.Empty(only[0].Views);
    }

    [Fact]
    public void A_view_opens_with_its_workspaces_and_a_view_whose_workspaces_are_gone_asks_again()
    {
        Assert.Equal(new[] { "b" }, TasksAcrossRules.FilterOf(View("s", shared: "b"), Ws));
        Assert.Empty(TasksAcrossRules.FilterOf(View("all"), Ws)!);
        Assert.Equal(new[] { "a", "c" }, TasksAcrossRules.FilterOf(View("p", picks: new[] { "c", "a", "zzz" }), Ws));
        Assert.Empty(TasksAcrossRules.FilterOf(View("every", picks: new[] { "a", "b", "c" }), Ws)!);   // every workspace is All
        Assert.Null(TasksAcrossRules.FilterOf(View("g", picks: new[] { "zzz" }), Ws));
        Assert.Null(TasksAcrossRules.FilterOf(View("g2", picks: new[] { "zzz" }, gone: true), Ws));
    }

    [Fact]
    public void The_scope_saved_is_the_filter_and_every_workspace_is_all()
    {
        Assert.Empty(TasksAcrossRules.ScopeOf(Array.Empty<string>(), Ws));
        Assert.Empty(TasksAcrossRules.ScopeOf(new[] { "a", "b", "c" }, Ws));
        Assert.Equal(new[] { "b" }, TasksAcrossRules.ScopeOf(new[] { "b", "gone" }, Ws));
        Assert.False(TasksAcrossRules.ScopeDiffers(View("p", picks: new[] { "a", "b" }), new[] { "b", "a" }, Ws));
        Assert.True(TasksAcrossRules.ScopeDiffers(View("p", picks: new[] { "a", "b" }), new[] { "a" }, Ws));
        Assert.False(TasksAcrossRules.ScopeDiffers(View("s", shared: "b"), new[] { "a" }, Ws));   // a shared view's workspace is fixed
    }

    [Fact]
    public void List_or_calendar_and_week_or_month_mark_a_saved_view_edited()
    {
        var list = View("l");
        var month = View("m", calendar: true, mode: "month");
        Assert.False(TasksAcrossRules.PresentationDiffers(list, false, true));   // a list's week/month doesn't matter
        Assert.True(TasksAcrossRules.PresentationDiffers(list, true, false));
        Assert.False(TasksAcrossRules.PresentationDiffers(month, true, false));
        Assert.True(TasksAcrossRules.PresentationDiffers(month, true, true));
    }

    [Fact]
    public void Edit_rights_of_a_view_come_from_the_server_else_owner_or_an_admin_of_its_workspace()
    {
        string? Role(string? ws) => ws == "a" ? "admin" : "member";
        Assert.True(TasksAcrossRules.CanChange(View("mine"), "me", Role));
        Assert.True(TasksAcrossRules.CanChange(View("sa", shared: "a", owner: "u2"), "me", Role));
        Assert.False(TasksAcrossRules.CanChange(View("sb", shared: "b", owner: "u2"), "me", Role));
        Assert.False(TasksAcrossRules.CanChange(View("mine") with { CanEdit = false }, "me", Role));
    }

    [Fact]
    public void The_saved_query_keeps_the_base_and_the_manual_order()
    {
        var s = new TaskViewState { Group = TaskGrouping.None, Sort = TaskSort.Manual };
        using var doc = JsonDocument.Parse(SavedViewRules.ToSaveJson(s, new[] { "t2", "t1", "t2" }));
        Assert.Equal("all", doc.RootElement.GetProperty("base").GetString());
        Assert.Equal(new[] { "t2", "t1" }, doc.RootElement.GetProperty("order").EnumerateArray().Select(e => e.GetString()).ToArray());
        Assert.Equal("manual", doc.RootElement.GetProperty("sort").GetString());
        // read back as the same conditions; no order without a manual sort
        Assert.True(SavedViewRules.Same(s, SavedViewRules.ToSaveJson(s, new[] { "t1" })));
        using var plain = JsonDocument.Parse(SavedViewRules.ToSaveJson(new TaskViewState(), new[] { "t1" }));
        Assert.False(plain.RootElement.TryGetProperty("order", out _));
    }

    // ---- tags and teams by name ----

    [Fact]
    public void Tags_merge_by_name_case_insensitively_with_the_first_workspaces_spelling_and_colour()
    {
        var merged = TasksAcrossRules.MergeByName(new[] { ("t1", "Bug", "#f00"), ("t2", " bug ", "#0f0"), ("t3", "Docs", "#00f") });
        Assert.Equal(2, merged.Count);
        Assert.Equal("Bug", merged[0].Name);
        Assert.Equal("#f00", merged[0].Color);
        Assert.Equal(new[] { "t1", "t2" }, merged[0].Ids);
    }

    [Fact]
    public void A_stored_tag_id_matches_every_tag_of_that_name_and_unknown_ids_stay()
    {
        var all = new[] { ("t1", "Bug"), ("t2", "BUG"), ("t3", "Docs") };
        Assert.Equal(new HashSet<string> { "t1", "t2" }, TasksAcrossRules.ExpandByName(new[] { "t1" }, all));
        Assert.Equal(new HashSet<string> { "old" }, TasksAcrossRules.ExpandByName(new[] { "old" }, all));
    }

    private static TaskFact Fact(string id, string ws, string? team = null, params string[] tags) =>
        new(new TaskItem(id, id, false, 0, null, DueTone.None, false, null, null, null, Array.Empty<string>(), 0, 0), 4, null, null, "me", team, tags, null,
            "2026-12-01T00:00:00Z", null, "", null, ws);

    [Fact]
    public void The_tag_and_team_filters_match_by_name_across_workspaces_with_subteams()
    {
        var teams = new[]
        {
            new TeamInfo("ea", "Eng", "Eng", "#111", null), new TeamInfo("eb", "eng", "eng", "#222", null),
            new TeamInfo("fa", "Front", "Eng › Front", "#333", "ea"), new TeamInfo("fb", "Front", "eng › Front", "#444", "eb"),
        };
        var tags = new[] { new TagInfo("ta", "Bug", "#f00"), new TagInfo("tb", "bug", "#0f0") };
        var ctx = new TaskContext("me", new DateOnly(2026, 12, 12), Array.Empty<MemberInfo>(), teams, _ => null, Tags: tags);
        var facts = new[] { Fact("1", "a", "ea", "ta"), Fact("2", "b", "fb", "tb"), Fact("3", "b") };
        var byTag = TaskViewLogic.Filter(facts, new TaskViewState { Tags = new() { "ta" } }, ctx);
        Assert.Equal(new[] { "1", "2" }, byTag.Select(f => f.Item.Id).ToArray());
        var byTeam = TaskViewLogic.Filter(facts, new TaskViewState { Teams = new() { "ea" }, IncludeSubteams = true }, ctx);
        Assert.Equal(new[] { "1", "2" }, byTeam.Select(f => f.Item.Id).ToArray());   // Eng in b (via its subteam Front) too
        var noSub = TaskViewLogic.Filter(facts, new TaskViewState { Teams = new() { "ea" }, IncludeSubteams = false }, ctx);
        Assert.Equal(new[] { "1" }, noSub.Select(f => f.Item.Id).ToArray());
        var notTag = TaskViewLogic.Filter(facts, new TaskViewState { TagsNone = new() { "tb" } }, ctx);
        Assert.Equal(new[] { "3" }, notTag.Select(f => f.Item.Id).ToArray());
    }

    [Fact]
    public void Group_by_team_puts_teams_of_the_same_name_in_one_group()
    {
        var teams = new[] { new TeamInfo("ea", "Eng", "Eng", "#111", null), new TeamInfo("eb", "Eng", "Eng", "#222", null) };
        var ctx = new TaskContext("me", new DateOnly(2026, 12, 12), Array.Empty<MemberInfo>(), teams, _ => null);
        var groups = TaskViewLogic.Grouped(new[] { Fact("1", "a", "ea"), Fact("2", "b", "eb") }, TaskGrouping.Team, TaskSort.Due, ctx);
        Assert.Single(groups);
        Assert.Equal(2, groups[0].Count);
    }

    // ---- quick add, bulk ----

    [Fact]
    public void Quick_add_offers_the_selected_workspaces_the_user_may_add_to()
    {
        var one = TasksAcrossRules.QuickAddTargets(Ws, new[] { "b" }, null, "a");
        Assert.Equal("b", one.DefaultWorkspaceId);
        Assert.False(one.Asks);
        var all = TasksAcrossRules.QuickAddTargets(Ws, Array.Empty<string>(), "b", "a");
        Assert.Equal(new[] { "a", "b" }, all.Workspaces.Select(w => w.Id).ToArray());   // never the viewer's Club
        Assert.True(all.Asks);
        Assert.Equal("b", all.DefaultWorkspaceId);                                   // the last used
        Assert.Equal("a", TasksAcrossRules.QuickAddTargets(Ws, Array.Empty<string>(), "zzz", "a").DefaultWorkspaceId);   // else the default
        var viewerOnly = TasksAcrossRules.QuickAddTargets(Ws, new[] { "c" }, null, null);
        Assert.Equal(new[] { "a", "b" }, viewerOnly.Workspaces.Select(w => w.Id).ToArray());   // a viewer's filter falls back to where tasks can go
    }

    [Fact]
    public void Bulk_changes_skip_and_count_the_view_only_tasks()
    {
        var editable = new Dictionary<string, bool?> { ["1"] = true, ["2"] = false, ["3"] = null, ["4"] = false };
        var (ok, viewOnly) = TasksAcrossRules.Partition(new[] { "1", "2", "3", "4" }, id => editable[id]);
        Assert.Equal(new[] { "1", "3" }, ok);
        Assert.Equal(2, viewOnly);
        var r = new BulkReport(null, 2, ViewOnly: 2, Missing: 1);
        Assert.Equal(3, r.Skipped);
    }

    [Fact]
    public void Bulk_assign_names_the_first_workspace_a_person_is_not_in()
    {
        Assert.Null(TasksAcrossRules.NotIn(new AssignCandidateInfo("u", "U", "", "#000", Array.Empty<string>()), Ws));
        Assert.Equal("Beta", TasksAcrossRules.NotIn(new AssignCandidateInfo("u", "U", "", "#000", new[] { "b", "c" }), Ws));
    }

    [Fact]
    public void The_bulk_tag_menu_ticks_a_name_every_picked_task_carries()
    {
        var names = TasksAcrossRules.MergeByName(new[] { ("t1", "Bug", "#f00"), ("t2", "bug", "#0f0"), ("t3", "Docs", "#00f") });
        var rows = TasksAcrossRules.BulkTagRows(names, new IReadOnlyList<string>[] { new[] { "t1" }, new[] { "t2", "t3" } });
        Assert.True(rows[0].All);    // Bug: t1 in one workspace, t2 in the other
        Assert.False(rows[1].All);   // Docs: only the second task
    }

    [Fact]
    public void The_workspace_menu_says_all_one_name_or_how_many()
    {
        string Label(params string[] f) => TasksAcrossRules.FilterLabel(f, Ws, "All workspaces", n => n + " workspaces");
        Assert.Equal("All workspaces", Label());
        Assert.Equal("Beta", Label("b"));
        Assert.Equal("2 workspaces", Label("a", "b"));
        Assert.Equal("All workspaces", Label("a", "b", "c"));
    }

    [Fact]
    public void The_calendar_presentation_is_kept_with_the_view_state_but_is_not_part_of_its_setup()
    {
        var s = new TaskViewState { Calendar = true, CalendarWeek = true };
        var back = TaskViewState.FromJson(s.ToJson());
        Assert.True(back.Calendar);
        Assert.True(back.CalendarWeek);
        Assert.True(TaskViewState.SameSetup(s, new TaskViewState()));   // a built-in view shown as a calendar is not "modified"
        Assert.True(s.Copy().Calendar);
    }
}
