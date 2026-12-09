using Notivelo.Windows.Text;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// left8 over the core (apple-left6): page colour and rule lines on a live page, feedback, "Export my data", and a page in the Trash opened read-only.
// Each call runs on the core's call queue (off the UI thread); an error is one sentence, the server's own where it has one.
internal sealed partial class CoreNotesSource
{
    /// <summary>A refusal as the server worded it (a 429 says when to try again, a 403 on an export says to unlock the notes), else the usual sentence.</summary>
    private static string Said(Exception e) => e is N.CoreException.Server { message: { Length: > 0 } m } ? m : ErrorText.Message(e);

    // ---- page colour and rule lines ----

    public async Task<string?> SetPageSetting(string pageId, string kind, string value)
    {
        var trashed = _openTrashed && pageId == _openId;
        var refusal = PageSettingsRules.Refusal(trashed, WorkspaceRole != "viewer", LivePageOf(pageId) is not null);
        if (refusal is not null) return refusal;
        if (PageSettingsRules.Patch(kind, value) is not { } patch) return "Not a setting of the page.";
        var (color, rules) = patch;
        var live = LivePageOf(pageId)!;
        try
        {
            // one transaction on the live document: it goes out like any edit, and the page's change event brings the new settings back
            await Task.Run(() => live.SetPageSettings(color, rules));
            if (_disposed || !ReferenceEquals(live, _live)) return null;
            _info = await Task.Run(() => live.Info());
            Raise();
            return null;
        }
        catch (OperationCanceledException) { return "You were signed out. Sign in again."; }
        catch (Exception e) { return Said(e); }
    }

    // ---- feedback ----

    // per signed-in person (this source), not per process
    private readonly List<DateTimeOffset> FeedbackSent = new();

    public async Task<string?> SendFeedback(string message, string? page)
    {
        if (FeedbackRules.Problem(message) is { } bad) return bad;
        var now = DateTimeOffset.Now;
        lock (FeedbackSent) { if (FeedbackRules.RateProblem(FeedbackSent, now) is { } limit) return limit; }
        var version = typeof(CoreNotesSource).Assembly.GetName().Version?.ToString(3) ?? "0.0.1";
        try
        {
            // "delivered" false only means the server could not mail it (it keeps the text): the web says sent either way
            await _session.CallAsync(c => c.SendFeedback(message.Trim(), page, version, "windows"));
            lock (FeedbackSent) { FeedbackSent.RemoveAll(t => !FeedbackRules.Recent(new[] { t }, now).Any()); FeedbackSent.Add(now); }
            return null;
        }
        catch (OperationCanceledException) { return "You were signed out. Sign in again."; }
        catch (Exception e) { return Said(e); }
    }

    // ---- export my data ----

    public async Task<AccountResult<ExportedData>> ExportMyData()
    {
        try
        {
            var f = await _session.CallAsync(c => c.ExportMyData());
            return new AccountResult<ExportedData>(new ExportedData(f.Bytes, ExportRules.FileName(f.Filename)));
        }
        catch (OperationCanceledException) { return new AccountResult<ExportedData>(Error: "Cancelled."); }
        catch (N.CoreException.Network) { return AccountResult<ExportedData>.Off(); }
        catch (N.CoreException.Server s) { return new AccountResult<ExportedData>(Error: Said(s), Code: s.code); }
        catch (Exception e) { return new AccountResult<ExportedData>(Error: Said(e)); }
    }

    // ---- export and import a workspace (left16) ----

    public async Task<AccountResult<ExportedData>> ExportWorkspace()
    {
        if (AdminWs is not { } ws) return new AccountResult<ExportedData>(Error: "Open a workspace first.");
        try
        {
            var f = await _session.CallAsync(c => c.ExportWorkspace(ws));
            return new AccountResult<ExportedData>(new ExportedData(f.Bytes, ExportRules.FileName(f.Filename)));
        }
        catch (OperationCanceledException) { return new AccountResult<ExportedData>(Error: "Cancelled."); }
        catch (N.CoreException.Network) { return AccountResult<ExportedData>.Off(); }
        catch (N.CoreException.Server s) { return new AccountResult<ExportedData>(Error: Said(s), Code: s.code); }
        catch (Exception e) { return new AccountResult<ExportedData>(Error: Said(e)); }
    }

    public async Task<AccountResult<string>> ImportWorkspace(byte[] zip)
    {
        try
        {
            var made = await _session.CallAsync(c => c.ImportWorkspace(zip));
            // the import is done (and limited to three an hour): a failed reload is not a failed import, the workspace list catches up later
            try { await ReloadWorkspacesAsync(made.WorkspaceId); } catch (Exception) { }
            return new AccountResult<string>(made.Name);
        }
        catch (OperationCanceledException) { return new AccountResult<string>(Error: "Cancelled."); }
        catch (N.CoreException.Network) { return AccountResult<string>.Off(); }
        catch (N.CoreException.Server s) { return new AccountResult<string>(Error: Said(s), Code: s.code); }
        catch (Exception e) { return new AccountResult<string>(Error: Said(e)); }
    }

    // ---- a page in the Trash: read-only ----

    /// <summary>The workspace's trashed pages (id to title) as the last stored tree listed them.</summary>
    private Dictionary<string, string> _trashed = new();
    private bool _openTrashed;
    private byte[]? _trashedDoc;

    public bool IsTrashedPage(string pageId) => _trashed.ContainsKey(pageId) && _tree?.Pages.Any(p => p.Id == pageId) != true;

    public bool OffersOfflineBoxes => _openTrashed;

    /// <summary>The open trashed page's saved document as editor sessions that never reach the server (the boxes draw read-only).</summary>
    public N.EditorSession? OpenOfflineBox(string pageId, string field, N.TaskCallbacks tasks)
    {
        if (!_openTrashed || pageId != _openId || _trashedDoc is not { } doc) return null;
        return N.EditorSession.Open(doc, field, tasks);
    }

    /// <summary>Read the stored list again after the tree changed (local and instant).</summary>
    private async void RefreshTrashedPages()
    {
        var ws = _wsId;
        if (ws is null || _disposed) return;
        try
        {
            var list = await Task.Run(() => _session.Core.CachedTrashedPages(ws));
            if (ws != _wsId || _disposed) return;
            var map = new Dictionary<string, string>();
            foreach (var p in list ?? Array.Empty<N.TrashedPage>()) map[p.Id] = p.Title;
            _trashed = map;
        }
        catch (Exception) { }
    }

    /// <summary>Read the trashed page's saved document through the core (the server lets anyone who could restore it read it) and show it.</summary>
    private async void StartTrashed()
    {
        var id = _openId;
        if (id is null || _disposed) return;
        var gen = ++_gen;
        try
        {
            var doc = await _session.CallAsync(c => c.PageDocument(id));
            var info = await Task.Run(() => N.NvCore.ReadPage(doc));
            if (gen != _gen || _disposed) return;
            _trashedDoc = doc; _info = info; _state = PageState.Live; _stateMessage = null;
            Raise();
        }
        catch (OperationCanceledException) { }
        catch (Exception e)
        {
            if (gen != _gen || _disposed) return;
            _state = PageState.Ended; _stateMessage = e is N.CoreException.Server { status: 403 or 404 } ? "This page can no longer be opened." : ErrorText.Message(e);
            Raise();
        }
    }

    public async Task<TreeResult> RestoreTrashedPage(string pageId)
    {
        var r = await Change(c => (pageId, TrashRules.RestoredNote(c.RestoreFromTrash(_wsId!, N.TrashKind.Page, pageId))));
        if (!r.Ok) return r;
        _trashed.Remove(pageId);
        RefreshTrashedPages();
        if (_openTrashed && _openId == pageId)
        {
            // open it again, now editable
            _openTrashed = false; _trashedDoc = null;
            OpenPage(null);
            OpenPage(pageId);
        }
        return r;
    }
}
