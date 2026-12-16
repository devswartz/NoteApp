using Notivelo.Windows.Text;
using Tsk = System.Threading.Tasks.Task;

namespace Notivelo.Windows.Data;

// Catch up in memory (the offline sample, for the look shots and the UI tests): two groups of page rows (one more page behind "+N more pages"), the "Look reference"
// notebook followed at Catch-up only, the settings switches. Marking read takes rows out; opening a page does NOT (seen is a no-op here, so the look shots stay
// the same whichever pages earlier steps opened). The return toast shows only with NOTIVELO_SAMPLE_RETURN=1, so the UI tests never get a toast over their clicks.
public sealed partial class SampleNotesSource
{
    private CatchUpList? _catchUp;
    private CatchUpPrefs _catchUpPrefs = new(true, true, true, true, true);
    private FollowList _follow = new(true, new[]
    {
        new FollowItem("look", false, "Look reference", "sample", FollowLevelKind.CatchUp),
        new FollowItem("nb-handbook", false, "Team handbook", "sample", FollowLevelKind.All),
        new FollowItem("settings-ink", true, "Settings and ink", "sample", FollowLevelKind.CatchUp),
    });
    private bool _returnShown;

    private static string AgoIso(double hours) => DateTimeOffset.UtcNow.AddHours(-hours).ToString("o");

    private static CatchUpList SeedCatchUp() => new(true, true, false, AgoIso(0), new[]
    {
        new CatchUpGroupInfo("look", "Look reference", "sample", new[]
        {
            new CatchUpRow("lists", "Lists", "Sam Rivera, Priya Nair", AgoIso(2), new CatchUpCountsInfo(Comments: 3, Edits: 2, TasksDone: 2), "3 comments · edited · 2 tasks done",
                "Can we move the launch to Friday? The table looks good now.", false),
            new CatchUpRow("blocks", "Blocks", "Priya Nair", AgoIso(5), new CatchUpCountsInfo(Edits: 1), "edited", null, false),
            new CatchUpRow("document", "Document page", "Sam Rivera", AgoIso(27), new CatchUpCountsInfo(Replies: 1, TasksAdded: 1), "1 reply · 1 task added", "Draft the onboarding email", false),
        }),
        new CatchUpGroupInfo(null, CatchUpRules.SharedWithMe, null, new[]
        {
            new CatchUpRow("settings-ink", "Settings and ink", "Priya Nair", AgoIso(76), new CatchUpCountsInfo(Comments: 1), "1 comment", "Looks right to me", false),
        }),
    }, 5, "sample-2");

    private static CatchUpList MoreCatchUp() => new(true, true, false, AgoIso(0), new[]
    {
        new CatchUpGroupInfo("look", "Look reference", "sample", new[]
        {
            new CatchUpRow("sandbox", "Sandbox", "Sam Rivera", AgoIso(30), new CatchUpCountsInfo(Renames: 1), "renamed", null, false),
        }),
    }, 5, null);

    private CatchUpList CatchUpNow => _catchUp ??= SeedCatchUp();

    public Task<CatchUpTab?> CatchUpCount()
    {
        var on = _catchUpPrefs.CatchUp;
        var l = CatchUpNow;
        return Tsk.FromResult<CatchUpTab?>(new CatchUpTab(true, on, on && _catchUpPrefs.Toast, on ? l.TotalPages : 0, on ? l.TotalPages * 3 : 0, on ? (uint)l.Groups.Count : 0));
    }

    public Task<PageToolResult<CatchUpList>> CatchUpFeed(string? cursor, string? scope)
    {
        if (!_catchUpPrefs.CatchUp) return Tsk.FromResult(new PageToolResult<CatchUpList>(new CatchUpList(true, false, false, "", Array.Empty<CatchUpGroupInfo>(), 0, null)));
        if (cursor is not null) return Tsk.FromResult(new PageToolResult<CatchUpList>(MoreCatchUp()));
        var l = CatchUpNow;
        if (scope is not null)
        {
            var groups = l.Groups.Where(g => g.NotebookId == scope).ToList();
            l = l with { Groups = groups, TotalPages = (uint)groups.Sum(g => g.Pages.Count), NextCursor = null };
        }
        return Tsk.FromResult(new PageToolResult<CatchUpList>(l));
    }

    public Task<PageToolResult<string>> CatchUpPageEdits(string pageId) =>
        Tsk.FromResult(new PageToolResult<string>(pageId == "lists" ? "edited 4 paragraphs: “Budget moved to Q2…”" : "edited"));

    public Tsk CatchUpMarkRead(string scope, string upTo) { _catchUp = CatchUpRules.Without(CatchUpNow, scope); return Tsk.CompletedTask; }

    public Tsk CatchUpPageSeen(string pageId) => Tsk.CompletedTask;

    public Task<FollowList?> FollowLevels() => Tsk.FromResult<FollowList?>(_follow);

    public Task<PageToolResult<FollowItem>> SetFollowLevel(string id, FollowLevelKind level)
    {
        _follow = CatchUpRules.WithLevel(_follow, id, level);
        return Tsk.FromResult(_follow.Items.FirstOrDefault(i => i.Id == id) is { } item ? new PageToolResult<FollowItem>(item) : PageToolResult<FollowItem>.Fail("Not shared with anyone."));
    }

    public Task<PageToolResult<CatchUpPrefs>> CatchUpSettings() => Tsk.FromResult(new PageToolResult<CatchUpPrefs>(_catchUpPrefs));

    public Task<PageToolResult<CatchUpPrefs>> UpdateCatchUpSettings(CatchUpPrefsChange ch)
    {
        var p = _catchUpPrefs;
        _catchUpPrefs = p with { CatchUp = ch.CatchUp ?? p.CatchUp, Toast = ch.Toast ?? p.Toast, PushMentions = ch.PushMentions ?? p.PushMentions, PushFollowed = ch.PushFollowed ?? p.PushFollowed };
        return Tsk.FromResult(new PageToolResult<CatchUpPrefs>(_catchUpPrefs));
    }

    /// <summary>The return toast needs an account key; the sample has one only when it is asked to show the toast.</summary>
    public string? MentionMarkerKey => Environment.GetEnvironmentVariable("NOTIVELO_SAMPLE_RETURN") == "1" ? "sample|u1" : null;

    public Task<ReturnSummaryInfo?> CatchUpReturnSummary(ulong awaySecs, string? mentionsSeenAfter)
    {
        if (_returnShown || Environment.GetEnvironmentVariable("NOTIVELO_SAMPLE_RETURN") != "1" || !_catchUpPrefs.CatchUp || !_catchUpPrefs.Toast) return Tsk.FromResult<ReturnSummaryInfo?>(null);
        _returnShown = true;
        var m = new MentionNotice(2, "n1", "Sam Rivera mentioned you in “Weekly sync”", "Weekly sync", null, "canvas", AgoIso(0.1), 2);
        return Tsk.FromResult<ReturnSummaryInfo?>(new ReturnSummaryInfo("2 mentions · 14 changes in 2 notebooks", m, 14, 2, 5, BellTabKind.ForYou));
    }
}
