namespace Notivelo.Windows.Data;
using Tsk = System.Threading.Tasks.Task;

// Unified workspaces on the sample data: notebook grants kept in memory (the Share dialog can be driven offline by the UI tests). One workspace only.
public sealed partial class SampleNotesSource
{
    private readonly Dictionary<string, List<GrantInfo>> _grants = new();

    private List<GrantInfo> GrantsOf(string nb)
    {
        if (!_grants.TryGetValue(nb, out var l))
        {
            l = new List<GrantInfo> { new(GrantKind.User, Me, GrantLevel.Manage, "") };
            if (Notebooks.FirstOrDefault(n => n.Id == nb)?.IsPrivate != true) l.Add(new GrantInfo(GrantKind.Workspace, CurrentWorkspaceId ?? "sample", GrantLevel.Edit, ""));
            _grants[nb] = l;
        }
        return l;
    }

    private NotebookGrantsInfo GrantsInfo(string nb) => new(nb, CurrentWorkspaceId ?? "sample", Me, GrantsOf(nb).ToList());

    public Task<PageToolResult<NotebookGrantsInfo>> LoadGrants(string notebookId) =>
        Tsk.FromResult(Notebooks.Any(n => n.Id == notebookId) ? new PageToolResult<NotebookGrantsInfo>(GrantsInfo(notebookId)) : PageToolResult<NotebookGrantsInfo>.Fail("That notebook is gone."));

    public Task<PageToolResult<NotebookGrantsInfo>> AddGrant(string notebookId, GrantKind kind, string principalId, GrantLevel role)
    {
        var l = GrantsOf(notebookId);
        if (kind == GrantKind.User && principalId == Me && role != GrantLevel.Manage && l.Count(g => g.Role == GrantLevel.Manage) <= 1)
            return Tsk.FromResult(PageToolResult<NotebookGrantsInfo>.Fail(UnifiedRules.GrantError("last_manager")!));
        l.RemoveAll(g => g.Kind == kind && g.PrincipalId == principalId);
        l.Add(new GrantInfo(kind, principalId, role, ""));
        Log($"grant {notebookId} {kind.ToString().ToLowerInvariant()} {principalId} {role.ToString().ToLowerInvariant()}");
        Raise();
        return Tsk.FromResult(new PageToolResult<NotebookGrantsInfo>(GrantsInfo(notebookId)));
    }

    public Task<PageToolResult<NotebookGrantsInfo>> RemoveGrant(string notebookId, GrantKind kind, string principalId)
    {
        var l = GrantsOf(notebookId);
        if (l.Count(g => g.Role == GrantLevel.Manage) <= 1 && l.Any(g => g.Kind == kind && g.PrincipalId == principalId && g.Role == GrantLevel.Manage))
            return Tsk.FromResult(PageToolResult<NotebookGrantsInfo>.Fail(UnifiedRules.GrantError("last_manager")!));
        l.RemoveAll(g => g.Kind == kind && g.PrincipalId == principalId);
        Log($"ungrant {notebookId} {kind.ToString().ToLowerInvariant()} {principalId}");
        Raise();
        return Tsk.FromResult(new PageToolResult<NotebookGrantsInfo>(GrantsInfo(notebookId)));
    }

    public async Task<PageToolResult<ShareCandidatesInfo>> LoadShareCandidates(string workspaceId)
    {
        var teams = await LoadTeams();
        return new PageToolResult<ShareCandidatesInfo>(new ShareCandidatesInfo(workspaceId, Workspaces.FirstOrDefault(w => w.Id == workspaceId)?.Name ?? "Workspace",
            Members(), teams.Value ?? Array.Empty<TeamDetail>()));
    }
}
