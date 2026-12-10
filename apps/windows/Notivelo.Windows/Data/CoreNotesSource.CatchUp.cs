using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Catch up over the core (crates/nv-core/src/catch_up_feed.rs): every call on the core's call queue, off the UI thread. A server without the routes answers
// "not supported" (the core turns its 404 into supported: false), so the app looks as before.
internal sealed partial class CoreNotesSource
{
    private static CatchUpCountsInfo Map(N.CatchUpCounts c) => new(c.Comments, c.Replies, c.Resolved, c.Edits, c.Renames, c.TasksAdded, c.TasksDone);

    private static CatchUpList Map(N.CatchUpFeed f) => new(f.Supported, f.Enabled, f.Offline, f.GeneratedAt,
        f.Groups.Select(g => new CatchUpGroupInfo(g.NotebookId, g.Title, g.WorkspaceId,
            g.Pages.Select(p => new CatchUpRow(p.PageId, p.Title, p.Who, p.LatestAt, Map(p.Counts), p.Summary, p.Snippet, p.Locked)).ToList())).ToList(),
        f.TotalPages, f.NextCursor);

    private static FollowLevelKind Map(N.FollowLevel l) => l switch { N.FollowLevel.All => FollowLevelKind.All, N.FollowLevel.Muted => FollowLevelKind.Muted, _ => FollowLevelKind.CatchUp };
    private static N.FollowLevel Map(FollowLevelKind l) => l switch { FollowLevelKind.All => N.FollowLevel.All, FollowLevelKind.Muted => N.FollowLevel.Muted, _ => N.FollowLevel.CatchUp };
    private static FollowItem Map(N.FollowEntry e) => new(e.Id, e.IsPage, e.Name, e.WorkspaceId, Map(e.Level));
    private static CatchUpPrefs Map(N.CatchUpSettings s) => new(s.Supported, s.CatchUp, s.Toast, s.PushMentions, s.PushFollowed);

    public async Task<CatchUpTab?> CatchUpCount()
    {
        try
        {
            var c = await _session.CallAsync(c => c.CatchUpCount());
            return new CatchUpTab(c.Supported, c.Enabled, c.Toast, c.Pages, c.Changes, c.Notebooks);
        }
        catch (Exception) { return null; }
    }

    public Task<PageToolResult<CatchUpList>> CatchUpFeed(string? cursor, string? scope) => Tool(async () => Map(await _session.CallAsync(c => c.CatchUpFeed(cursor, scope))));

    public Task<PageToolResult<string>> CatchUpPageEdits(string pageId) => Tool(async () => (await _session.CallAsync(c => c.CatchUpPageEdits(pageId))).Text);

    public async Task CatchUpMarkRead(string scope, string upTo) { try { await _session.CallAsync(c => { c.CatchUpMarkRead(scope, upTo); return 0; }); } catch (Exception) { } }

    // beside the call queue: a page's seen mark never waits behind a sync (the core queues it when the network is down)
    public async Task CatchUpPageSeen(string pageId) { try { await _session.CallBesideAsync(c => { c.CatchUpPageSeen(pageId); return 0; }); } catch (Exception) { } }

    public async Task<FollowList?> FollowLevels()
    {
        try
        {
            var f = await _session.CallAsync(c => c.FollowLevels());
            return new FollowList(f.Supported, f.Items.Select(Map).ToList());
        }
        catch (Exception) { return null; }
    }

    public Task<PageToolResult<FollowItem>> SetFollowLevel(string id, FollowLevelKind level) => Tool(async () => Map(await _session.CallAsync(c => c.SetFollowLevel(id, Map(level)))));

    public Task<PageToolResult<CatchUpPrefs>> CatchUpSettings() => Tool(async () => Map(await _session.CallAsync(c => c.CatchUpSettings())));

    public Task<PageToolResult<CatchUpPrefs>> UpdateCatchUpSettings(CatchUpPrefsChange ch) => Tool(async () =>
        Map(await _session.CallAsync(c => c.UpdateCatchUpSettings(new N.CatchUpSettingsChange(ch.CatchUp, ch.Toast, ch.PushMentions, ch.PushFollowed)))));

    public async Task<ReturnSummaryInfo?> CatchUpReturnSummary(ulong awaySecs, string? mentionsSeenAfter)
    {
        try
        {
            var s = await _session.CallAsync(c => c.CatchUpReturnSummary(awaySecs, mentionsSeenAfter));
            if (s is null) return null;
            var m = s.Mention is { } x ? new MentionNotice(x.Count, x.NotificationId, x.Title, x.PageTitle, x.Link, x.PageId, x.CreatedAt, x.Unread) : null;
            return new ReturnSummaryInfo(s.Text, m, s.Changes, s.Notebooks, s.Pages, s.OpenTab == N.BellTab.CatchUp ? BellTabKind.CatchUp : BellTabKind.ForYou);
        }
        catch (Exception) { return null; }
    }
}
