using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// "Request access" over the core (access_requests.rs): ask, list, decide, withdraw. Nothing is kept on the device; every call needs a connection.
internal sealed partial class CoreNotesSource
{
    private static AccessRequestInfo Map(N.AccessRequest r) => AccessRequestInfo.From(r, DateTimeOffset.UtcNow);

    public Task<PageToolResult<AccessRequestsInfo>> LoadAccessRequests() => Tool(async () =>
    {
        var l = await _session.CallAsync(c => c.AccessRequests());
        return new AccessRequestsInfo(l.Supported, l.Incoming.Select(Map).ToList(), l.Outgoing.Select(Map).ToList());
    });

    public async Task<PageToolResult<AccessRequestInfo>> LoadAccessRequest(string id)
    {
        try { return new PageToolResult<AccessRequestInfo>(Map(await _session.CallAsync(c => c.AccessRequest(id)))); }
        catch (N.CoreException.Server s) when (s.status == 404) { return PageToolResult<AccessRequestInfo>.Fail("Request not found", "missing"); }
        catch (OperationCanceledException) { return PageToolResult<AccessRequestInfo>.Fail("You were signed out. Sign in again."); }
        catch (Exception e) { return PageToolResult<AccessRequestInfo>.Fail(ErrorText.Message(e)); }
    }

    public async Task<PageToolResult<AccessRequestInfo>> RequestAccess(string? notebookId, string? pageId, int askRole, string message)
    {
        try { return new PageToolResult<AccessRequestInfo>(Map(await _session.CallAsync(c => c.RequestNotebookAccess(notebookId, pageId, AccessRequestRules.AskRole(askRole), message)))); }
        // the web's words for 404 and 409; a 429 says when to ask again (the server's sentence, not the general "Too many tries")
        catch (N.CoreException.Server s) { return PageToolResult<AccessRequestInfo>.Fail(N.NvCore.AccessRequestAskError(s.status, s.message), s.code); }
        catch (OperationCanceledException) { return PageToolResult<AccessRequestInfo>.Fail("You were signed out. Sign in again."); }
        catch (Exception e) { return PageToolResult<AccessRequestInfo>.Fail(ErrorText.Message(e)); }
    }

    public Task<PageToolResult<AccessRequestInfo>> DecideAccessRequest(string id, int? role) => Tool(async () =>
        Map(await _session.CallAsync(c => role is { } r ? c.ApproveAccessRequest(id, AccessRequestRules.DecideRole(r)) : c.DeclineAccessRequest(id))));

    public async Task<string?> WithdrawAccessRequest(string id) =>
        (await Tool(async () => { await _session.CallAsync(c => { c.WithdrawAccessRequest(id); return 0; }); return true; })).Error;
}
