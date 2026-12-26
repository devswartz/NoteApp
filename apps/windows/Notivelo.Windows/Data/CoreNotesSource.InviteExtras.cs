using N = Notivelo.Native;
using Notivelo.Windows.Text;

namespace Notivelo.Windows.Data;

// The Teams and notebooks of an invite (parity gap 53) over the core: invite_extras says what can be offered, invite_member_with sends the picks.
internal sealed partial class CoreNotesSource
{
    public Task<PageToolResult<InviteExtrasInfo>> LoadInviteExtras()
    {
        if (Ws is not { } ws) return Task.FromResult(NoWorkspace<InviteExtrasInfo>());
        return Tool(async () =>
        {
            var x = await _session.CallAsync(c => c.InviteExtras(ws));
            return new InviteExtrasInfo(
                x.Teams.Select(t => new InviteChoice(t.Id, t.Name)).ToList(),
                x.Notebooks.Select(n => new InviteChoice(n.Id, n.Name)).ToList());
        });
    }

    public Task<PageToolResult<InviteOutcome>> InviteToWorkspace(string email, string role, IReadOnlyList<string> teamIds, IReadOnlyList<InviteNotebookPick> notebooks)
    {
        if (Ws is not { } ws) return Task.FromResult(NoWorkspace<InviteOutcome>());
        var teams = teamIds.ToArray();
        var give = notebooks.Select(n => new N.InviteNotebook(n.Id, n.Role switch { "view" => N.GrantRole.View, "manage" => N.GrantRole.Manage, _ => N.GrantRole.Edit })).ToArray();
        return Tool(async () =>
        {
            var r = await _session.CallAsync(c => c.InviteMemberWith(ws, email, role, teams, give));
            if (r.Status == "added") _ = LoadMembersAsync(ws);
            return new InviteOutcome(r.Status, r.Emailed, r.InviteUrl);
        });
    }
}
