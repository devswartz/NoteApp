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

    // The section ribbon (shown while no page is open; the web's NotesRibbon): New page / from template / section / notebook and Import > OneNote.
    private string? CurrentSectionId() => ShellKeys.SectionForNewPage(_source.Notebooks, _source.CurrentNotebookId, null);

    private void SectionRibbonNewPage(bool template)
    {
        if (!_source.CanEditTree) { _host.Toast("Viewers can’t add to this workspace"); return; }
        if (CurrentSectionId() is not { } sec) { _host.Toast("Create a notebook first"); return; }
        if (!template) { _host.Tree.NewPage(sec); return; }
        var name = _source.Notebooks.SelectMany(n => Flatten(n.Sections)).FirstOrDefault(s => s.Id == sec)?.Name ?? "";
        TemplatePicker.Show(_host, sec, name);
    }

    private static IEnumerable<Section> Flatten(IReadOnlyList<Section> list) => list.SelectMany(s => new[] { s }.Concat(Flatten(s.Children)));

    private void SectionRibbonNewSection()
    {
        if (!_source.CanEditTree) { _host.Toast("Viewers can’t add to this workspace"); return; }
        var nb = _source.Notebooks.FirstOrDefault(n => n.Id == _source.CurrentNotebookId) ?? _source.Notebooks.FirstOrDefault();
        if (nb is null) { _host.Toast("Create a notebook first"); return; }
        _host.Tree.NewSection(nb.Id, null);
    }

    private async void ImportFromOneNote()
    {
        // the web link-out is the design (Devon, 2026-12-06): the Microsoft sign-in and the picker finish in the browser, the same link as Settings
        if (!OneNoteLinkRules.Offered(_source.WorkspaceRole)) { _host.Toast("Only owners, admins and members can import from OneNote"); return; }
        var id = _source.CurrentWorkspaceId;
        if (id is null) { _host.Toast("Open a workspace first"); return; }
        try { await global::Windows.System.Launcher.LaunchUriAsync(new Uri(OneNoteLinkRules.Url(_server, id))); }
        catch (Exception) { _host.Toast("Couldn’t open the browser"); }
    }
}
