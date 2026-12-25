using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Xunit;

namespace Notivelo.Windows.Tests;

/// <summary>The search palette keeps the device's title matches when the server answers (parity gap 30).</summary>
public class SearchMergeRulesTests
{
    private static readonly IReadOnlyList<(string Text, bool Matched)> Snip = new[] { ("the ", false), ("plan", true) };

    private static SearchPageHit Page(string id, string title, string path = "Work › Notes", string? ws = null) => new(id, title, path, Snip, ws);

    private static SearchTaskHit Task(string id, string title, bool done = false, string? due = null, string? ws = null) => new(id, title, due, DueTone.None, done, ws);

    [Fact]
    public void Title_matches_stay_when_the_server_answers_without_them()
    {
        var rows = SearchMergeRules.Pages(new[] { ("p1", "Plan", "Work"), ("p2", "Planning", "Home") }, new[] { Page("p9", "Budget") });
        Assert.Equal(new[] { "p1", "p2", "p9" }, rows.Select(r => r.Id));
        Assert.Null(rows[0].Snippet);
        Assert.Equal("Work", rows[0].Sub);
        Assert.Same(Snip, rows[2].Snippet);
    }

    [Fact]
    public void A_page_found_both_ways_is_listed_once_as_a_title_match()
    {
        var rows = SearchMergeRules.Pages(new[] { ("p1", "Plan", "Work") }, new[] { Page("p1", "Plan", "Work › Notes", "Acme"), Page("p1", "Plan") });
        var row = Assert.Single(rows);
        Assert.Null(row.Snippet);
        Assert.Equal("Acme · Work › Notes", row.Sub);
    }

    [Fact]
    public void No_answer_leaves_the_title_matches()
    {
        Assert.Equal(new[] { "p1" }, SearchMergeRules.Pages(new[] { ("p1", "Plan", "Work") }, null).Select(r => r.Id));
        Assert.Equal(new[] { "t1" }, SearchMergeRules.Tasks(new[] { new SearchTaskRow("t1", "Plan trip", "", false) }, null).Select(r => r.Id));
    }

    [Fact]
    public void Tasks_are_merged_once_each_with_open_ones_first()
    {
        var local = new[] { new SearchTaskRow("t1", "Plan trip", "Today", true), new SearchTaskRow("t2", "Plan party", "", false) };
        var rows = SearchMergeRules.Tasks(local, new[] { Task("t1", "Plan trip", done: false, due: "Today", ws: "Acme"), Task("t3", "Buy tent (plan in notes)"), Task("t4", "Old plan", done: true) });
        Assert.Equal(new[] { "t2", "t3", "t1", "t4" }, rows.Select(r => r.Id));
        var t1 = rows.First(r => r.Id == "t1");
        Assert.True(t1.Done);                      // the device's tick wins
        Assert.Equal("Acme · Today", t1.Sub);      // the server's row names the workspace
    }

    [Fact]
    public void At_most_eight_tasks_are_listed()
    {
        var local = Enumerable.Range(0, 6).Select(i => new SearchTaskRow("l" + i, "Plan " + i, "", false)).ToList();
        var remote = Enumerable.Range(0, 6).Select(i => Task("r" + i, "Plan r" + i)).ToList();
        var rows = SearchMergeRules.Tasks(local, remote);
        Assert.Equal(SearchMergeRules.MaxTasks, rows.Count);
        Assert.Equal("l0", rows[0].Id);
        Assert.Equal("r1", rows[7].Id);
    }

    [Theory]
    [InlineData("w1", "", true)]
    [InlineData("w1", "w1,w2", true)]
    [InlineData("w3", "w1,w2", false)]
    [InlineData(null, "w1", false)]
    [InlineData(null, "", true)]
    public void Device_matches_follow_the_workspace_chips(string? ws, string chips, bool expected) =>
        Assert.Equal(expected, SearchMergeRules.InChips(ws, chips.Length == 0 ? Array.Empty<string>() : chips.Split(',')));
}
