using Notivelo.Windows.Controls;
using Notivelo.Windows.Data;
using Notivelo.Windows.Text;
using Notivelo.Windows.Views;

namespace Notivelo.Windows;

/// <summary>left19: the Notes ribbon's Import > Markdown files: pick the files, make a new page in the open page's section, open it, import into it (the web's section ribbon does the same).</summary>
public sealed partial class ShellView
{
    private async void ImportMarkdownIntoNewPage()
    {
        try
        {
            if (!_source.CanEditTree) return;
            var files = await MediaPicker.PickMarkdownAsync();
            if (files.Count == 0) return;
            if (ShellKeys.SectionForNewPage(_source.Notebooks, _source.CurrentNotebookId, _pageId) is not { } sec) { _host.Toast("Create a notebook first"); return; }
            var made = await _source.CreatePage(sec, "");
            if (made.Id is not { } id) { _host.Toast(made.Error ?? "Couldn’t make a page", true); return; }
            _host.OpenPage(id);
            // the page opens on its own; the import waits until it is the one on screen and can take boxes (a few seconds at most)
            for (var i = 0; i < 100 && !(_page.PageId == id && _source.CanEditBoxes(id)); i++) await Task.Delay(100);
            if (_page.PageId != id) { _host.Toast("The new page didn’t open in time; its Markdown wasn’t imported", true); return; }
            await _page.ImportMarkdownFiles(files);
        }
        catch (Exception e) { _host.Toast("Couldn’t import: " + ErrorText.Message(e), true); }
    }
}
