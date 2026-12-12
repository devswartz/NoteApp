using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

// Settings > Admin stats over the core (is_server_admin, server_admin_stats): both online only, run on the core's call queue off the UI thread.
internal sealed partial class CoreNotesSource
{
    public async Task<bool> IsServerAdmin()
    {
        try { return await _session.CallAsync(c => c.IsServerAdmin()); }
        catch (Exception) { return false; }
    }

    public Task<PageToolResult<N.AdminStats>> LoadServerStats() =>
        Tool(async () => await _session.CallAsync(c => c.ServerAdminStats()));
}
