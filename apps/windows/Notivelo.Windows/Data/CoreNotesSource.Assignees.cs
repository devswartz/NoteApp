using System;
using System.Linq;
using System.Threading.Tasks;
using N = Notivelo.Native;

namespace Notivelo.Windows.Data;

/// <summary>Who tasks name (assignee, assigned by): the members of each task's own workspace, then its page's people, whichever
/// workspace is in hand.</summary>
internal sealed partial class CoreNotesSource
{
    private TaskPeopleBook? _book;
    private bool _askingPeople;

    private TaskPeopleBook Book => _book ??= new TaskPeopleBook(
        a => Try(() => _session.Core.CachedTaskPerson(a.Workspace, a.Page, a.User)),
        () => Environment.TickCount64);

    /// <summary>The name of <paramref name="userId"/> on <paramref name="t"/>; null when there is none to show.</summary>
    private string? NameOnTask(N.Task t, string? userId)
    {
        if (string.IsNullOrEmpty(userId)) return null;
        if (userId == _user.Id) return NameOf(userId);
        var name = Book.Find(t.WorkspaceId, t.PageId, userId)?.Name;
        if (!_askingPeople && Book.HasPending) _ = AskTaskPeopleAsync();
        return string.IsNullOrEmpty(name) ? null : name;
    }

    /// <summary>Look every loaded task's assignee up before a page or list draws them.</summary>
    private void PrimeTaskPeople()
    {
        foreach (var t in _tasks) NameOnTask(t, t.AssigneeId);
    }

    private async Task AskTaskPeopleAsync()
    {
        _askingPeople = true;
        try
        {
            await Task.Yield();   // everything being drawn now is asked for together
            while (!_disposed && !_session.Unconfirmed && Book.HasPending)
            {
                var changed = false;
                foreach (var asked in Book.TakePending())
                {
                    var users = asked.Select(a => a.User).ToArray();
                    var people = await _session.CallAsync(c => c.TaskPeople(asked[0].Workspace, asked[0].Page, users));
                    if (_disposed) return;
                    changed |= Book.Learn(asked, people);
                }
                if (changed) Raise();
            }
        }
        catch (Exception) { }   // signed out meanwhile: looked up again later
        finally { _askingPeople = false; }
    }
}
