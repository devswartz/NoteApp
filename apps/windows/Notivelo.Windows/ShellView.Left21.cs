using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>left21: the Share target. What another app shares (text or a link) arrives here once the workspace has loaded, one dialog at a time: "Add as task" opens quick add filled in on Today,
/// "Save as note" makes a page in the Inbox section (the first section when there is none) named and filled the way the iOS share does (<see cref="ShareRules"/>).</summary>
public sealed partial class ShellView
{
    private readonly Queue<SharedItem> _shares = new();
    private bool _shareOpen;

    public void OfferShare(SharedItem item)
    {
        _shares.Enqueue(item);
        NextShare();
    }

    private void RetryShare(object? s, EventArgs e)
    {
        if (_source.Workspaces.Count == 0 || _source.Loading) return;
        _source.Changed -= RetryShare;
        NextShare();
    }

    private void NextShare()
    {
        if (_shareOpen || _shares.Count == 0) return;
        if (_source.Workspaces.Count == 0 || _source.Loading)
        {
            _source.Changed -= RetryShare; _source.Changed += RetryShare;   // a cold start: the dialog waits for the workspace
            return;
        }
        var item = _shares.Dequeue();
        _shareOpen = true;
        _overlay.CloseAll();
        ShareDialog.Show(_host, item, choice => { _shareOpen = false; if (choice is { } c) AcceptShare(item, c); NextShare(); });
    }

    private async void AcceptShare(SharedItem item, ShareChoice choice)
    {
        try
        {
            if (!_source.CanEditTree) { _host.Toast("You can only view this workspace.", true); return; }
            var content = ShareRules.Content(item);
            if (choice == ShareChoice.Note && ShareRules.InboxSection(_source.Notebooks) is { } section)
            {
                var made = await _source.CreatePage(section, content.Title);
                if (made.Id is not { } id) { _host.Toast(made.Error ?? "Couldn’t make a page", true); return; }
                _host.OpenPage(id);
                if (ShareRules.BodyMarkdown(content) is { } body)
                {
                    // the page opens on its own; the text goes in once it is the one on screen and can take boxes
                    for (var i = 0; i < 100 && !(_page.PageId == id && _source.CanEditBoxes(id)); i++) await Task.Delay(100);
                    if (_page.PageId != id || !_source.CanEditBoxes(id)) { _host.Toast(ShareRules.SavedTo(_source.Notebooks, section) + ", but the page didn’t open in time to fill it", true); return; }
                    var r = await _source.ImportMarkdown(id, body, false, 24);
                    if (!r.Ok) { _host.Toast(r.Error ?? "Couldn’t fill the page", true); return; }
                }
                _host.Toast(ShareRules.SavedTo(_source.Notebooks, section));
                return;
            }
            // a task, or a note with nowhere to go: quick add, filled in, on Today
            RunShellKey(ShellKey.Today);
            QuickAddDialog.Show(_host, new QuickAddDialog.Seed(Text: content.QuickAdd));
        }
        catch (Exception e) { _host.Toast("Couldn’t add the shared item: " + ErrorText.Message(e), true); }
    }
}
