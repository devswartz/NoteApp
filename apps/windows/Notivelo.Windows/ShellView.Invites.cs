using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>Invite links once signed in and confirmed (the web's InvitePage and Home): a workspace already joined opens directly; otherwise the Join dialog.</summary>
public sealed partial class ShellView
{
    /// <summary>Follow a kept invite (InviteRules). <paramref name="lookUp"/> looks the token up (null: found; else the HTTP status). Answers true when the invite is done
    /// with (opened, handed to the Join dialog, or no longer valid), false when the workspaces never loaded (it is kept for next time).</summary>
    internal async Task<bool> FollowInviteAsync(PendingInvite invite, Func<string, Task<int?>> lookUp)
    {
        if (_source.Workspaces.Count == 0 && !await WorkspacesLoadedAsync()) return false;
        var step = InviteRules.OnShell(invite, _source.Workspaces.Select(w => w.Id));
        var ws = invite.WorkspaceId;
        if (step == InviteStep.LookUp)
        {
            var status = await lookUp(invite.Token);
            if (AppSettings.PendingInvite is { } kept && kept.Token == invite.Token) ws = kept.WorkspaceId ?? ws;   // the lookup fills it in
            step = InviteRules.AfterLookUp(ws, status, _source.Workspaces.Select(w => w.Id));
        }
        switch (step)
        {
            case InviteStep.OpenWorkspace when ws is not null:
                FollowLink(new DeepLink(ws, DeepLinkKind.Notes, null));
                break;
            case InviteStep.Join:
                _overlay.CloseAll();
                PeopleDialogs.JoinInvite(_host, invite.Token);
                break;
        }
        return true;
    }

    /// <summary>Wait (up to 20 s) for the first workspace list of a new shell.</summary>
    private async Task<bool> WorkspacesLoadedAsync()
    {
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Changed(object? s, EventArgs e) { if (_source.Workspaces.Count > 0) done.TrySetResult(true); }
        _source.Changed += Changed;
        try { return await Task.WhenAny(done.Task, Task.Delay(TimeSpan.FromSeconds(20))) == done.Task; }
        finally { _source.Changed -= Changed; }
    }
}
