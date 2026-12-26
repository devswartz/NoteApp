using Notivelo.Windows.Text;

namespace Notivelo.Windows.Data;

// Workspace icon, colour and order on the sample data (offline test mode and screenshots): in memory only.
public sealed partial class SampleNotesSource
{
    private readonly Dictionary<string, WsLook> _looks = new();

    public IReadOnlyDictionary<string, WsLook> WorkspaceLooks => _looks;

    public async System.Threading.Tasks.Task<string?> CreateWorkspace(string name, string? icon, string? color)
    {
        var before = Workspaces.Select(w => w.Id).ToHashSet();
        var err = await CreateWorkspace(name);
        if (err is null && (icon is not null || color is not null) && Workspaces.FirstOrDefault(w => !before.Contains(w.Id)) is { } made)
            _looks[made.Id] = new WsLook(icon, WorkspaceLookRules.Color(color));
        return err;
    }

    public System.Threading.Tasks.Task<string?> SetWorkspaceLook(string workspaceId, string? icon, string? color)
    {
        if (icon is null && color is null) _looks.Remove(workspaceId); else _looks[workspaceId] = new WsLook(icon, WorkspaceLookRules.Color(color));
        Changed?.Invoke(this, EventArgs.Empty);
        return Fin();
    }

    public System.Threading.Tasks.Task<string?> MoveWorkspace(string workspaceId, int delta)
    {
        if (WorkspaceLookRules.Moved(Workspaces.Select(w => w.Id).ToList(), workspaceId, delta) is not { } next) return Fin();
        Workspaces = WorkspaceLookRules.InOrder(Workspaces, w => w.Id, next);
        Changed?.Invoke(this, EventArgs.Empty);
        return Fin();
    }
}
